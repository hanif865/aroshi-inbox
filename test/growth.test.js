// Unfinished orders are followed up once, the report counts what happened, and the
// database is copied every day.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aroshi-grow-'));
Object.assign(process.env, { DB_PATH: path.join(dir, 'inbox.db'), PORT: '0', POLLER_ENABLED: 'false', ADMIN_PASSWORD: 'x' });
const realFetch = globalThis.fetch;
const sent = []; let n = 0;
globalThis.fetch = async (url, opt = {}) => {
  if (String(url).startsWith('http://127.0.0.1')) return realFetch(url, opt);
  const body = JSON.parse(opt.body || '{}');
  if (body.message) sent.push(body.message);
  return new Response(JSON.stringify({ message_id: 'm' + ++n }));
};
const { server } = await import('../src/server.js');
const db = await import('../src/db.js');
const { runNudgeCycle } = await import('../src/nudger.js');
const { noteForTeam } = await import('../src/outbound.js');
const { backupToday } = await import('../src/backup.js');
let base; let cookie; let belt;

before(async () => {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
  const res = await realFetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"password":"x"}' });
  cookie = res.headers.get('set-cookie').split(';')[0];
  db.savePage({ id: 'p1', name: 'Shop', token: 't', active: true });
  belt = db.saveProduct({ name: 'বেল্ট', price: 350 });
  db.saveShopSettings({ delivery_dhaka: '60', delivery_outside: '120', public_url: 'https://shop.example' });
});
after(() => setTimeout(() => process.exit(), 50));

const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
function chat(id, minutes, extra = {}) {
  db.upsertConversation({ id, page_id: 'p1', customer_id: 'u' + id, customer_name: 'Rina Akter', last_message_at: ago(minutes), last_from_page: 1, ...extra });
  db.upsertLead({ conversation_id: id, page_id: 'p1', customer_id: 'u' + id, customer_name: 'Rina Akter' });
  db.insertMessageIfNew({ mid: id + 'c', conversation_id: id, page_id: 'p1', from_page: 0, sender_type: 'customer', text: 'দাম কত', created_time: ago(minutes + 1) });
  db.insertMessageIfNew({ mid: id + 'b', conversation_id: id, page_id: 'p1', from_page: 1, sender_type: 'bot', text: '৩৫০৳', created_time: ago(minutes) });
}
const draft = (id, extra = {}) => db.saveOpenOrder(id, { items: [{ product_id: belt.id, code: '', name: 'বেল্ট', price: 350, qty_prices: '', qty: 2, qty_ok: true, size: '', color: '' }], name: '', phone: '', address: '', zone: 'dhaka', note: '', ...extra });
const report = async (days) => (await realFetch(`${base}/api/report?days=${days}`, { headers: { cookie } })).json();

test('an unfinished order is followed up once, with the order and its form', async () => {
  chat('half', 60); draft('half');
  chat('talk', 60);
  const settings = { min_minutes: 30, max_hours: 6, batch_limit: 10, templates: 'হ্যালো {g}' };
  await runNudgeCycle(settings, { hour: 3 });
  assert.equal(sent.length, 0, 'nobody is woken at night');
  chat('done', 60); db.setConversationFolder('done', 'done');
  chat('test', 60); db.setConversationTest('test', true);
  await runNudgeCycle(settings, { hour: 15 });
  assert.equal(sent.length, 2);
  const texts = sent.map((m) => m.text || m.attachment.payload.text);
  const reminder = sent.find((m) => m.attachment);
  assert.match(reminder.attachment.payload.text, /^Rina, .*বেল্ট.*৭৬০৳/s);
  assert.match(reminder.attachment.payload.buttons[0].url, /^https:\/\/shop\.example\/o\//);
  assert.ok(texts.includes('হ্যালো Rina'));
  assert.equal(db.getMessages('half', 5).at(-1).sender_type, 'nudge');
  sent.length = 0;
  await runNudgeCycle(settings, { hour: 15 });
  assert.equal(sent.length, 0);
});

test('the report counts customers, replies, orders and where orders stop', async () => {
  chat('won', 100); draft('won', { name: 'R', phone: '01712345678', address: 'x' });
  db.confirmOpenOrder('won', { delivery: 60, total: 760, lead_note: '' });
  chat('mine', 100, { channel: 'practice' }); draft('mine');
  db.confirmOpenOrder('mine', { delivery: 0, total: 99999, lead_note: '' });
  chat('asked', 90);
  noteForTeam(db.getConversation('asked'), '❓ এজেন্ট উত্তর জানে না: কাপড় ধোয়ার নিয়ম');
  chat('ancient', 60 * 24 * 40);
  const r = await report(7);
  assert.deepEqual([r.customers, r.orders, r.sales, r.average], [5, 1, 760, 760], 'practice and old chats are left out');
  assert.equal(r.replies.bot, 5);
  assert.equal(r.daily.length, 7);
  assert.equal(r.daily.at(-1).orders + r.daily.at(-2).orders, 1);
  assert.deepEqual(r.products, [{ name: 'বেল্ট', pieces: 2, orders: 1 }]);
  assert.deepEqual(r.unfinished, [{ step: 'details', count: 1 }]);
  assert.deepEqual(r.questions.map((q) => [q.id, q.text]), [['asked', 'কাপড় ধোয়ার নিয়ম']]);
  assert.equal((await report('abc')).daily.length, 7);
  assert.equal((await realFetch(base + '/api/report')).status, 401);
});

test('the database is copied once a day and only the last seven copies stay', async () => {
  const folder = path.join(dir, 'backups');
  fs.mkdirSync(folder);
  for (let d = 1; d <= 9; d++) fs.writeFileSync(path.join(folder, `inbox-2026-01-0${d}.db`), 'x');
  fs.writeFileSync(path.join(folder, 'mine.txt'), 'x');
  const file = await backupToday();
  assert.equal(await backupToday(), null, 'not twice');
  const copy = new Database(file, { readonly: true });
  assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM products').get().n, 1);
  copy.close();
  const left = fs.readdirSync(folder);
  assert.equal(left.filter((f) => f.endsWith('.db')).length, 7);
  assert.ok(left.includes('mine.txt'), 'files it did not make stay');
});

const call = async (p, body, method = body ? 'POST' : 'GET') => {
  const r = await realFetch(base + p, { method, headers: { cookie, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};

test('an answer staff teach goes into what the bot knows and off the list', async () => {
  const [q] = (await report(7)).questions;
  const { aiForChannel } = await import('../src/ai.js');
  assert.equal((await call('/api/answers', { question: q.text, answer: ' ', mid: q.mid })).status, 400);
  const saved = (await call('/api/answers', { question: q.text, answer: 'হাতে ধোবেন, ঠান্ডা পানিতে', mid: q.mid })).body;
  assert.match(aiForChannel('p1').systemPrompt, /কাপড় ধোয়ার নিয়ম.*হাতে ধোবেন/s);
  const now = await report(7);
  assert.deepEqual(now.questions, []);
  assert.deepEqual(now.answers.map((a) => a.answer), ['হাতে ধোবেন, ঠান্ডা পানিতে']);
  assert.equal((await call('/api/answers/' + saved.id, null, 'DELETE')).status, 200);
  assert.ok(!/হাতে ধোবেন/.test(aiForChannel('p1').systemPrompt));
  assert.equal((await realFetch(base + '/api/answers', { method: 'POST' })).status, 401);
});

test('the customer can see where the order is, and nothing personal', async () => {
  const { form_code } = db.getLastConfirmedOrder('won');
  const stage = async () => (await realFetch(`${base}/api/o/${form_code}`)).json();
  assert.equal((await stage()).stage, 'placed');
  for (const [raw, want] of [['packing', 'confirmed'], ['shipped', 'shipped'], ['out_for_delivery', 'shipped'], ['delivered', 'delivered'], ['cancelled', 'cancelled']]) {
    db.setLeadCrmResult('won', { crm_status: raw });
    assert.equal((await stage()).stage, want, raw);
  }
  assert.ok(!/01712345678/.test(JSON.stringify(await stage())));
  const { receiptText } = await import('../src/catalog.js');
  assert.match(receiptText(db.getLastConfirmedOrder('won'), db.getShopSettings(), 'https://shop.example/o/x'), /shop\.example\/o\/x/);
});
