// Shared protections: response headers, login throttling, and the rule for which
// addresses the server may download files from.
import crypto from 'node:crypto';

// The app loads nothing but its own files (plus the Bengali web font).
const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com", "img-src 'self' data: blob:", "media-src 'self' blob:",
  "object-src 'none'", "base-uri 'none'", "form-action 'self'",
];

export function securityHeaders(_req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', [...CSP, "frame-ancestors 'none'"].join('; '));
  next();
}

// Messenger shows the order form in a frame of its own on computers.
export function framedByMessenger(_req, res, next) {
  res.setHeader('Content-Security-Policy', [...CSP, 'frame-ancestors https://*.facebook.com https://*.messenger.com'].join('; '));
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Cache-Control', 'no-store');
  next();
}

// Compares two secrets without revealing through timing how much of them matched.
export function sameSecret(a, b) {
  const digest = (v) => crypto.createHash('sha256').update(String(v ?? '')).digest();
  return !!a && !!b && crypto.timingSafeEqual(digest(a), digest(b));
}

// Counts events per key inside a sliding window. Kept in memory: a restart forgives everyone.
export function limiter({ max, windowMs, maxKeys = 10_000 }) {
  const hits = new Map(); // key -> times
  const live = (key) => (hits.get(key) || []).filter((t) => Date.now() - t < windowMs);
  return {
    blocked: (key) => live(key).length >= max,
    hit(key) {
      const times = [...live(key), Date.now()];
      hits.delete(key);
      hits.set(key, times);
      if (hits.size > maxKeys) hits.delete(hits.keys().next().value);
    },
    undo: (key) => live(key).length && hits.set(key, live(key).slice(0, -1)), // it was no failure after all
    clear: (key) => hits.delete(key),
  };
}

// ---- downloading files that messages point to ----
const MEDIA_HOST = /(^|\.)(fbcdn\.net|fbsbx\.com|facebook\.com|cdninstagram\.com|whatsapp\.net)$/;
const MAX_REDIRECTS = 3;

function mediaAddress(raw, base) {
  const u = new URL(raw, base);
  if (u.protocol !== 'https:' || u.port || !MEDIA_HOST.test(u.hostname)) throw new Error('অচেনা ঠিকানার ফাইল');
  return u;
}

// Every hop is checked, so a redirect cannot lead the server into its own network.
export async function fetchTrusted(raw) {
  let url = mediaAddress(raw);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(20_000) });
    const next = res.status >= 300 && res.status < 400 && res.headers.get('location');
    if (!next) {
      if (!res.ok) throw new Error('ফাইল নামানো যায়নি (' + res.status + ')');
      return res;
    }
    url = mediaAddress(next, url);
  }
  throw new Error('ফাইলের ঠিকানা বারবার বদলাচ্ছে');
}

// ---- handing files to the browser ----
const SAFE_TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
  mp3: 'audio/mpeg', ogg: 'audio/ogg', oga: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav',
};
const SAFE = new Set(Object.values(SAFE_TYPES).concat('audio/mp3', 'audio/x-m4a', 'audio/x-wav', 'audio/webm'));
export const typeOfName = (name) => SAFE_TYPES[String(name).split('.').pop().toLowerCase()] || '';

// Pictures, sound and video show in the page. Anything else (HTML, SVG, PDF …) came from
// a stranger and could run scripts here, so it is only ever offered as a download.
export function setFileHeaders(res, type, name = '') {
  const plain = String(type || '').split(';')[0].trim().toLowerCase();
  const safe = SAFE.has(plain);
  res.setHeader('Content-Type', safe ? plain : 'application/octet-stream');
  if (!safe) res.setHeader('Content-Disposition', 'attachment' + (name ? `; filename*=UTF-8''${encodeURIComponent(String(name).slice(0, 120)).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))}` : ''));
}
