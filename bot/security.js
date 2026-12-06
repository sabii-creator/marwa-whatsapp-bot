export function sanitizeInput(text, maxLength = 200) {
  if (!text || typeof text !== 'string') return '';
  const cleaned = text
    .replace(/[\x00-\x1F\x7F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, maxLength);
}

export class DuplicateMessageGuard {
  constructor({ ttlMs = 3600000, maxEntries = 5000 } = {}) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.seen = new Map();
  }

  isDuplicate(messageId, now = Date.now()) {
    if (!messageId) return false;
    this.#prune(now);
    if (this.seen.has(messageId)) return true;
    this.seen.set(messageId, now);
    return false;
  }

  #prune(now) {
    for (const [key, ts] of this.seen.entries()) {
      if (now - ts > this.ttlMs) {
        this.seen.delete(key);
      }
    }
    while (this.seen.size > this.maxEntries) {
      const oldestKey = this.seen.keys().next().value;
      this.seen.delete(oldestKey);
    }
  }
}

export class SlidingWindowRateLimiter {
  constructor({ maxRequests = 20, windowMs = 60000 } = {}) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
    this.buckets = new Map();
  }

  allow(senderId, now = Date.now()) {
    const bucket = this.buckets.get(senderId) || [];
    const cutoff = now - this.windowMs;
    const active = bucket.filter((ts) => ts >= cutoff);
    if (active.length >= this.maxRequests) {
      this.buckets.set(senderId, active);
      return false;
    }
    active.push(now);
    this.buckets.set(senderId, active);
    return true;
  }
}
