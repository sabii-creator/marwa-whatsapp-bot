import fs from 'node:fs';
import path from 'node:path';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import qrcodeTerminal from 'qrcode-terminal';
import { maskPhone, normalizePhone } from '../config/settings.js';

export function hasSavedSession(sessionsDir) {
  return fs.existsSync(path.join(sessionsDir, 'creds.json'));
}

export async function createWhatsAppSession({
  config,
  onMessage,
  onConnected,
  onDisconnected,
  linkOnly = false,
}) {
  fs.mkdirSync(config.sessionsDir, { recursive: true });
  fs.mkdirSync(config.qrDir, { recursive: true });

  const credsPath = path.join(config.sessionsDir, 'creds.json');
  if (!fs.existsSync(credsPath) && process.env.WA_CREDS_B64) {
    fs.writeFileSync(credsPath, Buffer.from(process.env.WA_CREDS_B64, 'base64'));
  }

  const { state, saveCreds } = await useMultiFileAuthState(config.sessionsDir);
  const waWebVer = await fetchLatestWaWebVersion().catch(() => null);
  const version = waWebVer?.version || (await fetchLatestBaileysVersion()).version;
  const logger = pino({ level: 'silent' }); // Never print session keys or credentials

  const sock = makeWASocket({
    version,
    logger,
    auth: state,
    printQRInTerminal: false,
    browser: Browsers.macOS('Chrome'),
    syncFullHistory: false,
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      const qrPath = path.join(config.qrDir, 'whatsapp-qr.png');
      await QRCode.toFile(qrPath, qr, { width: 320, margin: 2 });
      console.log(`\n[QR] Scan this QR code using your dedicated WhatsApp (${config.botPhoneNumber}):`);
      qrcodeTerminal.generate(qr, { small: true });
      console.log(`[QR] Saved PNG to: ${qrPath}\n`);
    }

    if (connection === 'open') {
      const linkedPhone = normalizePhone(sock.user?.id);
      const expectedBot = normalizePhone(config.botPhoneNumber);
      if (expectedBot && linkedPhone && linkedPhone !== expectedBot) {
        console.error(
          `[AUTH ERROR] Linked account (${maskPhone(linkedPhone)}) does not match ` +
            `dedicated bot number (${maskPhone(expectedBot)}). Closing session to protect personal account.`
        );
        sock.end(new Error('Account mismatch'));
        return;
      }
      console.log(`[WHATSAPP] Connected as dedicated number ${maskPhone(linkedPhone || expectedBot)}`);
      if (onConnected) await onConnected(sock);
      if (linkOnly) {
        console.log('[WHATSAPP] Link verified and session saved. Exiting --link-only mode.');
        sock.end(undefined);
        setTimeout(() => process.exit(0), 500);
      }
    }

    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const isRestartRequired = statusCode === DisconnectReason.restartRequired || statusCode === 515;
      const shouldReconnect =
        isRestartRequired || (statusCode !== DisconnectReason.loggedOut && !linkOnly);
      console.log(`[WHATSAPP] Connection closed (code=${statusCode || 'unknown'}).`);
      if (isRestartRequired) {
        console.log('[WHATSAPP] Restart required after pairing; reconnecting with saved session...');
        setTimeout(() => {
          void createWhatsAppSession({
            config,
            onMessage,
            onConnected,
            onDisconnected,
            linkOnly,
          });
        }, 1000);
        return;
      }
      if (onDisconnected) await onDisconnected(statusCode, shouldReconnect);
    }
  });

  if (onMessage) {
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const msg of messages) {
        if (!msg.message || msg.key.fromMe) continue;
        await onMessage(sock, msg);
      }
    });
  }

  return sock;
}
