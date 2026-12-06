import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createWhatsAppSession, hasSavedSession } from './auth/whatsappAuth.js';
import { MarwaBotHandler } from './bot/commands.js';
import { ReminderService } from './bot/reminders.js';
import { loadConfig, toWhatsAppJid } from './config/settings.js';
import { BotOperationalStore } from './database/store.js';
import { MarwaReadOnlyClient } from './integrations/marwaClient.js';

export const TEST_MESSAGE_BODY = `Hello! 👋

This is a test message from Marwa Renting.

Your Marwa Renting WhatsApp assistant is being configured successfully.

Dedicated Bot Number: +91 87970 27847

System: Marwa Renting

This is an automated test notification.`;

function extractText(msg) {
  const m = msg?.message;
  if (!m) return '';
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.buttonsResponseMessage?.selectedDisplayText ||
    m.listResponseMessage?.title ||
    ''
  );
}

function logLine(logsDir, line) {
  fs.mkdirSync(logsDir, { recursive: true });
  const entry = `${new Date().toISOString()} ${line}\n`;
  fs.appendFileSync(path.join(logsDir, 'bot.log'), entry, 'utf8');
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const config = loadConfig();
  const marwaClient = new MarwaReadOnlyClient({
    apiUrl: config.marwaApiUrl,
    bypassSecret: config.marwaBypassSecret,
  });
  const store = new BotOperationalStore(config.databaseDir);
  let activeSock = null;
  const sendGroupAlert = async (alertText) => {
    if (!activeSock || !config.alertGroupJid) return;
    await activeSock.sendMessage(config.alertGroupJid, { text: alertText });
  };
  const bot = new MarwaBotHandler({ config, marwaClient, store, onSendGroupAlert: sendGroupAlert });
  const reminders = new ReminderService({ marwaClient, store });

  if (args.has('--preview-reminders')) {
    const pending = await reminders.generatePendingReminders();
    console.log(`Pending reminders (${pending.length}):`);
    for (const item of pending) {
      console.log(`- ${item.tenantName} (${item.maskedPhone}): ${item.outstanding} INR [${item.building} ${item.unit}]`);
    }
    return;
  }

  if (args.has('--send-test')) {
    if (!hasSavedSession(config.sessionsDir)) {
      console.error(
        '[TEST ABORTED] No authenticated WhatsApp session found in G:\\MarwaRentingWhatsAppBot\\sessions.\n' +
          'Run "npm run link" first, scan the QR code with +91 87970 27847, and then re-run --send-test with explicit approval.'
      );
      process.exitCode = 2;
      return;
    }

    await createWhatsAppSession({
      config,
      onConnected: async (sock) => {
        const jid = toWhatsAppJid(config.testRecipientNumber);
        const sent = await sock.sendMessage(jid, { text: TEST_MESSAGE_BODY });
        const result = {
          submission: 'accepted',
          messageId: sent?.key?.id || null,
          status: sent?.status ?? 'submitted',
          timestamp: new Date().toISOString(),
        };
        logLine(config.logsDir, `[TEST_MESSAGE] result=${JSON.stringify(result)}`);
        console.log('[TEST_MESSAGE] Result:', JSON.stringify(result, null, 2));
        setTimeout(() => {
          sock.end(undefined);
          process.exit(0);
        }, 1500);
      },
    });
    return;
  }

  if (args.has('--send-reminders')) {
    if (!args.has('--approve')) {
      console.error('Refusing to send bulk reminders without explicit --approve flag.');
      process.exitCode = 2;
      return;
    }
    if (!hasSavedSession(config.sessionsDir)) {
      console.error('[ABORTED] Link the dedicated WhatsApp account first via "npm run link".');
      process.exitCode = 2;
      return;
    }
    await createWhatsAppSession({
      config,
      onConnected: async (sock) => {
        const results = await reminders.sendApprovedReminders({
          approved: true,
          sendFn: (jid, text) => sock.sendMessage(jid, { text }),
        });
        console.log(`Processed ${results.length} approved reminders.`);
        setTimeout(() => {
          sock.end(undefined);
          process.exit(0);
        }, 1500);
      },
    });
    return;
  }

  const linkOnly = args.has('--link-only');
  let lastSeenUpdatedAt = null;
  let alertTimer = null;

  if (!linkOnly && process.env.PORT) {
    const port = Number(process.env.PORT);
    http
      .createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, service: 'marwa-renting-whatsapp-bot' }));
      })
      .listen(port, '0.0.0.0', () => {
        console.log(`[HTTP] Health check server listening on 0.0.0.0:${port}`);
      });
  }

  await createWhatsAppSession({
    config,
    linkOnly,
    onConnected: async (sock) => {
      activeSock = sock;
      if (linkOnly || !config.alertGroupJid) return;

      const checkAndAlert = async () => {
        try {
          const portfolio = await marwaClient.fetchPortfolio();
          if (portfolio.updatedAt && lastSeenUpdatedAt && portfolio.updatedAt !== lastSeenUpdatedAt) {
            const msg = bot.buildGroupAlertMessage(portfolio);
            await sock.sendMessage(config.alertGroupJid, { text: `🔔 *Database Updated*\n\n${msg}` });
          }
          if (portfolio.updatedAt) lastSeenUpdatedAt = portfolio.updatedAt;
        } catch {
          /* ignore transient poll error */
        }
      };

      await checkAndAlert();
      if (alertTimer) clearInterval(alertTimer);
      alertTimer = setInterval(checkAndAlert, Math.min(config.groupAlertIntervalMs, 300000));
    },
    onMessage: async (sock, msg) => {
      const text = extractText(msg);
      const reply = await bot.handleIncoming({
        messageId: msg.key.id,
        senderJid: msg.key.remoteJid,
        participantJid: msg.key.participant || '',
        text,
      });
      if (reply) {
        if (typeof reply === 'object' && reply.document) {
          await sock.sendMessage(
            msg.key.remoteJid,
            {
              document: reply.document.buffer,
              mimetype: reply.document.mimetype,
              fileName: reply.document.fileName,
              caption: reply.document.caption || reply.text,
            },
            { quoted: msg }
          );
        } else {
          await sock.sendMessage(msg.key.remoteJid, { text: String(reply) }, { quoted: msg });
        }
      }
    },
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isMain) {
  main().catch((err) => {
    console.error('[FATAL]', err.message);
    process.exitCode = 1;
  });
}
