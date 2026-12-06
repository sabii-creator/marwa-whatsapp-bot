import { calculateBillOutstanding, formatInr } from '../integrations/marwaClient.js';
import { maskPhone, toWhatsAppJid } from '../config/settings.js';

export class ReminderService {
  constructor({ marwaClient, store }) {
    this.marwaClient = marwaClient;
    this.store = store;
  }

  async generatePendingReminders({ periodKey = new Date().toISOString().slice(0, 7) } = {}) {
    const portfolio = await this.marwaClient.fetchPortfolio();
    const pending = [];

    for (const tenant of portfolio.tenants) {
      if (tenant?.status !== 'active') continue;
      if (!tenant?.phone) continue;
      if (this.store.isOptedOut(tenant.phone)) continue;
      if (this.store.hasReminderBeenSent(tenant.id, periodKey)) continue;

      const bills = this.marwaClient.getTenantBills(portfolio, tenant);
      const outstanding = this.marwaClient.calculateTenantOutstanding(bills);
      if (outstanding <= 0) continue;

      const unpaidCount = bills.filter((b) => calculateBillOutstanding(b) > 0).length;
      const message =
        `Hello ${tenant.name},\n` +
        `This is a rent reminder from Marwa Renting for ${tenant.building} (${tenant.unit}).\n` +
        `Outstanding balance: ${formatInr(outstanding)} (${unpaidCount} unpaid bill(s)).\n\n` +
        `Reply BALANCE for details, or reply STOP to opt out of reminders.`;

      pending.push({
        tenantId: tenant.id,
        tenantName: tenant.name,
        phone: tenant.phone,
        maskedPhone: maskPhone(tenant.phone),
        building: tenant.building,
        unit: tenant.unit,
        outstanding,
        periodKey,
        message,
      });
    }

    return pending;
  }

  async sendApprovedReminders({ sendFn, periodKey, approved = false }) {
    if (!approved) {
      throw new Error('Administrator approval is required before sending bulk reminders.');
    }

    const pending = await this.generatePendingReminders({ periodKey });
    const results = [];

    for (const item of pending) {
      if (this.store.hasReminderBeenSent(item.tenantId, item.periodKey)) {
        continue;
      }
      try {
        const jid = toWhatsAppJid(item.phone);
        const res = await sendFn(jid, item.message);
        this.store.recordReminderAttempt({
          tenantId: item.tenantId,
          periodKey: item.periodKey,
          maskedPhone: item.maskedPhone,
          status: 'sent',
          messageId: res?.key?.id || null,
        });
        results.push({ ...item, status: 'sent', messageId: res?.key?.id || null });
      } catch (err) {
        this.store.recordReminderAttempt({
          tenantId: item.tenantId,
          periodKey: item.periodKey,
          maskedPhone: item.maskedPhone,
          status: 'failed',
          error: err.message,
        });
        results.push({ ...item, status: 'failed', error: err.message });
      }
    }

    return results;
  }
}
