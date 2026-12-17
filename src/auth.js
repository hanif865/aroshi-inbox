// Minimal cookie-based admin auth (single shared password).
import crypto from 'node:crypto';

const SECRET = process.env.SESSION_SECRET || 'dev-secret-change-me';
const ADMIN = process.env.ADMIN_PASSWORD || '';
const MAX_AGE_MS = 7 * 24 * 3600 * 1000;

function sign(value) {
  return crypto.createHmac('sha256', SECRET).update(value).digest('base64url');
}

export function makeToken() {
  const issued = String(Date.now());
  return `${issued}.${sign(issued)}`;
}

export function validToken(tok) {
  if (!tok || typeof tok !== 'string') return false;
  const [issued, sig] = tok.split('.');
  if (!issued || !sig) return false;
  const expected = sign(issued);
  // constant-time compare
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  return Date.now() - Number(issued) < MAX_AGE_MS;
}

export function checkPassword(pw) {
  if (!ADMIN) return false;
  const a = Buffer.from(String(pw));
  const b = Buffer.from(ADMIN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export const COOKIE_MAX_AGE = MAX_AGE_MS;
