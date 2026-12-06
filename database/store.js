import fs from 'node:fs';
import path from 'node:path';
import { normalizePhone } from '../config/settings.js';

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonSafe(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

export class BotOperationalStore {
  constructor(databaseDir) {
    this.remindersPath = path.join(databaseDir, 'reminders.json');
    this.optOutPath = path.join(databaseDir, 'optout.json');
  }

  getOptOutSet() {
    const list = readJsonSafe(this.optOutPath, []);
    return new Set(Array.isArray(list) ? list.map((p) => normalizePhone(p)).filter(Boolean) : []);
  }

  isOptedOut(phone) {
    const norm = normalizePhone(phone);
    if (!norm) return false;
    return this.getOptOutSet().has(norm);
  }

  setOptOut(phone, optedOut) {
    const norm = normalizePhone(phone);
    if (!norm) return;
    const set = this.getOptOutSet();
    if (optedOut) {
      set.add(norm);
    } else {
      set.delete(norm);
    }
    writeJsonSafe(this.optOutPath, [...set]);
  }

  getReminderHistory() {
    const data = readJsonSafe(this.remindersPath, []);
    return Array.isArray(data) ? data : [];
  }

  hasReminderBeenSent(tenantId, periodKey) {
    const history = this.getReminderHistory();
    return history.some(
      (r) => r.tenantId === tenantId && r.periodKey === periodKey && r.status === 'sent'
    );
  }

  recordReminderAttempt(entry) {
    const history = this.getReminderHistory();
    history.push({
      ...entry,
      timestamp: entry.timestamp || new Date().toISOString(),
    });
    writeJsonSafe(this.remindersPath, history);
  }
}
