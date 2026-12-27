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
const sent = []; let n = 0; let slow = 0; let says = ''; const asked = [];
globalThis.fetch = async (url, opt = {}) => {
  if (String(url).startsWith('http://127.0.0.1')) return realFetch(url, opt);
  const body = JSON.parse(opt.body || '{}');
  if (body.messages) { asked.push(JSON.stringify(body)); return new Response(JSON.stringify({ choices: [{ message: { content: says } }] })); }
  if (body.message) { sent.push(body.message); if (slow) await new Promise((r) => setTimeout(r, slow)); }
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
  const res = await realFetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"username":"admin","password":"x"}' });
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

test('who stopped late in the evening is reminded in the morning, within the 24 hours', async () => {
  const settings = { min_minutes: 30, max_hours: 6, batch_limit: 10, templates: 'হ্যালো {g}' };
  chat('late', 8.5 * 60); chat('old', 25 * 60);
  const nudged = (id) => db.getMessages(id, 9).some((m) => m.sender_type === 'nudge');
  await runNudgeCycle(settings, { hour: 15 });
  assert.ok(!nudged('late'), 'in the afternoon 8.5 hours is too long ago');
  await runNudgeCycle(settings, { hour: 8 });
  assert.ok(nudged('late'));
  assert.ok(!nudged('old'));
  await runNudgeCycle({ ...settings, max_hours: 168 }, { hour: 15 });
  assert.ok(!nudged('old'), 'Facebook refuses it after 24 hours');
  sent.length = 0;
});

test('a reminder for an order from before the form still gets a working link', async () => {
  chat('formless', 60); draft('formless');
  db.default.prepare(`UPDATE chat_orders SET form_code = NULL WHERE conversation_id = 'formless'`).run();
  await runNudgeCycle({ min_minutes: 30, max_hours: 6, templates: 'x' }, { hour: 15 });
  assert.match(sent.at(-1).attachment.payload.buttons[0].url, new RegExp('/o/' + db.getOpenOrder('formless').form_code + '$'));
  assert.ok(db.getOpenOrder('formless').form_code);
  db.closeOpenOrder('formless'); sent.length = 0;
});

test('stopping waits for an order being sent and for a staff message', async () => {
  const { pauseForShutdown, placeFormOrder } = await import('../src/ai.js');
  const busy = pauseForShutdown();
  chat('stop', 60);
  slow = 150;
  assert.equal(busy(), false);
  const order = draft('stop', { name: 'R', phone: '01712345678', address: 'x' });
  const placing = placeFormOrder(db.getConversation('stop'), order, db.shopForPage('p1'), db.productsForPage('p1'));
  assert.equal(busy(), true);
  await placing;
  assert.equal(busy(), false);
  const writing = call('/api/conversations/stop/send', { text: 'আসছি' });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(busy(), true);
  await writing;
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(busy(), false);
  slow = 0; sent.length = 0;
  db.default.prepare(`DELETE FROM chat_orders WHERE conversation_id = 'stop'`).run();
  db.default.prepare(`DELETE FROM messages WHERE conversation_id IN ('stop', 'late', 'old', 'formless')`).run();
});

test('the report counts customers, replies, orders and where orders stop', async () => {
  chat('won', 100); draft('won', { name: 'R', phone: '01712345678', address: 'x' });
  db.confirmOpenOrder('won', { delivery: 60, total: 760, lead_note: '' });
  chat('mine', 100, { channel: 'practice' }); draft('mine');
  db.confirmOpenOrder('mine', { delivery: 0, total: 99999, lead_note: '' });
  chat('asked', 90);
  noteForTeam(db.getConversation('asked'), '❓ এজেন্ট উত্তর জানে না: কাপড় ধোয়ার নিয়ম');
  chat('ancient', 60 * 24 * 40);
  // Cancelled afterwards, and confirmed just before the first day of the chart.
  const setTime = (id, iso) => db.default.prepare('UPDATE chat_orders SET confirmed_at = ? WHERE conversation_id = ?').run(iso, id);
  for (const id of ['cancelled', 'before']) { chat(id, 60 * 24 * 40); draft(id); db.confirmOpenOrder(id, { delivery: 60, total: 410, lead_note: '' }); }
  db.updateLead(db.getLeadByConversation('cancelled').id, { status: 'cancelled' });
  const first = new Date(Date.now() - 6 * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });
  setTime('before', new Date(Date.parse(first + 'T00:00:00+06:00') - 60_000).toISOString());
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
  for (const day of ['2026-01-01', new Date().toISOString().slice(0, 10)]) fs.writeFileSync(path.join(folder, `inbox-${day}.db.part`), 'a copy that was cut short');
  const file = await backupToday();
  assert.equal(await backupToday(), null, 'not twice');
  const copy = new Database(file, { readonly: true });
  assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM products').get().n, 1);
  copy.close();
  const left = fs.readdirSync(folder);
  assert.equal(left.filter((f) => f.endsWith('.db')).length, 7);
  assert.ok(!left.some((f) => f.includes('.part')), 'half copies are cleared away');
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
  assert.ok(!/হাতে ধোবেন/.test(aiForChannel('p2').systemPrompt), 'another page sells other things');
  const priced = await call('/api/answers', { question: 'দাম', answer: 'এটার দাম ২৫০ টাকা' });
  assert.equal(priced.status, 400, 'prices have one place, the products');
  assert.equal((await call('/api/answers', { id: saved.id, answer: 'হাতে ধোবেন, রোদে দেবেন না' })).status, 200);
  assert.match(aiForChannel('p1').systemPrompt, /রোদে দেবেন না/);
  assert.equal((await call('/api/answers', { id: saved.id, answer: 'হাতে ধোবেন, ঠান্ডা পানিতে' })).status, 200);
  const long = [];
  for (let i = 0; i < 30; i++) long.push((await call('/api/answers', { question: 'প্রশ্ন ' + i, answer: 'ক'.repeat(600) })));
  assert.equal(long.at(-1).status, 400, 'they go along with every reply, so there is a limit');
  for (const a of long.filter((x) => x.status === 200)) await call('/api/answers/' + a.body.id, null, 'DELETE');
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
  for (const [raw, want] of [['packing', 'confirmed'], ['shipped', 'shipped'], ['out_for_delivery', 'shipped'], ['delivered', 'delivered'], ['order.delivered', 'delivered'],
    ['delivery_failed', 'shipped'], ['undelivered', 'shipped'], ['partial_delivered', 'shipped'], ['pending_delivery', 'shipped'], ['cancelled', 'cancelled']]) {
    db.setLeadCrmResult('won', { crm_status: raw });
    assert.equal((await stage()).stage, want, raw);
  }
  db.setLeadCrmResult('won', { crm_status: 'created' });
  db.updateLead(db.getLeadByConversation('won').id, { status: 'cancelled' });
  assert.equal((await stage()).stage, 'cancelled', 'cancelled by staff, not in the CRM');
  assert.ok(!/01712345678/.test(JSON.stringify(await stage())));
  const { receiptText } = await import('../src/catalog.js');
  assert.match(receiptText(db.getLastConfirmedOrder('won'), db.getShopSettings(), 'https://shop.example/o/x'), /shop\.example\/o\/x/);
});

test('a price a customer asked for never becomes a price the bot may say', async () => {
  const { aiForChannel, draftReply } = await import('../src/ai.js');
  db.saveAiSettings({ enabled: true, provider: 'openai', openai_api_key: 'k', system_prompt: 'বেল্ট ৩৫০ টাকা' });
  assert.equal((await call('/api/answers', { question: 'কাস্টমার ৩০০ টাকায় চাইছেন, দেওয়া যাবে?', answer: 'না, আমাদের দাম একটাই' })).status, 200);
  chat('haggle', 5);
  db.insertMessageIfNew({ mid: 'hq', conversation_id: 'haggle', page_id: 'p1', from_page: 0, sender_type: 'customer', text: 'একটু কমানো যাবে?', created_time: ago(1) });
  for (const mode of ['classic', 'agent']) {
    says = mode === 'classic' ? 'ঠিক আছে, ৩০০ টাকায় দিচ্ছি' : JSON.stringify({ reply: 'ঠিক আছে, ৩০০ টাকায় দিচ্ছি', action: 'none', products: [], order: { items: [], name: '', phone: '', address: '', zone: 'unknown', note: '' }, team_note: '', call_as: 'unknown', ask: 'none' });
    const text = await draftReply(db.getConversation('haggle'), aiForChannel('p1'), mode === 'agent' ? db.productsForPage('p1') : []).catch((e) => e.message);
    assert.ok(!/৩০০/.test(text), mode + ': ' + text);
  }
  assert.ok(asked.some((p) => p.includes('আমাদের দাম একটাই')), 'the model is told the answer');
});

test('a delivery that failed is not thanked for', async () => {
  const { decideFollowup } = await import('../src/crm.js');
  const said = (status) => decideFollowup({ event: 'order.courier_updated', data: { status }, order: { id: '1', contactRef: 'u', channel: 'messenger' } }).send;
  assert.equal(said('delivered'), true);
  assert.equal(said('order.delivered'), true);
  for (const s of ['delivery_failed', 'undelivered', 'partial_delivered', 'pending_delivery']) assert.equal(said(s), false, s);
});
