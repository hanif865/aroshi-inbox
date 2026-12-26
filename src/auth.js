// Cookie-based admin auth (single shared password).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sameSecret } from './security.js';

// Values printed in this public repo protect nothing, so they count as "not set".
const PUBLISHED = ['dev-secret-change-me', 'change-this-to-a-long-random-string', 'change-this-to-a-strong-password'];
const own = (v) => (v && !PUBLISHED.includes(v) ? v : '');

const ADMIN = own(process.env.ADMIN_PASSWORD);
export const passwordIsSet = !!ADMIN;

// Without a SESSION_SECRET one is made up once and kept next to the database.
function sessionSecret() {
  if (own(process.env.SESSION_SECRET)) return process.env.SESSION_SECRET;
  const file = path.join(path.dirname(path.resolve(process.env.DB_PATH || './data/inbox.db')), 'session_secret');
  try { return fs.readFileSync(file, 'utf8'); } catch { /* first start */ }
  const secret = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}
const SECRET = sessionSecret();
export const COOKIE_MAX_AGE = 7 * 24 * 3600 * 1000;

// The password is part of the key: changing it signs everyone out.
const sign = (value) => crypto.createHmac('sha256', SECRET + '\n' + ADMIN).update(value).digest('base64url');

export function makeToken() {
  const issued = String(Date.now());
  return `${issued}.${sign(issued)}`;
}

export function validToken(tok) {
  if (!tok || typeof tok !== 'string') return false;
  const [issued, sig] = tok.split('.');
  return !!issued && sameSecret(sig, sign(issued)) && Date.now() - Number(issued) < COOKIE_MAX_AGE;
}

export const checkPassword = (pw) => sameSecret(pw, ADMIN);

// Signs short values for links handed to customers (order form). `kind` keeps one sort of
// link from being accepted as another.
export const signLink = (kind, value) => crypto.createHmac('sha256', SECRET).update(kind + '\n' + value).digest('base64url').slice(0, 32);
