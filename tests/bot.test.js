import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { hasSavedSession } from '../auth/whatsappAuth.js';
import { MarwaBotHandler } from '../bot/commands.js';
import { ReminderService } from '../bot/reminders.js';
import { DuplicateMessageGuard, SlidingWindowRateLimiter, sanitizeInput } from '../bot/security.js';
import { loadConfig, maskPhone, toWhatsAppJid } from '../config/settings.js';
import { BotOperationalStore } from '../database/store.js';
import { TEST_MESSAGE_BODY } from '../index.js';
import {
  MarwaBackendError,
  MarwaReadOnlyClient,
  calculateBillOutstanding,
  calculateBillTotal,
} from '../integrations/marwaClient.js';

const MOCK_PORTFOLIO = {
  tenants: [
    {
      id: 'T101',
      name: 'Alice Mock',
      unit: 'R1',
      building: 'Kidaren New',
      phone: '9000000001',
      rent: 3000,
      status: 'active',
      moveIn: '2026-01-01',
    },
    {
      id: 'T102',
      name: 'Bob Mock',
      unit: 'M1',
      building: 'Mahe',
      phone: '9000000002',
      rent: 4000,
      status: 'active',
      moveIn: '2026-02-01',
    },
  ],
  bills: [
    {
      id: 'B101',
      tenant: 'Alice Mock',
      unit: 'R1',
      building: 'Kidaren New',
      amount: 3000,
      elecWater: 200,
      discount: 100,
      paidAmount: 1500,
      paidDate: '2026-11-05',
      status: 'pending',
      period: 'Nov 2026',
    },
    {
      id: 'B102',
      tenant: 'Bob Mock',
      unit: 'M1',
      building: 'Mahe',
      amount: 4000,
      elecWater: 0,
      discount: 0,
      paidAmount: 4000,
      paidDate: '2026-11-02',
      status: 'paid',
      period: 'Nov 2026',
    },
  ],
  expenses: [{ id: 'E101', category: 'Maintenance', description: 'Pipe fix', amount: 500 }],
  updatedAt: '2026-12-01T00:00:00Z',
};

function makeMockClient({ fail = false } = {}) {
  const methods = [];
  const fetchImpl = async (_url, opts) => {
    methods.push(opts?.method || 'GET');
    if (fail) {
      return { ok: false, status: 503, json: async () => ({}) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, configured: true, data: MOCK_PORTFOLIO }),
    };
  };
  const client = new MarwaReadOnlyClient({
    apiUrl: 'https://mock.local/api/data',
    fetchImpl,
  });
  return { client, methods };
}

function makeTempDir() {
  const base = path.join('G:\\MarwaRentingWhatsAppBot\\logs', `test-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  fs.mkdirSync(base, { recursive: true });
  return base;
}

test('1. Outstanding balance & bill calculations match Marwa Renting rules', () => {
  const bill = MOCK_PORTFOLIO.bills[0];
  assert.equal(calculateBillTotal(bill), 3100);
  assert.equal(calculateBillOutstanding(bill), 1600);
});

test('2. Database connectivity is strictly GET read-only and handles API failures', async () => {
  const { client, methods } = makeMockClient({ fail: false });
  const portfolio = await client.fetchPortfolio();
  assert.deepEqual(methods, ['GET']);
  assert.equal(portfolio.tenants.length, 2);

  const { client: failClient } = makeMockClient({ fail: true });
  await assert.rejects(() => failClient.fetchPortfolio(), MarwaBackendError);
});

test('3. Session persistence and disconnected session detection', () => {
  const tmp = makeTempDir();
  try {
    assert.equal(hasSavedSession(tmp), false);
    fs.writeFileSync(path.join(tmp, 'creds.json'), '{}', 'utf8');
    assert.equal(hasSavedSession(tmp), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('4. Incoming commands, tenant authentication, isolation, and history', async () => {
  const tmp = makeTempDir();
  try {
    const config = loadConfig({ ADMIN_WHATSAPP_NUMBERS: '+919000009999' });
    const { client } = makeMockClient();
    const store = new BotOperationalStore(tmp);
    const bot = new MarwaBotHandler({ config, marwaClient: client, store, logger: {} });

    const hi = await bot.handleIncoming({ messageId: 'm1', senderJid: '919000000001@s.whatsapp.net', text: 'HI' });
    assert.match(hi, /Welcome to the Marwa Renting/);

    const help = await bot.handleIncoming({ messageId: 'm2', senderJid: '919000000001@s.whatsapp.net', text: 'HELP' });
    assert.match(help, /Available Commands/);

    const bal = await bot.handleIncoming({ messageId: 'm3', senderJid: '919000000001@s.whatsapp.net', text: 'BALANCE' });
    assert.match(bal, /Alice Mock/);
    assert.match(bal, /Rs\. 1,600/);
    assert.doesNotMatch(bal, /Bob Mock/);

    const bill = await bot.handleIncoming({ messageId: 'm4', senderJid: '919000000001@s.whatsapp.net', text: 'BILL' });
    assert.match(bill, /Nov 2026/);
    assert.match(bill, /Rs\. 3,100/);

    const hist = await bot.handleIncoming({ messageId: 'm5', senderJid: '919000000001@s.whatsapp.net', text: 'HISTORY' });
    assert.match(hist, /Rs\. 1,500/);
    assert.match(hist, /2026-11-05/);

    const prop = await bot.handleIncoming({ messageId: 'm6', senderJid: '919000000001@s.whatsapp.net', text: 'PROPERTY' });
    assert.match(prop, /Kidaren New/);
    assert.match(prop, /R1/);

    // Unregistered sender without tenant name gets helpful prompt (no identity verification block)
    const promptName = await bot.handleIncoming({ messageId: 'm7', senderJid: '919999888877@s.whatsapp.net', text: 'BALANCE' });
    assert.match(promptName, /Please include a tenant name/);
    assert.doesNotMatch(promptName, /Identity verification required/);

    // Any user can query by tenant name directly
    const byName = await bot.handleIncoming({ messageId: 'm8', senderJid: '919999888877@s.whatsapp.net', text: 'BALANCE Alice' });
    assert.match(byName, /Alice Mock/);
    assert.match(byName, /Rs\. 1,600/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('5. Extra commands (TENANTS, UNPAID, EXPENSES, BUILDINGS, SEARCH, ALERT) and ADMIN work', async () => {
  const tmp = makeTempDir();
  try {
    const config = loadConfig({ ADMIN_WHATSAPP_NUMBERS: '+919000009999' });
    const { client } = makeMockClient();
    const store = new BotOperationalStore(tmp);
    const alertsSent = [];
    const bot = new MarwaBotHandler({
      config,
      marwaClient: client,
      store,
      onSendGroupAlert: async (txt) => alertsSent.push(txt),
      logger: {},
    });

    const tenants = await bot.handleIncoming({ messageId: 'c1', senderJid: '919000009999@s.whatsapp.net', text: 'TENANTS' });
    assert.match(tenants, /Active Tenants \(2\)/);

    const unpaid = await bot.handleIncoming({ messageId: 'c2', senderJid: '919000009999@s.whatsapp.net', text: 'UNPAID' });
    assert.match(unpaid, /Unpaid Bills \(1\)/);
    assert.match(unpaid, /Alice Mock/);

    const exp = await bot.handleIncoming({ messageId: 'c3', senderJid: '919000009999@s.whatsapp.net', text: 'EXPENSES' });
    assert.match(exp, /Pipe fix/);

    const srch = await bot.handleIncoming({ messageId: 'c4', senderJid: '919000009999@s.whatsapp.net', text: 'SEARCH Bob' });
    assert.match(srch, /Bob Mock/);

    const alertRes = await bot.handleIncoming({ messageId: 'c5', senderJid: '919000009999@s.whatsapp.net', text: 'ALERT' });
    assert.match(alertRes, /Group alert sent/);
    assert.equal(alertsSent.length, 1);
    assert.match(alertsSent[0], /Marwa Rental Group Alert/);

    const receiptRes = await bot.handleIncoming({ messageId: 'c6', senderJid: '919000009999@s.whatsapp.net', text: '/receipt Alice' });
    assert.match(receiptRes.text, /Rent Receipt: Alice Mock/);
    assert.equal(receiptRes.document.buffer.subarray(0, 5).toString('ascii'), '%PDF-');

    const admin = await bot.handleIncoming({ messageId: 'a2', senderJid: '919000009999@s.whatsapp.net', text: 'ADMIN' });
    assert.match(admin, /Admin Rental Portfolio Summary/);
    assert.match(admin, /Collected Revenue: Rs\. 5,500/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('6. Duplicate messages, invalid input, rate limiting, and PII masking', async () => {
  const tmp = makeTempDir();
  try {
    const config = loadConfig({ RATE_LIMIT_MAX_REQUESTS: '2', RATE_LIMIT_WINDOW_MS: '60000' });
    const { client } = makeMockClient();
    const store = new BotOperationalStore(tmp);
    const bot = new MarwaBotHandler({ config, marwaClient: client, store, logger: {} });

    const first = await bot.handleIncoming({ messageId: 'dup1', senderJid: '919000000001@s.whatsapp.net', text: 'HI' });
    assert.ok(first);
    const dup = await bot.handleIncoming({ messageId: 'dup1', senderJid: '919000000001@s.whatsapp.net', text: 'HI' });
    assert.equal(dup, null);

    const inj = await bot.handleIncoming({ messageId: 'inj1', senderJid: '919000000001@s.whatsapp.net', text: 'process.exit(1)\n; DROP TABLE' });
    assert.match(inj, /Unknown command/);

    const limited = await bot.handleIncoming({ messageId: 'lim1', senderJid: '919000000001@s.whatsapp.net', text: 'HI' });
    assert.match(limited, /Too many requests/);

    assert.equal(maskPhone('+91 87970 27847'), '***7847');
    assert.equal(sanitizeInput('hello\x00world'), 'hello world');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('7. Reminders require admin approval, prevent duplicates, and respect opt-out', async () => {
  const tmp = makeTempDir();
  try {
    const { client } = makeMockClient();
    const store = new BotOperationalStore(tmp);
    const reminders = new ReminderService({ marwaClient: client, store });

    const pending = await reminders.generatePendingReminders({ periodKey: '2026-11' });
    assert.equal(pending.length, 1);
    assert.equal(pending[0].tenantName, 'Alice Mock');

    // Refuses unapproved bulk send
    await assert.rejects(
      () => reminders.sendApprovedReminders({ approved: false, periodKey: '2026-11', sendFn: async () => ({}) }),
      /Administrator approval is required/
    );

    const sentLog = [];
    const results = await reminders.sendApprovedReminders({
      approved: true,
      periodKey: '2026-11',
      sendFn: async (jid, text) => {
        sentLog.push({ jid, text });
        return { key: { id: 'wa-msg-1' } };
      },
    });
    assert.equal(results.length, 1);
    assert.equal(sentLog.length, 1);
    assert.equal(sentLog[0].jid, toWhatsAppJid('9000000001'));

    // Duplicate reminder prevented
    const pendingAfter = await reminders.generatePendingReminders({ periodKey: '2026-11' });
    assert.equal(pendingAfter.length, 0);

    // Opt-out respected
    store.setOptOut('9000000001', true);
    const pendingOptOut = await reminders.generatePendingReminders({ periodKey: '2026-12' });
    assert.equal(pendingOptOut.length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('8. Outgoing test message matches exact required template', () => {
  assert.match(TEST_MESSAGE_BODY, /Dedicated Bot Number: \+91 87970 27847/);
  assert.match(TEST_MESSAGE_BODY, /System: Marwa Renting/);
  assert.match(TEST_MESSAGE_BODY, /automated test notification/);
});

test('9. Interactive /statement supports admin person & building flows and tenant isolation', async () => {
  const tmp = makeTempDir();
  try {
    const config = loadConfig({ ADMIN_WHATSAPP_NUMBERS: '+919000009999' });
    const { client } = makeMockClient();
    const store = new BotOperationalStore(tmp);
    const bot = new MarwaBotHandler({ config, marwaClient: client, store, logger: {} });

    // Admin chooses Person statement
    const s1 = await bot.handleIncoming({ messageId: 'st1', senderJid: '919000009999@s.whatsapp.net', text: '/statement' });
    assert.match(s1, /1\. Person/);
    assert.match(s1, /2\. Building/);

    const s2 = await bot.handleIncoming({ messageId: 'st2', senderJid: '919000009999@s.whatsapp.net', text: '1' });
    assert.match(s2, /Enter the tenant name/);

    const s3 = await bot.handleIncoming({ messageId: 'st3', senderJid: '919000009999@s.whatsapp.net', text: 'Alice' });
    assert.match(s3.text, /STATEMENT: Alice Mock/);
    assert.match(s3.text, /Outstanding Balance: Rs\. 1,600/);
    assert.equal(Buffer.isBuffer(s3.document?.buffer), true);
    assert.equal(s3.document.buffer.subarray(0, 5).toString('ascii'), '%PDF-');

    // Admin chooses Building statement
    await bot.handleIncoming({ messageId: 'st4', senderJid: '919000009999@s.whatsapp.net', text: '/statement' });
    const b2 = await bot.handleIncoming({ messageId: 'st5', senderJid: '919000009999@s.whatsapp.net', text: '2' });
    assert.match(b2, /Which building/);

    const b3 = await bot.handleIncoming({ messageId: 'st6', senderJid: '919000009999@s.whatsapp.net', text: 'Kidaren New' });
    assert.match(b3.text, /BUILDING STATEMENT: Kidaren New/);
    assert.match(b3.text, /Collected: Rs\. 1,500/);
    assert.equal(Buffer.isBuffer(b3.document?.buffer), true);
    assert.equal(b3.document.buffer.subarray(0, 5).toString('ascii'), '%PDF-');

    // Verified tenant gets only their own statement confirmation
    const t1 = await bot.handleIncoming({ messageId: 'st7', senderJid: '919000000001@s.whatsapp.net', text: '/statement' });
    assert.match(t1, /Alice Mock/);
    const t2 = await bot.handleIncoming({ messageId: 'st8', senderJid: '919000000001@s.whatsapp.net', text: 'YES' });
    assert.match(t2.text, /STATEMENT: Alice Mock/);
    assert.equal(t2.document.buffer.subarray(0, 5).toString('ascii'), '%PDF-');

    // Group commands work when explicit command is used; plain chat in group is ignored
    const grpChat = await bot.handleIncoming({ messageId: 'st9', senderJid: '120363413830183971@g.us', participantJid: '919000009999@s.whatsapp.net', text: 'good morning everyone' });
    assert.equal(grpChat, null);
    const grpCmd = await bot.handleIncoming({ messageId: 'st10', senderJid: '120363413830183971@g.us', participantJid: '919000009999@s.whatsapp.net', text: '/statement' });
    assert.match(grpCmd, /Which statement do you need/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
