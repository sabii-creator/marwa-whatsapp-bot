import { maskPhone, normalizePhone } from '../config/settings.js';
import { calculateBillOutstanding, calculateBillTotal, formatInr } from '../integrations/marwaClient.js';
import { DuplicateMessageGuard, SlidingWindowRateLimiter, sanitizeInput } from './security.js';
import { buildBuildingStatementPdf, buildPersonStatementPdf, buildRentReceiptPdf } from './statementPdf.js';

const ALL_COMMANDS = new Set([
  'HI',
  'HELLO',
  'HELP',
  'STOP',
  'OPTOUT',
  'OPT-OUT',
  'OPTIN',
  'OPT-IN',
  'BALANCE',
  'BILL',
  'HISTORY',
  'PROPERTY',
  'STATEMENT',
  'RECEIPT',
  'OVERDUE',
  'TENANTS',
  'UNPAID',
  'EXPENSES',
  'BUILDINGS',
  'SUMMARY',
  'SEARCH',
  'ALERT',
  'ADMIN',
  'CANCEL',
]);

export class MarwaBotHandler {
  constructor({
    config,
    marwaClient,
    store,
    onSendGroupAlert = null,
    duplicateGuard = new DuplicateMessageGuard({ ttlMs: config.duplicateTtlMs }),
    rateLimiter = new SlidingWindowRateLimiter({
      maxRequests: config.rateLimitMax,
      windowMs: config.rateLimitWindowMs,
    }),
    logger = console,
  }) {
    this.config = config;
    this.marwaClient = marwaClient;
    this.store = store;
    this.onSendGroupAlert = onSendGroupAlert;
    this.duplicateGuard = duplicateGuard;
    this.rateLimiter = rateLimiter;
    this.logger = logger;
    this.statementSessions = new Map();
  }

  isAdmin(senderPhoneOrJid) {
    const norm = normalizePhone(senderPhoneOrJid);
    return Boolean(norm && this.config.adminNumbers.has(norm));
  }

  async handleIncoming({ messageId, senderJid, participantJid = '', text }) {
    if (this.duplicateGuard.isDuplicate(messageId)) {
      this.logger.info?.(`[BOT] Ignored duplicate message id=${String(messageId).slice(0, 12)}`);
      return null;
    }

    const actorJid = participantJid || senderJid;
    const sessionKey = `${senderJid}:${normalizePhone(actorJid) || actorJid}`;
    if (!this.rateLimiter.allow(normalizePhone(actorJid) || actorJid)) {
      this.logger.warn?.(`[BOT] Rate limit exceeded sender=${maskPhone(actorJid)}`);
      return 'Too many requests. Please wait a moment and try again.';
    }

    const cleaned = sanitizeInput(text);
    if (!cleaned) {
      return null;
    }

    const parts = cleaned.split(' ');
    const firstToken = parts[0].toUpperCase();
    const isSlash = firstToken.startsWith('/');
    const command = isSlash ? firstToken.slice(1) : firstToken;
    const arg = parts.slice(1).join(' ').trim();

    // In groups, only respond to explicit commands (or active /statement session)
    const isGroup = String(senderJid).endsWith('@g.us');
    if (isGroup && !ALL_COMMANDS.has(command) && !this.statementSessions.has(sessionKey)) {
      return null;
    }

    this.logger.info?.(`[BOT] Command=${command} sender=${maskPhone(actorJid)}`);

    if (command === 'CANCEL') {
      this.statementSessions.delete(sessionKey);
      return 'Cancelled.';
    }

    if (this.statementSessions.has(sessionKey) && !ALL_COMMANDS.has(command)) {
      return this.#handleStatementStep(sessionKey, actorJid, cleaned);
    }

    if (command === 'HI' || command === 'HELLO') {
      return this.#welcomeText();
    }

    if (command === 'HELP') {
      return this.#helpText();
    }

    if (command === 'STOP' || command === 'OPTOUT' || command === 'OPT-OUT') {
      if (this.store) this.store.setOptOut(actorJid, true);
      return 'You have opted out of automated rent reminders. Reply OPTIN anytime to re-enable.';
    }

    if (command === 'OPTIN' || command === 'OPT-IN') {
      if (this.store) this.store.setOptOut(actorJid, false);
      return 'You have opted back in to rent reminders.';
    }

    if (!ALL_COMMANDS.has(command)) {
      return `Unknown command "${command}".\n\n${this.#helpText()}`;
    }

    let portfolio;
    try {
      portfolio = await this.marwaClient.fetchPortfolio();
    } catch {
      this.logger.error?.(`[BOT] Backend unavailable for command=${command}`);
      return 'Sorry, the Marwa Renting database is temporarily unreachable. Please try again later.';
    }

    if (command === 'STATEMENT') {
      return this.#startStatementFlow(sessionKey, actorJid, portfolio);
    }

    if (command === 'TENANTS') {
      return this.#formatTenantsList(portfolio, arg);
    }

    if (command === 'UNPAID' || command === 'OVERDUE') {
      return this.#formatUnpaidList(portfolio);
    }

    if (command === 'RECEIPT') {
      const targetTenants = arg
        ? this.marwaClient.findTenantsByName(portfolio, arg)
        : this.marwaClient.findTenantsByPhone(portfolio, actorJid);
      if (targetTenants.length === 0) {
        return arg
          ? `No tenant found matching "${arg}".`
          : 'Usage: /receipt <tenant name>';
      }
      const tenant = targetTenants[0];
      const bills = this.marwaClient.getTenantBills(portfolio, tenant);
      const paidBills = bills.filter((b) => Number(b?.paidAmount || 0) > 0);
      const latestPaid = paidBills[paidBills.length - 1] || bills[bills.length - 1];
      if (!latestPaid) {
        return `No bills found for ${tenant.name}.`;
      }
      const pdfBuffer = await buildRentReceiptPdf(latestPaid);
      const safeName = String(tenant.name || 'tenant').replace(/[^a-zA-Z0-9_-]+/g, '_');
      const caption = `Rent Receipt: ${tenant.name} (${latestPaid.period}) - Paid ${formatInr(latestPaid.paidAmount || 0)}`;
      return {
        text: caption,
        document: {
          buffer: pdfBuffer,
          mimetype: 'application/pdf',
          fileName: `Receipt_${safeName}_${String(latestPaid.period || '').replace(/\s+/g, '_')}.pdf`,
          caption,
        },
      };
    }

    if (command === 'EXPENSES') {
      return this.#formatExpenses(portfolio);
    }

    if (command === 'BUILDINGS' || command === 'SUMMARY') {
      return this.#formatAdminSummary(portfolio);
    }

    if (command === 'SEARCH') {
      return this.#formatSearch(portfolio, arg);
    }

    if (command === 'ALERT') {
      const alertText = this.buildGroupAlertMessage(portfolio);
      if (this.onSendGroupAlert) {
        await this.onSendGroupAlert(alertText);
        return 'Group alert sent to Marwa Rental.';
      }
      return alertText;
    }

    if (command === 'ADMIN') {
      return this.#formatAdminSummary(portfolio);
    }

    // Resolve tenant by optional [name] argument OR by sender phone; no identity-verification block
    const matchedTenants = arg
      ? this.marwaClient.findTenantsByName(portfolio, arg)
      : this.marwaClient.findTenantsByPhone(portfolio, actorJid);

    if (matchedTenants.length === 0) {
      if (arg) {
        return `No tenant found matching "${arg}". Try TENANTS to see all tenants.`;
      }
      // Show helpful prompt instead of blocking with identity verification
      const preview = portfolio.tenants
        .filter((t) => t.status === 'active')
        .slice(0, 6)
        .map((t) => `- ${t.name} (${t.building} - ${t.unit})`)
        .join('\n');
      return (
        `Please include a tenant name, e.g.:\n` +
        `• ${command} <tenant name>\n` +
        `• UNPAID (all pending bills)\n` +
        `• TENANTS (list tenants)\n\n` +
        (preview ? `Sample tenants:\n${preview}` : '')
      );
    }

    if (command === 'BALANCE') return this.#formatBalance(portfolio, matchedTenants);
    if (command === 'BILL') return this.#formatBill(portfolio, matchedTenants);
    if (command === 'HISTORY') return this.#formatHistory(portfolio, matchedTenants);
    if (command === 'PROPERTY') return this.#formatProperty(matchedTenants);

    return this.#helpText();
  }

  buildGroupAlertMessage(portfolio) {
    const s = this.marwaClient.buildAdminSummary(portfolio);
    const unpaidBills = portfolio.bills.filter((b) => calculateBillOutstanding(b) > 0);
    const topUnpaid = unpaidBills
      .slice(0, 5)
      .map(
        (b) =>
          `• ${b.tenant} (${b.building} ${b.unit}): ${formatInr(calculateBillOutstanding(b))}`
      )
      .join('\n');

    return (
      `📢 *Marwa Rental Group Alert*\n` +
      `Active Tenants: ${s.activeTenants}/${s.totalTenants}\n` +
      `Collected: ${formatInr(s.collected)} | Pending: ${formatInr(s.outstanding)}\n` +
      `Unpaid Bills: ${unpaidBills.length}\n` +
      (topUnpaid ? `\nTop Pending:\n${topUnpaid}` : '\nAll bills are paid!')
    );
  }

  #welcomeText() {
    return (
      'Hello! Welcome to the Marwa Renting WhatsApp Assistant.\n' +
      'Send HELP to see all available commands.'
    );
  }

  #helpText() {
    return (
      'Available Commands:\n' +
      '- HI : Welcome message\n' +
      '- BALANCE [name] : Check outstanding rent\n' +
      '- BILL [name] : Latest monthly rent bill\n' +
      '- HISTORY [name] : Previous payment history\n' +
      '- PROPERTY [name] : Rental property details\n' +
      '- /statement : Interactive person or building statement\n' +
      '- /receipt [name] : Download PDF rent payment receipt\n' +
      '- TENANTS [building] : List active tenants\n' +
      '- UNPAID / OVERDUE : List all unpaid/pending bills\n' +
      '- EXPENSES : View recent expenses\n' +
      '- BUILDINGS / SUMMARY : Building-wise summary\n' +
      '- SEARCH <name> : Search tenant & balance\n' +
      '- ALERT : Post rent summary alert to Marwa Rental group\n' +
      '- ADMIN : Full portfolio summary\n' +
      '- STOP / OPTIN : Opt out or in of reminders'
    );
  }

  #startStatementFlow(sessionKey, actorJid, portfolio) {
    const matchedTenants = this.marwaClient.findTenantsByPhone(portfolio, actorJid);
    if (matchedTenants.length > 0 && !this.isAdmin(actorJid)) {
      this.statementSessions.set(sessionKey, { step: 'CONFIRM_SELF' });
      const t = matchedTenants[0];
      return (
        `Generate statement for ${t.name} (${t.building} - ${t.unit})?\n` +
        'Reply YES to confirm, or reply 1 (Person) / 2 (Building) / CANCEL.'
      );
    }

    this.statementSessions.set(sessionKey, { step: 'CHOOSE_TYPE' });
    return (
      'Which statement do you need?\n' +
      '1. Person (tenant statement)\n' +
      '2. Building (Kidaren New / Kidaren Old / Mahe)\n\n' +
      'Reply 1 or 2 (or CANCEL).'
    );
  }

  async #handleStatementStep(sessionKey, actorJid, input) {
    const session = this.statementSessions.get(sessionKey);
    if (!session) return this.#helpText();

    let portfolio;
    try {
      portfolio = await this.marwaClient.fetchPortfolio();
    } catch {
      return 'Sorry, the Marwa Renting database is temporarily unreachable. Please try again later.';
    }

    if (session.step === 'CONFIRM_SELF') {
      const upper = input.toUpperCase();
      if (upper === 'YES' || upper === 'Y') {
        this.statementSessions.delete(sessionKey);
        const matched = this.marwaClient.findTenantsByPhone(portfolio, actorJid);
        if (matched.length > 0) return this.#formatPersonStatement(portfolio, matched[0]);
      }
      if (upper === '1' || upper === '2') {
        session.step = 'CHOOSE_TYPE';
      } else {
        this.statementSessions.delete(sessionKey);
        return 'Statement cancelled.';
      }
    }

    if (session.step === 'CHOOSE_TYPE') {
      const lower = input.toLowerCase();
      if (lower === '1' || lower.includes('person') || lower.includes('tenant')) {
        this.statementSessions.set(sessionKey, { step: 'ASK_PERSON' });
        return 'Enter the tenant name (or partial name) for the statement:';
      }
      if (lower === '2' || lower.includes('building') || lower.includes('property')) {
        this.statementSessions.set(sessionKey, { step: 'ASK_BUILDING' });
        return 'Which building? Reply: Kidaren New, Kidaren Old, or Mahe';
      }
      return 'Please reply 1 (Person) or 2 (Building), or CANCEL.';
    }

    if (session.step === 'ASK_PERSON') {
      const matches = this.marwaClient.findTenantsByName(portfolio, input);
      if (matches.length === 0) {
        return `No tenant found matching "${input}". Try another name or reply CANCEL.`;
      }
      if (matches.length > 1) {
        const list = matches.slice(0, 6).map((t) => `- ${t.name} (${t.building} - ${t.unit})`).join('\n');
        return `Multiple tenants matched:\n${list}\n\nPlease reply with a more specific name:`;
      }
      this.statementSessions.delete(sessionKey);
      return this.#formatPersonStatement(portfolio, matches[0]);
    }

    if (session.step === 'ASK_BUILDING') {
      const stmt = this.marwaClient.getBuildingStatement(portfolio, input);
      if (!stmt) {
        return 'Building not recognized. Reply: Kidaren New, Kidaren Old, or Mahe (or CANCEL).';
      }
      this.statementSessions.delete(sessionKey);
      return this.#formatBuildingStatement(stmt);
    }

    this.statementSessions.delete(sessionKey);
    return this.#helpText();
  }

  #formatTenantsList(portfolio, buildingFilter) {
    const q = String(buildingFilter || '').trim().toLowerCase();
    const list = portfolio.tenants.filter(
      (t) => t.status === 'active' && (!q || String(t.building || '').toLowerCase().includes(q))
    );
    if (list.length === 0) {
      return q ? `No active tenants found in "${buildingFilter}".` : 'No active tenants found.';
    }
    const lines = [`Active Tenants (${list.length}):`];
    for (const t of list.slice(0, 20)) {
      lines.push(`- ${t.name} | ${t.building} (${t.unit}) | ${formatInr(t.rent || 0)}`);
    }
    if (list.length > 20) lines.push(`...and ${list.length - 20} more.`);
    return lines.join('\n');
  }

  #formatUnpaidList(portfolio) {
    const unpaid = portfolio.bills.filter((b) => calculateBillOutstanding(b) > 0);
    if (unpaid.length === 0) return 'All bills are paid!';
    const total = unpaid.reduce((s, b) => s + calculateBillOutstanding(b), 0);
    const lines = [`Unpaid Bills (${unpaid.length}) | Total Pending: ${formatInr(total)}`];
    for (const b of unpaid.slice(0, 15)) {
      lines.push(
        `- ${b.tenant} (${b.building} ${b.unit}, ${b.period}): ${formatInr(calculateBillOutstanding(b))}`
      );
    }
    if (unpaid.length > 15) lines.push(`...and ${unpaid.length - 15} more.`);
    return lines.join('\n');
  }

  #formatExpenses(portfolio) {
    if (portfolio.expenses.length === 0) return 'No expenses recorded.';
    const total = portfolio.expenses.reduce((s, e) => s + Number(e?.amount || 0), 0);
    const lines = [`Expenses (${portfolio.expenses.length}) | Total: ${formatInr(total)}`];
    for (const e of portfolio.expenses.slice(-10)) {
      lines.push(`- ${e.date || 'N/A'} | ${e.property}: ${e.description} (${formatInr(e.amount)})`);
    }
    return lines.join('\n');
  }

  #formatSearch(portfolio, query) {
    if (!query) return 'Usage: SEARCH <tenant name>';
    const matches = this.marwaClient.findTenantsByName(portfolio, query);
    if (matches.length === 0) return `No tenant found matching "${query}".`;
    const lines = [`Search Results (${matches.length}):`];
    for (const t of matches.slice(0, 5)) {
      const bills = this.marwaClient.getTenantBills(portfolio, t);
      const due = Math.max(0, this.marwaClient.calculateTenantOutstanding(bills));
      lines.push(
        `- ${t.name} | ${t.building} (${t.unit}) | Rent: ${formatInr(t.rent || 0)} | Balance: ${formatInr(due)}`
      );
    }
    return lines.join('\n');
  }

  async #formatPersonStatement(portfolio, tenant) {
    const bills = this.marwaClient.getTenantBills(portfolio, tenant);
    const totalBilled = bills.reduce((s, b) => s + calculateBillTotal(b), 0);
    const totalPaid = bills.reduce((s, b) => s + Number(b?.paidAmount || 0), 0);
    const totalDue = Math.max(0, totalBilled - totalPaid);

    const summary =
      `STATEMENT: ${tenant.name}\n` +
      `Property: ${tenant.building} (${tenant.unit}) | Monthly Rent: ${formatInr(tenant.rent || 0)}\n` +
      `Total Billed: ${formatInr(totalBilled)} | Paid: ${formatInr(totalPaid)} | Outstanding Balance: ${formatInr(totalDue)}`;

    const safeName = String(tenant.name || 'tenant').replace(/[^a-zA-Z0-9_-]+/g, '_');
    const pdfBuffer = await buildPersonStatementPdf(tenant, bills);
    return {
      text: summary,
      document: {
        buffer: pdfBuffer,
        mimetype: 'application/pdf',
        fileName: `Statement_${safeName}.pdf`,
        caption: summary,
      },
    };
  }

  async #formatBuildingStatement(stmt) {
    const summary =
      `BUILDING STATEMENT: ${stmt.building}\n` +
      `Active Tenants: ${stmt.activeTenants}/${stmt.totalTenants} | Bills: ${stmt.billCount}\n` +
      `Collected: ${formatInr(stmt.totalCollected)} | Pending: ${formatInr(stmt.totalPending)} | Expenses: ${formatInr(stmt.totalExpenses)} | Net: ${formatInr(stmt.netBalance)}`;

    const safeBuilding = String(stmt.building || 'building').replace(/[^a-zA-Z0-9_-]+/g, '_');
    const pdfBuffer = await buildBuildingStatementPdf(stmt);
    return {
      text: summary,
      document: {
        buffer: pdfBuffer,
        mimetype: 'application/pdf',
        fileName: `Building_Statement_${safeBuilding}.pdf`,
        caption: summary,
      },
    };
  }

  #formatBalance(portfolio, tenants) {
    const lines = ['Outstanding Rent Summary:'];
    for (const t of tenants.slice(0, 10)) {
      const bills = this.marwaClient.getTenantBills(portfolio, t);
      const outstanding = this.marwaClient.calculateTenantOutstanding(bills);
      const unpaidCount = bills.filter((b) => calculateBillOutstanding(b) > 0).length;
      lines.push(
        `- ${t.name} (${t.building} - ${t.unit}): ${formatInr(Math.max(0, outstanding))} (${unpaidCount} unpaid bill(s))`
      );
    }
    return lines.join('\n');
  }

  #formatBill(portfolio, tenants) {
    const lines = ['Monthly Rent Bill Details:'];
    for (const t of tenants.slice(0, 5)) {
      const bills = this.marwaClient.getTenantBills(portfolio, t);
      if (bills.length === 0) {
        lines.push(`- ${t.name} (${t.unit}): No bills recorded yet.`);
        continue;
      }
      const latest = bills[bills.length - 1];
      const total = calculateBillTotal(latest);
      const paid = Number(latest.paidAmount || 0);
      const balance = Math.max(0, calculateBillOutstanding(latest));
      lines.push(
        `- ${t.name} | ${latest.building} (${latest.unit})\n` +
          `  Period: ${latest.period}\n` +
          `  Rent: ${formatInr(latest.amount || 0)}, Elec/Water: ${formatInr(latest.elecWater || 0)}, Discount: ${formatInr(latest.discount || 0)}\n` +
          `  Total: ${formatInr(total)} | Paid: ${formatInr(paid)} | Balance: ${formatInr(balance)} | Status: ${latest.status}`
      );
    }
    return lines.join('\n');
  }

  #formatHistory(portfolio, tenants) {
    const lines = ['Payment History:'];
    for (const t of tenants.slice(0, 5)) {
      const bills = this.marwaClient.getTenantBills(portfolio, t);
      const paidBills = bills.filter((b) => Number(b.paidAmount || 0) > 0);
      if (paidBills.length === 0) {
        lines.push(`- ${t.name}: No payments recorded yet.`);
        continue;
      }
      lines.push(`- ${t.name} (${t.unit}):`);
      for (const b of paidBills.slice(-5)) {
        lines.push(
          `  * ${b.period}: Paid ${formatInr(b.paidAmount)} on ${b.paidDate || 'N/A'} (${b.status})`
        );
      }
    }
    return lines.join('\n');
  }

  #formatProperty(tenants) {
    const lines = ['Rental Property Details:'];
    for (const t of tenants.slice(0, 5)) {
      lines.push(
        `- Tenant: ${t.name}\n` +
          `  Building: ${t.building}\n` +
          `  Unit: ${t.unit}\n` +
          `  Monthly Rent: ${formatInr(t.rent || 0)}\n` +
          `  Status: ${t.status} | Move-in: ${t.moveIn || 'N/A'}`
      );
    }
    return lines.join('\n');
  }

  #formatAdminSummary(portfolio) {
    const s = this.marwaClient.buildAdminSummary(portfolio);
    const lines = [
      'Admin Rental Portfolio Summary:',
      `- Active Tenants: ${s.activeTenants} / ${s.totalTenants}`,
      `- Total Bills: ${s.totalBills}`,
      `- Collected Revenue: ${formatInr(s.collected)}`,
      `- Total Outstanding: ${formatInr(s.outstanding)}`,
      `- Total Expenses: ${formatInr(s.expensesTotal)}`,
      'By Building:',
    ];
    for (const [bldg, info] of Object.entries(s.buildings)) {
      lines.push(
        `  * ${bldg}: ${info.activeTenants} active | Collected ${formatInr(info.collected)} | Pending ${formatInr(info.outstanding)}`
      );
    }
    return lines.join('\n');
  }
}
