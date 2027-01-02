// Who may sign in, and what they are. An admin runs everything; staff answer customers and
// handle orders. The super admin is an admin who also sees what the bot costs; nobody else
// knows of that account. Both first accounts come from .env, so their owner can always get in.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { ADMIN_PASSWORD, SUPER_ADMIN_PASSWORD, signSession, COOKIE_MAX_AGE } from './auth.js';
import { addUser, getOwner, getSuper, getUser, getUserByName, listUsers, touchLogin, updateUser } from './db.js';
import { sameSecret } from './security.js';

const scrypt = promisify(crypto.scrypt);
const COST = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const pack = (salt, key) => `${salt.toString('base64url')}.${key.toString('base64url')}`;

async function hash(password, salt = crypto.randomBytes(16)) {
  return pack(salt, await scrypt(password.normalize('NFKC'), salt, 32, COST));
}
async function matches(password, stored) {
  return sameSecret(await hash(password, Buffer.from(stored.split('.')[0], 'base64url')), stored);
}
// Checked for a name nobody has, so that it takes as long as a real one.
const NOBODY = pack(crypto.randomBytes(16), crypto.randomBytes(32));

const newSession = () => crypto.randomBytes(16).toString('hex');
export const publicUser = (u) => ({ id: u.id, username: u.username, name: u.name, role: u.role });
const staffView = (u) => ({ ...publicUser(u), active: !!u.active, owner: !!u.owner, last_login_at: u.last_login_at });
export const isAdmin = (u) => u.role === 'admin' || isSuper(u);
export const isSuper = (u) => u.role === 'super';
export const listStaff = (by) => listUsers().filter((u) => !isSuper(u) || isSuper(by)).map(staffView);

// ---- the accounts from .env ----
// `env_hash` remembers which password from .env was last taken over. A new one there replaces
// the account's password, which is the way back in when it is forgotten.
async function syncWithEnv(password, user, account) {
  if (!password) return;
  if (user && await matches(password, user.env_hash)) return;
  const pass_hash = await hash(password);
  const fresh = { pass_hash, env_hash: pass_hash, session_key: newSession() };
  if (user) return updateUser(user.id, fresh);
  let username = account.username;
  for (let n = 2; getUserByName(username); n++) username = account.username + n; // a staff member may have it
  addUser({ ...account, username, ...fresh });
}
await syncWithEnv(ADMIN_PASSWORD, getOwner(), { username: 'admin', name: 'অ্যাডমিন', role: 'admin', owner: 1 });
await syncWithEnv(SUPER_ADMIN_PASSWORD, getSuper(), { username: 'superadmin', name: 'সুপার অ্যাডমিন', role: 'super' });
export const canSignIn = () => !!getOwner();

// ---- signing in ----
const cleanName = (v) => String(v ?? '').trim().toLowerCase();

export async function signIn(username, password) {
  const user = getUserByName(cleanName(username));
  const ok = await matches(String(password ?? ''), user ? user.pass_hash : NOBODY);
  if (!ok || !user || !user.active) return null;
  touchLogin(user.id);
  return user;
}

export function makeToken(user) {
  const head = `${Date.now()}.${user.id}`;
  return `${head}.${signSession(head, user.session_key)}`;
}

export function userOfToken(token) {
  const [issued, id, sig] = String(token || '').split('.');
  if (!sig || !(Date.now() - Number(issued) < COOKIE_MAX_AGE)) return null;
  const user = getUser(id);
  return user && user.active && sameSecret(sig, signSession(`${issued}.${id}`, user.session_key)) ? user : null;
}

// ---- managing accounts ----
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };

const rules = {
  username(v) {
    const name = cleanName(v);
    if (!/^[a-z0-9][a-z0-9._-]{2,29}$/.test(name)) fail('ইউজারনেম ইংরেজি ছোট হাতের অক্ষর ও সংখ্যায় দিন, অন্তত ৩ অক্ষর, ফাঁকা জায়গা ছাড়া');
    return name;
  },
  name(v) {
    const name = String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
    return name || fail('স্টাফের নাম লিখুন');
  },
  role: (v) => (['admin', 'staff'].includes(v) ? v : fail('কী কাজের অ্যাকাউন্ট তা বেছে নিন')),
  password: (v) => (typeof v === 'string' && v.length >= 8 && v.length <= 200 ? v : fail('পাসওয়ার্ড অন্তত ৮ অক্ষরের দিন')),
};
const save = (job) => {
  try { return job(); } catch (e) { return /UNIQUE/i.test(e.message) ? fail('এই ইউজারনেম আগে থেকেই আছে') : fail(e.message); }
};

export async function createAccount(b) {
  const fields = { username: rules.username(b.username), name: rules.name(b.name), role: rules.role(b.role) };
  const pass_hash = await hash(rules.password(b.password));
  return staffView(getUser(save(() => addUser({ ...fields, pass_hash, session_key: newSession() }))));
}

// Returns the account, and whether its open sessions were ended.
export async function editAccount(id, b, by) {
  const user = getUser(id);
  if (!user || (isSuper(user) && by.id !== user.id)) fail('অ্যাকাউন্টটা পাওয়া যায়নি', 404);
  if (user.owner && by.id !== user.id) fail('মূল অ্যাডমিনের অ্যাকাউন্ট শুধু তিনি নিজে বদলাতে পারবেন');
  const set = {};
  for (const f of ['username', 'name', 'role']) if (b[f] !== undefined) set[f] = rules[f](b[f]);
  if (b.active !== undefined) set.active = b.active ? 1 : 0;
  const closes = set.active === 0 || (set.role && set.role !== user.role);
  if (closes && user.owner) fail('মূল অ্যাডমিনের অ্যাকাউন্ট বন্ধ করা বা স্টাফ বানানো যাবে না');
  if (closes && by.id === user.id) fail('নিজের অ্যাকাউন্ট নিজে বন্ধ করা বা স্টাফ বানানো যাবে না');
  if (b.password !== undefined) {
    if (by.id === user.id) fail('নিজের পাসওয়ার্ড "আমার অ্যাকাউন্ট" থেকে বদলান');
    set.pass_hash = await hash(rules.password(b.password));
  }
  const ended = !!(closes || set.pass_hash);
  if (ended) set.session_key = newSession();
  if (Object.keys(set).length) save(() => updateUser(user.id, set));
  return { user: staffView(getUser(user.id)), ended };
}

export const knowsPassword = (user, password) => matches(String(password ?? ''), user.pass_hash);

export async function changePassword(id, next) {
  updateUser(id, { pass_hash: await hash(rules.password(next)), session_key: newSession() });
  return getUser(id);
}
