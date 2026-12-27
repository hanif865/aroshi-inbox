// What staff do in the inbox: finish, postpone and search chats, send products, ask for help.
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aroshi-inbox-'));
Object.assign(process.env, { DB_PATH: path.join(dir, 'inbox.db'), PORT: '0', POLLER_ENABLED: 'false', TYPING_MS_PER_CHAR: '0', ADMIN_PASSWORD: 'x' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const realFetch = globalThis.fetch;
const sent = []; const prompts = []; let model = ''; let n = 0;
globalThis.fetch = async (url, opt = {}) => {
  if (String(url).startsWith('http://127.0.0.1')) return realFetch(url, opt);
  const body = JSON.parse(opt.body || '{}');
  if (String(url).includes('api.openai.com')) { prompts.push(body); return new Response(JSON.stringify({ choices: [{ message: { content: model } }] })); }
  if (body.message) sent.push(body.message);
  return new Response(JSON.stringify({ message_id: 'm' + ++n }));
};
const { server } = await import('../src/server.js');
const db = await import('../src/db.js');
const { storeMessages } = await import('../src/poller.js');
let base; let cookie; let belt;
const api = async (p, body, method = body ? 'POST' : 'GET') => {
  const r = await realFetch(base + p, { method, headers: { cookie, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const incoming = (id, text, extra = {}) => storeMessages('p1', id, [{ id: 'c' + ++n, from: { id: 'u' + id }, message: text, created_time: new Date().toISOString(), ...extra }], { trackUnread: true, emitEvents: true });
const chat = (id, name = 'Rina') => {
  db.upsertConversation({ id, page_id: 'p1', customer_id: 'u' + id, customer_name: name, last_message_at: new Date().toISOString() });
  db.upsertLead({ conversation_id: id, page_id: 'p1', customer_id: 'u' + id });
};
const listed = async (id) => (await api('/api/conversations')).body.find((c) => c.id === id);

before(async () => {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
  const res = await realFetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"username":"admin","password":"x"}' });
  cookie = res.headers.get('set-cookie').split(';')[0];
  db.savePage({ id: 'p1', name: 'Shop', token: 't', active: true });
  belt = db.saveProduct({ name: 'বেল্ট', price: 350 });
  db.saveShopSettings({ delivery_dhaka: '60', delivery_outside: '120', public_url: 'https://shop.example' });
});
beforeEach(() => { sent.length = 0; prompts.length = 0; });
after(() => setTimeout(() => process.exit(), 50));

test('a finished chat comes back by itself when the customer writes again', async () => {
  chat('a'); incoming('a', 'ধন্যবাদ');
  assert.equal((await listed('a')).folder, 'open');
  await sleep(5);
  await api('/api/conversations/a/folder', { folder: 'done' });
  assert.equal((await listed('a')).folder, 'done');
  await sleep(5);
  incoming('a', 'আরেকটা কথা');
  assert.equal((await listed('a')).folder, 'open');
});

test('a postponed chat comes back at its time, marked as a reminder', async () => {
  chat('b'); incoming('b', 'পরে জানাবো');
  await sleep(5);
  const later = (ms) => api('/api/conversations/b/folder', { folder: 'later', remind_at: new Date(Date.now() + ms).toISOString() });
  await later(3600_000);
  assert.equal((await listed('b')).folder, 'later');
  await later(30);
  await sleep(50);
  assert.equal((await listed('b')).folder, 'due');
  await api('/api/conversations/b/folder', { folder: 'open' });
  assert.equal((await listed('b')).folder, 'open');
  assert.equal((await api('/api/conversations/b/folder', { folder: 'later', remind_at: 'soon' })).status, 400);
  assert.equal((await api('/api/conversations/b/folder', { folder: 'later', remind_at: new Date(Date.now() - 1e6).toISOString() })).status, 400);
  assert.equal((await api('/api/conversations/none/folder', { folder: 'done' })).status, 404);
});

test('search looks inside every message and finds an order by its number', async () => {
  chat('c', 'Salma'); incoming('c', 'আমার বাসা কাঁঠালবাগান ১০০% ঢালের পাশে'); incoming('c', 'আচ্ছা');
  const found = (await api('/api/search?q=' + encodeURIComponent('কাঁঠালবাগান'))).body;
  assert.equal(found.length, 1);
  assert.equal(found[0].id, 'c');
  assert.match(found[0].snippet, /কাঁঠালবাগান/);
  assert.equal((await api('/api/search?q=' + encodeURIComponent('100%'))).body.length, 0, '% is not a wildcard');
  db.saveOpenOrder('c', { items: [{ product_id: belt.id, code: '', name: 'বেল্ট', price: 350, qty_prices: '', qty: 1, size: '', color: '' }], name: 'S', phone: '01712345678', address: 'x', zone: 'dhaka', note: '' });
  const order = db.confirmOpenOrder('c', { delivery: 60, total: 410, lead_note: '' });
  assert.equal((await api('/api/search?q=' + encodeURIComponent('#' + (1000 + order.id)))).body[0].id, 'c');
  assert.deepEqual((await api('/api/search?q=a')).body, [], 'one letter is not a search');
});

test('staff send products by hand, and the order button works even with the bot off', async () => {
  chat('d'); incoming('d', 'বেল্ট দেখান');
  assert.equal((await api('/api/conversations/d/send-products', { product_ids: [belt.id] })).status, 200);
  assert.equal(sent[0].attachment.payload.elements[0].title, 'বেল্ট');
  assert.equal(db.getMessages('d', 5).at(-1).sender_type, 'admin');
  assert.ok(db.getConversation('d').ai_paused_until, 'the bot leaves the talking to the staff member');
  sent.length = 0;
  incoming('d', 'এটা নিতে চাই', { payload: 'AI_WANT:' + belt.id });
  await sleep(900);
  assert.equal(sent[0].quick_replies.length, 3);
  assert.equal(prompts.length, 0);
  assert.equal((await api('/api/conversations/d/send-products', { product_ids: [999] })).status, 400);
});

test('the assistant drafts and summarises but never sends', async () => {
  chat('e'); incoming('e', 'বেল্টের দাম কত?');
  assert.equal((await api('/api/conversations/e/assist', { kind: 'summary' })).status, 400, 'no key saved yet');
  db.saveAiSettings({ provider: 'openai', openai_api_key: 'k' });
  model = 'বেল্টের দাম জানতে চেয়েছে।';
  assert.equal((await api('/api/conversations/e/assist', { kind: 'summary' })).body.text, model);
  assert.match(JSON.stringify(prompts.at(-1)), /বেল্টের দাম কত/);
  model = JSON.stringify({ reply: '১ পিস ৩৫০৳', call_as: 'unknown', show_products: [], media: 'none', media_product: '', ask: 'none', ask_product: '', action: 'none', order: { items: [], name: '', phone: '', address: '', zone: 'unknown', note: '' }, team_note: '' });
  assert.equal((await api('/api/conversations/e/assist', { kind: 'draft' })).body.text, '১ পিস ৩৫০৳');
  const order = { items: [{ product: 'P' + belt.id, qty: 1, size: '', color: '' }], name: 'রিনা', phone: '01712345678', address: 'মিরপুর ১০ রোড ২', zone: 'dhaka', note: '' };
  incoming('e', 'একটা বেল্ট দিন। রিনা, 01712345678, মিরপুর ১০ রোড ২, ঢাকা');
  model = JSON.stringify({ ...JSON.parse(model), reply: '', action: 'update_order', order });
  assert.match((await api('/api/conversations/e/assist', { kind: 'draft' })).body.text, /৪১০৳/, 'a complete order drafts its summary');
  assert.equal(sent.length, 0);
  assert.equal((await api('/api/conversations/e/assist', { kind: 'other' })).status, 400);
});
