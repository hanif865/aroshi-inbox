// Everyone signs in as themselves, and staff reach only what their work needs.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aroshi-acc-'));
process.env.DB_PATH = path.join(dir, 'inbox.db');
process.env.PORT = '0';
process.env.POLLER_ENABLED = 'false';
process.env.ADMIN_PASSWORD = 'owner password';

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opt) => (String(url).startsWith('http://127.0.0.1') ? realFetch(url, opt)
  : new Response(JSON.stringify({ message_id: 'mid.' + Math.random() }), { headers: { 'content-type': 'application/json' } }));

const { server, app } = await import('../src/server.js');
const db = await import('../src/db.js');
let base; let admin; let ip = 0;
const call = (method, p, cookie, body, headers = {}) => realFetch(base + p, {
  method, redirect: 'manual', headers: { 'Content-Type': 'application/json', ...(cookie && { cookie }), ...headers }, ...(body && { body: JSON.stringify(body) }),
});
const login = async (username, password, from = '10.1.0.' + ++ip) => {
  const res = await call('POST', '/api/login', null, { username, password }, { 'X-Forwarded-For': from });
  return { status: res.status, cookie: (res.headers.get('set-cookie') || '').split(';')[0], body: await res.json() };
};
let n = 0;
const addStaff = async (extra = {}) => {
  const username = 'staff' + ++n;
  const res = await call('POST', '/api/staff', admin, { username, name: 'রিমা', role: 'staff', password: 'staff password', ...extra });
  const { user } = await res.json();
  return { ...user, cookie: (await login(username, extra.password || 'staff password')).cookie };
};

before(async () => {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
  admin = (await login('admin', 'owner password')).cookie;
  db.savePage({ id: 'p1', name: 'Shop', token: 't', active: true });
  db.upsertConversation({ id: 'c1', page_id: 'p1', customer_id: 'u1', customer_name: 'Karim', channel: 'messenger' });
});
after(() => setTimeout(() => process.exit(), 50));

test('the password from .env opens the first account, called admin', async () => {
  const ok = await login('Admin ', 'owner password');
  assert.equal(ok.status, 200);
  assert.equal(ok.body.user.role, 'admin');
  assert.equal((await login('admin', 'wrong password')).status, 401);
  assert.equal((await login('', 'owner password')).status, 401);
  assert.equal((await login('nobody', 'owner password')).status, 401);
});

test('an unknown name and a wrong password get the same answer', async () => {
  assert.deepEqual((await login('nobody', 'x')).body, (await login('admin', 'x')).body);
});

test('staff sign in as themselves', async () => {
  const s = await addStaff();
  const me = await (await call('GET', '/api/me', s.cookie)).json();
  assert.deepEqual(me, { authed: true, user: { id: s.id, username: s.username, name: 'রিমা', role: 'staff' } });
  assert.deepEqual(await (await call('GET', '/api/me')).json(), { authed: false });
});

test('passwords are stored only as salted hashes and never sent out', async () => {
  const a = await addStaff(); const b = await addStaff();
  const list = await (await call('GET', '/api/staff', admin)).text();
  assert.doesNotMatch(list, /hash|session_key|scrypt|seeded/);
  assert.notEqual(db.getUser(a.id).pass_hash, db.getUser(b.id).pass_hash);
  for (const f of fs.readdirSync(dir).filter((x) => x.startsWith('inbox.db'))) {
    const raw = fs.readFileSync(path.join(dir, f));
    assert.ok(!raw.includes('staff password') && !raw.includes('owner password'), f);
  }
});

// Everything staff may call. A new route is closed to them until it is added here.
const STAFF_MAY = new Set(`
GET /api/pages|GET /api/events|GET /api/quick-replies|POST /api/quick-replies|DELETE /api/quick-replies/:id
GET /api/ai/settings|GET /api/shop|POST /api/me/password
GET /api/conversations|GET /api/search|GET /api/conversations/:id/messages|GET /api/conversations/:id/order
POST /api/conversations/:id/read|POST /api/conversations/:id/send|POST /api/conversations/:id/send-media
POST /api/conversations/:id/send-products|POST /api/conversations/:id/assist|POST /api/conversations/:id/folder
POST /api/conversations/:id/ai|POST /api/conversations/:id/test|POST /api/conversations/:id/backfill
GET /api/comments|POST /api/comments/:id/send|POST /api/comments/:id/ignore|POST /api/posts/:id/products
GET /api/leads|PATCH /api/leads/:id|POST /api/leads/:id/sync|GET /api/uploads/:name|GET /api/media
`.trim().split(/[|\n]/));
const OPEN = /^\/api\/(login|logout|me|o\/:code|webhook\/(messenger|tiktok|referral|safecommerce))$/;

test('staff are kept out of every route that is not theirs', async () => {
  const s = await addStaff();
  const routes = app._router.stack.filter((l) => l.route && String(l.route.path).startsWith('/api/'))
    .flatMap((l) => Object.keys(l.route.methods).map((m) => [m.toUpperCase(), l.route.path])).filter(([, p]) => !OPEN.test(p));
  assert.ok(routes.length > 50);
  for (const [method, p] of routes) {
    const url = p.replace(/:\w+/g, 'zz');
    assert.equal((await call(method, url)).status, 401, `${method} ${p} without a login`);
    if (!STAFF_MAY.has(`${method} ${p}`)) assert.equal((await call(method, url, s.cookie)).status, 403, `${method} ${p} as staff`);
  }
  for (const r of STAFF_MAY) assert.ok(routes.some(([m, p]) => `${m} ${p}` === r), `${r} is gone`);
  assert.equal((await call('GET', '/api/conversations', s.cookie)).status, 200);
  assert.equal((await call('GET', '/api/leads', s.cookie)).status, 200);
});

test('staff see whether the bot is on, not its keys or instructions', async () => {
  db.saveAiSettings({ enabled: true, system_prompt: 'গোপন নির্দেশ', openai_api_key: 'sk-abcdefgh1234' });
  db.saveChannelAiConfig({ channel_id: 'p1', enabled: true, system_prompt: 'পেজের নির্দেশ' });
  const s = await addStaff();
  assert.deepEqual(await (await call('GET', '/api/ai/settings', s.cookie)).json(),
    { settings: { enabled: true }, channels: [{ channel_id: 'p1', enabled: 1 }] });
  assert.match(await (await call('GET', '/api/ai/settings', admin)).text(), /গোপন নির্দেশ/);
});

test('switching an account off ends its session at once', async () => {
  const s = await addStaff();
  const live = await call('GET', '/api/events', s.cookie);
  assert.equal(live.status, 200);
  assert.equal((await call('PATCH', '/api/staff/' + s.id, admin, { active: false })).status, 200);
  assert.equal((await call('GET', '/api/conversations', s.cookie)).status, 401);
  assert.equal((await login(s.username, 'staff password')).status, 401);
  const reader = live.body.getReader();
  const ended = (async () => { while (!(await reader.read()).done); return true; })();
  assert.ok(await Promise.race([ended, new Promise((r) => setTimeout(() => r(false), 2000).unref())]), 'live updates stop too');
  await call('PATCH', '/api/staff/' + s.id, admin, { active: true });
  assert.equal((await call('GET', '/api/conversations', s.cookie)).status, 401, 'the old session stays closed');
  assert.equal((await login(s.username, 'staff password')).status, 200);
});

test('an admin can give a new password when someone forgets theirs', async () => {
  const s = await addStaff();
  assert.equal((await call('PATCH', '/api/staff/' + s.id, admin, { password: 'a new password' })).status, 200);
  assert.equal((await call('GET', '/api/conversations', s.cookie)).status, 401);
  assert.equal((await login(s.username, 'staff password')).status, 401);
  assert.equal((await login(s.username, 'a new password')).status, 200);
});

test('people change their own password only by knowing the old one', async () => {
  const s = await addStaff();
  const other = (await login(s.username, 'staff password')).cookie;
  assert.equal((await call('POST', '/api/me/password', s.cookie, { current: 'nope', next: 'my own password' })).status, 400);
  const res = await call('POST', '/api/me/password', s.cookie, { current: 'staff password', next: 'my own password' });
  assert.equal(res.status, 200);
  const fresh = res.headers.get('set-cookie').split(';')[0];
  assert.equal((await call('GET', '/api/conversations', fresh)).status, 200, 'still signed in here');
  assert.equal((await call('GET', '/api/conversations', other)).status, 401, 'signed out elsewhere');
  assert.equal((await login(s.username, 'my own password')).status, 200);
});

test('names and passwords that will not work are explained', async () => {
  const add = (b) => call('POST', '/api/staff', admin, { username: 'valid.name', name: 'x', role: 'staff', password: 'long enough', ...b });
  for (const bad of [{ username: 'ab' }, { username: 'রিমা আপু' }, { username: 'admin' }, { username: 'ADMIN' }, { password: 'short' }, { password: 12345678 }, { role: 'boss' }, { name: '' }]) {
    const res = await add(bad);
    assert.equal(res.status, 400, JSON.stringify(bad));
    assert.match((await res.json()).error, /[ঀ-৿]/);
  }
});

test('nobody can lock the shop out of its own admin account', async () => {
  const owner = (await (await call('GET', '/api/me', admin)).json()).user;
  for (const b of [{ active: false }, { role: 'staff' }]) assert.equal((await call('PATCH', '/api/staff/' + owner.id, admin, b)).status, 400);
  const second = await addStaff({ role: 'admin' });
  assert.equal((await call('PATCH', '/api/staff/' + owner.id, second.cookie, { password: 'taken over 1' })).status, 400);
  assert.equal((await call('PATCH', '/api/staff/' + second.id, second.cookie, { role: 'staff' })).status, 400, 'nor oneself');
  assert.equal((await login('admin', 'owner password')).status, 200);
  assert.equal((await call('PATCH', '/api/staff/999', admin, { name: 'x' })).status, 404);
});

test('guessing is stopped even when the guesser can sign in as themselves', async () => {
  const s = await addStaff();
  for (let i = 0; i < 10; i++) {
    assert.equal((await login('admin', 'guess' + i, '10.2.0.1')).status, 401);
    if (i % 3 === 0) assert.equal((await login(s.username, 'staff password', '10.2.0.1')).status, 200);
  }
  assert.equal((await login('admin', 'owner password', '10.2.0.1')).status, 429);
  assert.equal((await login('admin', 'owner password', '10.2.0.2')).status, 200);
  const many = await Promise.all(Array.from({ length: 25 }, (_, i) => login('admin', 'par' + i, '10.2.0.3')));
  assert.ok(many.filter((r) => r.status === 401).length <= 10, 'nor by asking all at once');
});

test('a chat shows which of the staff wrote', async () => {
  const s = await addStaff({ name: 'সুমন' });
  const { message } = await (await call('POST', '/api/conversations/c1/send', s.cookie, { text: 'জি, আছে' })).json();
  assert.equal(message.staff, 'সুমন');
  const msgs = await (await call('GET', '/api/conversations/c1/messages', admin)).json();
  assert.equal(msgs.find((m) => m.text === 'জি, আছে').staff, 'সুমন');
});

// A new start of the app on the same data, with other settings.
const restart = (file, env, body) => new Promise((done) => {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    const { server } = await import('./src/server.js');
    if (!server.listening) await new Promise((r) => server.once('listening', r));
    const login = async (username, password) => (await fetch('http://127.0.0.1:' + server.address().port + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) })).status;
    const db = await import('./src/db.js');
    ${body}
    process.exit();`], { env: { ...process.env, DB_PATH: path.join(dir, file), PORT: '0', ...env } });
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  child.on('close', () => done(/RESULT (.*)/.exec(out)?.[1] || out));
});

test('a new password in .env is the way back in, and only then replaces the chosen one', async () => {
  const say = (list) => `console.log('RESULT ' + [${list}].join(' '));`;
  const try2 = say("await login('admin','first password'), await login('admin','second password')");
  assert.equal(await restart('again.db', { ADMIN_PASSWORD: 'first password' }, try2), '200 401');
  // chosen in the app: the same .env must not undo it
  assert.equal(await restart('again.db', { ADMIN_PASSWORD: 'first password' }, `
    const { changePassword } = await import('./src/accounts.js');
    await changePassword(db.getUserByName('admin').id, 'chosen in the app'); ${say("await login('admin','chosen in the app')")}`), '200');
  assert.equal(await restart('again.db', { ADMIN_PASSWORD: 'first password' }, say("await login('admin','chosen in the app'), await login('admin','first password')")), '200 401');
  assert.equal(await restart('again.db', { ADMIN_PASSWORD: 'second password' }, try2), '401 200');
});
