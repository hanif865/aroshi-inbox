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
async function follow(raw, address, options) {
  let url = address(raw);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(url, { redirect: 'manual', ...options() });
    const next = res.status >= 300 && res.status < 400 && res.headers.get('location');
    if (!next) {
      if (!res.ok) throw new Error('ফাইল নামানো যায়নি (' + res.status + ')');
      return { res, url };
    }
    url = address(next, url);
  }
  throw new Error('ফাইলের ঠিকানা বারবার বদলাচ্ছে');
}

export const fetchTrusted = async (raw) => (await follow(raw, mediaAddress, () => ({ signal: AbortSignal.timeout(20_000) }))).res;

// ---- opening a Facebook link a customer sent ----
// Exact names only: l.facebook.com passes visitors on to any site, apps.facebook.com shows other people's pages.
const PAGE_HOSTS = new Set(['www.facebook.com', 'facebook.com', 'm.facebook.com', 'web.facebook.com', 'mbasic.facebook.com', 'fb.com', 'www.fb.com', 'fb.watch']);
const SAME_SITE = new Set(['facebook.com', 'm.facebook.com', 'web.facebook.com', 'mbasic.facebook.com']);
const NOT_TO_READ = /^\/(?:l|lm|sharer|share|dialog|plugins|logout|ajax|api|v\d+\.\d+|flx|tr)(?:\.php)?\/?$|^\/(?:sharer|dialog|plugins|ajax|api|v\d+\.\d+|flx)\//i;
const LOGIN = /^\/(?:login|checkpoint|recover|cookie|privacy\/consent)/i;
const PAGE_BYTES = 300 * 1024; // the name, text and picture stand in the first few KB

function facebookAddress(raw, base) {
  const foreign = (host) => Object.assign(new Error('ফেসবুকের বাইরের লিংক'), { foreign: true, host });
  let u;
  try { u = new URL(base || /^https?:/i.test(raw) ? raw : 'https://' + raw, base); } catch { throw foreign(''); }
  if (!['https:', 'http:'].includes(u.protocol) || u.port || u.username || u.password || !PAGE_HOSTS.has(u.hostname) || NOT_TO_READ.test(u.pathname)) throw foreign(u.hostname);
  if (LOGIN.test(u.pathname)) throw new Error('লগইন ছাড়া দেখা যায় না');
  u.protocol = 'https:';
  if (SAME_SITE.has(u.hostname)) u.hostname = 'www.facebook.com'; // the phone site wants a login
  return u;
}

// The beginning of a public Facebook page as text. Throws with `foreign` for any other address,
// before anything is sent there. No cookies, no keys, and the page's scripts are never run.
export async function fetchFacebookPage(raw) {
  const signal = AbortSignal.timeout(12_000);
  const { res, url } = await follow(String(raw), facebookAddress, () => ({ signal, headers: { accept: 'text/html', 'accept-language': 'en-US,en;q=0.9' } }));
  if (!/^text\/html\b/i.test(res.headers.get('content-type') || '')) throw new Error('এটা ওয়েব পেজ নয়');
  const text = new TextDecoder();
  let html = ''; let size = 0;
  for await (const part of res.body) { // leaving the loop closes the connection
    size += part.length;
    html += text.decode(part, { stream: true });
    if (size >= PAGE_BYTES || html.includes('</head>')) break;
  }
  return { html, url: url.href };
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
