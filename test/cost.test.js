// What every answer costs, for the super admin only. Facebook and the model are faked.
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aroshi-cost-'));
process.env.DB_PATH = path.join(dir, 'inbox.db');
process.env.PORT = '0';
process.env.POLLER_ENABLED = 'false';
process.env.TYPING_MS_PER_CHAR = '0';
process.env.ADMIN_PASSWORD = 'owner password';
process.env.SUPER_ADMIN_PASSWORD = 'super password';
const MP3 = Buffer.from([0xff, 0xfb, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const json = (body) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

const USED = { prompt_tokens: 5000, prompt_tokens_details: { cached_tokens: 4096 }, completion_tokens: 200, completion_tokens_details: { reasoning_tokens: 150 } };
const ONE = (904 * 0.10 + 4096 * 0.01 + 200 * 0.50) / 1e6; // dollars, for one such call on gpt-6-luna
let drafts = []; let used = USED; let sendFails = false; let n = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opt = {}) => {
  const u = String(url);
  if (u.startsWith('http://127.0.0.1')) return realFetch(url, opt);
  if (u.includes('audio/transcriptions')) return json({ text: 'দাম কত', usage: { type: 'duration', seconds: 30 } });
  if (u.includes('api.openai.com')) return json({ choices: [{ message: { content: drafts.length ? drafts.shift() : 'উত্তর ' + ++n } }], usage: used });
  if (u.includes('fbsbx')) return new Response(MP3);
  if (sendFails) return new Response(JSON.stringify({ error: { message: 'down' } }), { status: 500 });
  return json({ message_id: 'm' + ++n });
};

const { server } = await import('../src/server.js');
const db = await import('../src/db.js');
const { scheduleAiReply } = await import('../src/ai.js');
const { storeMessages } = await import('../src/poller.js');
const { priceOf } = await import('../src/usage.js');
let base; let admin; let boss; let ip = 0;
const call = (method, p, cookie, body) => realFetch(base + p, {
  method, headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.2.0.' + ++ip, ...(cookie && { cookie }) }, ...(body && { body: JSON.stringify(body) }),
});
const login = async (username, password) => {
  const res = await call('POST', '/api/login', null, { username, password });
  return { status: res.status, cookie: (res.headers.get('set-cookie') || '').split(';')[0], user: (await res.json()).user };
};
const cost = async (query = 'days=1') => (await call('GET', '/api/cost?' + query, boss)).json();
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

let c = 0;
// A customer writes, the bot answers. Returns the chat's id.
async function chat(text, { attachments, wait = 250 } = {}) {
  const id = 'c' + ++c;
  db.upsertConversation({ id, page_id: 'p1', customer_id: 'u' + c, customer_name: 'Karim ' + c, last_message_text: '' });
  await say(id, text, { attachments, wait });
  return id;
}
async function say(id, text, { attachments, wait = 250 } = {}) {
  storeMessages('p1', id, [{ id: 'in' + ++n, from: { id: 'u' + id.slice(1) }, message: text, ...(attachments && { attachments: { data: attachments } }), created_time: new Date().toISOString() }], { trackUnread: true, emitEvents: true });
  scheduleAiReply(id);
  await sleep(1000 + wait);
}

before(async () => {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
  db.savePage({ id: 'p1', name: 'Shop', token: 't', active: true });
  db.saveAiSettings({ enabled: true, provider: 'openai', openai_api_key: 'k', openai_model: 'gpt-6-luna', system_prompt: 'বেল্ট ৩৫০ টাকা', reply_delay_new: 1, reply_delay_low: 1 });
  db.saveChannelAiConfig({ channel_id: 'p1', enabled: true });
  admin = (await login('admin', 'owner password')).cookie;
  boss = (await login('superadmin', 'super password')).cookie;
});
beforeEach(() => { drafts = []; used = USED; sendFails = false; db.default.exec('DELETE FROM ai_usage'); });
after(() => setTimeout(() => process.exit(), 50));

// ---- who sees it ----
test('the super admin has an account of their own, apart from the admin', async () => {
  const s = await login('superadmin', 'super password');
  assert.equal(s.status, 200);
  assert.equal(s.user.role, 'super');
  assert.equal((await login('admin', 'owner password')).user.role, 'admin');
  assert.equal((await login('superadmin', 'owner password')).status, 401);
});

test('only the super admin sees what the bot costs', async () => {
  await call('POST', '/api/staff', admin, { username: 'rima', name: 'রিমা', role: 'staff', password: 'staff password' });
  const staff = (await login('rima', 'staff password')).cookie;
  for (const [method, p] of [['GET', '/api/cost'], ['POST', '/api/cost/rate']]) {
    assert.equal((await call(method, p, null, method === 'POST' ? { rate: 1 } : undefined)).status, 401);
    assert.equal((await call(method, p, staff, method === 'POST' ? { rate: 1 } : undefined)).status, 403);
    assert.equal((await call(method, p, admin, method === 'POST' ? { rate: 1 } : undefined)).status, 403);
  }
  assert.equal((await call('GET', '/api/cost', boss)).status, 200);
});

test('the super admin can do what an admin can', async () => {
  for (const p of ['/api/report', '/api/staff', '/api/pages/all', '/api/crm/settings']) assert.equal((await call('GET', p, boss)).status, 200, p);
  assert.ok((await (await call('GET', '/api/ai/settings', boss)).json()).settings.system_prompt);
});

test('an admin neither sees the super admin, nor becomes, makes or changes one', async () => {
  const id = db.getUserByName('superadmin').id;
  const names = async (who) => (await (await call('GET', '/api/staff', who)).json()).staff.map((s) => s.username);
  assert.ok(!(await names(admin)).includes('superadmin'));
  assert.ok((await names(boss)).includes('superadmin'));
  assert.equal((await call('PATCH', '/api/staff/' + id, admin, { password: 'taken over' })).status, 404);
  assert.equal((await call('PATCH', '/api/staff/' + id, admin, { active: false })).status, 404);
  assert.equal((await call('POST', '/api/staff', admin, { username: 'sly', name: 'Sly', role: 'super', password: 'long password' })).status, 400);
  assert.equal((await call('PATCH', '/api/staff/' + db.getOwner().id, admin, { role: 'super' })).status, 400);
  assert.equal((await login('superadmin', 'super password')).status, 200);
});

test('the super admin cannot lock themselves out', async () => {
  const id = db.getUserByName('superadmin').id;
  assert.equal((await call('PATCH', '/api/staff/' + id, boss, { active: false })).status, 400);
  assert.equal((await call('PATCH', '/api/staff/' + id, boss, { role: 'staff' })).status, 400);
  assert.equal((await call('PATCH', '/api/staff/' + id, boss, { name: 'মালিক' })).status, 200);
  assert.equal(db.getUser(id).role, 'super');
});

// ---- what is counted ----
test('an answer shows its tokens and its price', async () => {
  const id = await chat('দাম কত?');
  const r = await cost();
  assert.equal(r.messages.length, 1);
  const m = r.messages[0];
  assert.equal(m.conversation_id, id);
  assert.match(m.text, /^উত্তর/);
  assert.equal(m.name, 'Karim ' + c);
  assert.deepEqual([m.input, m.cached, m.output, m.thinking, m.calls], [5000, 4096, 200, 150, 1]);
  near(m.usd, ONE);
  assert.equal(r.replies, 1);
  near(r.usd, ONE);
});

test('a draft that was written again is part of the same answer', async () => {
  drafts = ['দাম ৯৯৯ টাকা', 'দাম ৩৫০ টাকা'];
  await chat('দাম কত?');
  const { messages: [m], replies } = await cost();
  assert.equal(m.text, 'দাম ৩৫০ টাকা');
  assert.equal(m.calls, 2);
  near(m.usd, 2 * ONE);
  assert.equal(replies, 1);
});

test('a model that answers with nothing is still paid for', async () => {
  drafts = [''];
  await chat('দাম কত?');
  const r = await cost();
  assert.equal(r.replies, 0);
  near(r.usd, ONE);
});

test('listening to a voice message belongs to the answer, and is priced by its length', async () => {
  await chat('', { attachments: [{ mime_type: 'audio/mpeg', name: 'audioclip-1.mp4', file_url: 'https://cdn.fbsbx.com/voice.mp4' }] });
  const { messages: [m], kinds } = await cost();
  near(m.usd, ONE + 0.0045 / 2);
  assert.deepEqual(kinds.map((k) => k.kind).sort(), ['reply', 'voice']);
});

test('two chats at the same time keep their own numbers', async () => {
  const a = chat('দাম কত?'); const b = chat('সাইজ কী আছে?');
  const ids = await Promise.all([a, b]);
  const r = await cost();
  assert.deepEqual(r.messages.map((m) => m.conversation_id).sort(), ids.sort());
  for (const m of r.messages) assert.equal(m.calls, 1);
});

test('the averages are per answer and per customer', async () => {
  const id = await chat('দাম কত?');
  await say(id, 'সাইজ কী আছে?');
  await chat('দাম কত?');
  const r = await cost();
  assert.deepEqual([r.replies, r.customers], [3, 2]);
  near(r.per_reply, ONE);
  near(r.per_customer, 1.5 * ONE);
  assert.equal(r.daily.length, 1);
  near(r.daily[0].usd, 3 * ONE);
  assert.equal(r.daily[0].replies, 3);
});

test('an answer that could not be sent counts as money, not as an answer', async () => {
  sendFails = true;
  await chat('দাম কত?');
  const r = await cost();
  assert.equal(r.replies, 0);
  near(r.usd, ONE);
});

test('trying the bot out is counted, but not in the averages', async () => {
  await chat('দাম কত?');
  assert.equal((await call('POST', '/api/ai/test', admin, { message: 'দাম কত?' })).status, 200);
  const r = await cost();
  near(r.usd, 2 * ONE);
  near(r.per_reply, ONE);
  assert.equal(r.kinds.find((k) => k.kind === 'test').calls, 1);
});

test('a model without a known price is said to be unknown, never free', async () => {
  db.saveAiSettings({ openai_model: 'gpt-99-new' });
  await chat('দাম কত?');
  db.saveAiSettings({ openai_model: 'gpt-6-luna' });
  const r = await cost();
  assert.equal(r.messages[0].usd, null);
  assert.deepEqual(r.unpriced, ['gpt-99-new']);
  assert.equal(r.messages[0].input, 5000);
});

test('an answer without token numbers goes out, and its price is unknown', async () => {
  used = undefined;
  const id = await chat('দাম কত?');
  assert.ok(db.getMessages(id, 10).some((m) => m.sender_type === 'bot'));
  const r = await cost();
  assert.equal(r.messages[0].usd, null);
  assert.deepEqual(r.unpriced, ['gpt-6-luna']);
});

test('a written cache costs its own price, and a dated model name is the same model', () => {
  near(priceOf('gpt-6-luna', { input: 5000, cached: 0, written: 4000, output: 0 }), (1000 * 0.10 + 4000 * 0.125) / 1e6);
  near(priceOf('gpt-4o-mini-2024-07-18', { input: 1000, cached: 0, written: 0, output: 0 }), 0.15 / 1000);
  assert.equal(priceOf('toString', { input: 1, cached: 0, written: 0, output: 0 }), null);
});

test('the list goes on with older answers', async () => {
  for (let i = 0; i < 60; i++) db.addUsage({ turn: 't' + i, conversation_id: 'c1', kind: 'reply', model: 'gpt-6-luna', input: i + 1, cached: 0, written: 0, output: 1, thinking: 0, seconds: 0, usd: 0.001 });
  db.default.exec("UPDATE ai_usage SET mid = 'mid' || id");
  const first = await cost();
  assert.equal(first.messages.length, 50);
  assert.equal(first.messages[0].input, 60);
  assert.equal(first.more, true);
  const rest = await cost('days=1&before=' + first.messages.at(-1).id);
  assert.deepEqual([rest.messages.length, rest.messages[0].input, rest.more], [10, 10, false]);
});

// ---- the dollar rate ----
test('a dollar is 135 taka until the super admin says otherwise', async () => {
  assert.equal((await cost()).rate, 135);
  for (const bad of ['', 'abc', 0, -5, 5000]) assert.equal((await call('POST', '/api/cost/rate', boss, { rate: bad })).status, 400, String(bad));
  assert.equal((await call('POST', '/api/cost/rate', boss, { rate: '১৩৮.৫' })).status, 200);
  assert.equal((await cost()).rate, 138.5);
  db.saveShopSettings({ shop_name: 'Aroshi Shop' });
  assert.equal((await cost()).rate, 138.5);
});
