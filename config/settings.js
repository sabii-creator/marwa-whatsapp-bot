import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');

dotenv.config({ path: path.join(PROJECT_ROOT, '.env') });

export function normalizePhone(raw) {
  if (!raw) return '';
  const str = String(raw).split('@')[0].split(':')[0];
  const digits = str.replace(/\D/g, '');
  if (digits.length > 10) return digits.slice(-10);
  return digits;
}

export function normalizeFullDigits(raw) {
  if (!raw) return '';
  return String(raw).split('@')[0].split(':')[0].replace(/\D/g, '');
}

export function toWhatsAppJid(phone) {
  const digits = normalizeFullDigits(phone);
  if (!digits) throw new Error('Invalid phone number');
  const full = digits.length === 10 ? `91${digits}` : digits;
  return `${full}@s.whatsapp.net`;
}

export function maskPhone(raw) {
  const digits = normalizeFullDigits(raw);
  if (digits.length <= 4) return '***';
  return `***${digits.slice(-4)}`;
}

export function loadConfig(env = process.env) {
  const rawAdmins = env.ADMIN_WHATSAPP_NUMBERS || '+919447817050';
  const adminNumbers = new Set(
    rawAdmins
      .split(',')
      .map((s) => normalizePhone(s))
      .filter(Boolean)
  );

  return {
    projectRoot: PROJECT_ROOT,
    sessionsDir: path.join(PROJECT_ROOT, 'sessions'),
    qrDir: path.join(PROJECT_ROOT, 'qr'),
    logsDir: path.join(PROJECT_ROOT, 'logs'),
    databaseDir: path.join(PROJECT_ROOT, 'database'),
    reportsDir: path.join(PROJECT_ROOT, 'reports'),
    botPhoneNumber: env.BOT_WHATSAPP_NUMBER || '+918797027847',
    testRecipientNumber: env.TEST_RECIPIENT_NUMBER || '+919447817050',
    adminNumbers,
    marwaApiUrl: env.MARWA_API_URL || 'https://marwa-renting.vercel.app/api/data',
    marwaBypassSecret: env.MARWA_VERCEL_BYPASS_SECRET || '',
    alertGroupJid: env.ALERT_GROUP_JID || '120363413830183971@g.us',
    groupAlertIntervalMs: Number(env.GROUP_ALERT_INTERVAL_MS || 21600000),
    rateLimitMax: Number(env.RATE_LIMIT_MAX_REQUESTS || 20),
    rateLimitWindowMs: Number(env.RATE_LIMIT_WINDOW_MS || 60000),
    duplicateTtlMs: Number(env.DUPLICATE_TTL_MS || 3600000),
  };
}
