// Orders and stock when two things happen at once, or in an unusual order.
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aroshi-safe-'));
Object.assign(process.env, { DB_PATH: path.join(dir, 'inbox.db'), PORT: '0', POLLER_ENABLED: 'false', TYPING_MS_PER_CHAR: '0', ADMIN_PASSWORD: 'x' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const realFetch = globalThis.fetch;
const sent = []; const prompts = []; let model = {}; let thinking = 0; let sending = 40; let n = 0;
globalThis.fetch = async (url, opt = {}) => {
  const u = String(url);
  if (u.startsWith('http://127.0.0.1')) return realFetch(url, opt);
  const body = opt.body instanceof FormData ? {} : JSON.parse(opt.body || '{}');
  if (u.includes('api.openai.com')) {
    prompts.push(body);
    const out = { reply: 'জি', call_as: 'unknown', show_products: [], media: 'none', media_product: '', ask: 'none', ask_product: '', action: 'none', order: { items: [], name: '', phone: '', address: '', zone: 'unknown', note: '' }, team_note: '', ...model };
    await sleep(thinking);
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) } }] }));
  }
  if (body.message) { await sleep(sending); sent.push(body.message.text || '[card]'); }
  return new Response(JSON.stringify({ message_id: 'm' + ++n }));
};
const { server } = await import('../src/server.js');
const db = await import('../src/db.js');
const { storeMessages } = await import('../src/poller.js');
const { scheduleAiReply, markHumanReplied } = await import('../src/ai.js');
const { submitOrderForm } = await import('../src/orderForm.js');
const { summaryHash, mergeOrder } = await import('../src/catalog.js');
const { readTaps, applyTaps } = await import('../src/flow.js');
const { sendText } = await import('../src/outbound.js');
let belt;

before(async () => {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  db.savePage({ id: 'p1', name: 'Shop', token: 't', active: true });
  db.saveAiSettings({ enabled: true, provider: 'openai', openai_api_key: 'k', reply_delay_new: 1, reply_delay_low: 5 });
  db.saveChannelAiConfig({ channel_id: 'p1', enabled: true });
  db.saveShopSettings({ delivery_dhaka: '60', delivery_outside: '120' });
  belt = db.saveProduct({ name: 'বেল্ট', price: 350 });
  db.saveShopSettings({ agent_mode: 'live' });
});
beforeEach(() => { sent.length = 0; prompts.length = 0; model = {}; thinking = 0; sending = 40; });
after(() => setTimeout(() => process.exit(), 50));

const DETAILS = { name: 'রিনা', phone: '01712345678', address: 'বাসা ৫, রোড ২, মিরপুর', zone: 'dhaka', note: '' };
const line = (p, extra = {}) => ({ product_id: p.id, code: '', name: p.name, price: p.price, qty_prices: '', qty: 1, qty_ok: true, size: '', color: '', ...extra });
let c = 0;
function chat(extra = {}) {
  const id = 's' + ++c;
  db.upsertConversation({ id, page_id: 'p1', customer_id: 'u' + id, customer_name: 'Rina', ...extra });
  db.upsertLead({ conversation_id: id, page_id: 'p1', customer_id: 'u' + id });
  return id;
}
const say = (id, text, payload) => storeMessages('p1', id, [{ id: 'c' + ++n, from: { id: 'u' + id }, message: text, payload, created_time: new Date().toISOString() }], { trackUnread: true });
const form = (order, extra = {}) => ({ ...DETAILS, items: order.items.map((i) => ({ product_id: i.product_id, qty: i.qty, size: i.size, color: i.color })), total: 410, ...extra });

test('a typed confirmation and the form at the same moment give one order', async () => {
  db.saveProduct({ ...belt, stock: { '|': 10 } });
  const id = chat();
  const order = db.saveOpenOrder(id, { items: [line(belt)], ...DETAILS });
  db.saveOpenOrder(id, order, { summary_hash: summaryHash(order, db.shopForPage('p1')) });
  say(id, 'কনফার্ম করেন');
  model = { reply: '', action: 'confirm_order' };
  thinking = 500; sending = 800;
  scheduleAiReply(id);
  await sleep(1200); // the model is thinking
  assert.equal(prompts.length, 1);
  assert.equal(submitOrderForm(order.form_code, form(order)).status, 200);
  const first = db.getLastConfirmedOrder(id).id;
  await sleep(3000);
  assert.equal(db.getLastConfirmedOrder(id).id, first);
  assert.equal(db.getOpenOrder(id), null);
  assert.equal(db.getProduct(belt.id).stock['|'], 9);
  assert.equal(sent.filter((t) => /অর্ডার নেওয়া হয়েছে/.test(t)).length, 1);
});

test('practice and test-chat orders leave the real stock alone', () => {
  db.saveProduct({ ...belt, stock: { '|': 8 } });
  const test1 = chat(); db.setConversationTest(test1, true);
  const practice = chat({ channel: 'practice' });
  for (const id of [test1, practice]) {
    db.saveOpenOrder(id, { items: [line(belt)], ...DETAILS });
    assert.ok(db.confirmOpenOrder(id, { delivery: 60, total: 410, lead_note: '' }));
  }
  assert.equal(db.getProduct(belt.id).stock['|'], 8);
});

test('editing a product changes only the counts that were typed', () => {
  const p = db.saveProduct({ name: 'শাল', price: 900, colors: 'লাল, সাদা', stock: { '|লাল': 5, '|সাদা': 5 } });
  db.saveProduct({ ...p, stock: { '|লাল': 3, '|সাদা': 5 } }); // two sold while the editor was open
  const { stock, ...rest } = p;
  assert.deepEqual(db.saveProduct({ ...rest, description: 'নতুন', stock_changes: { '|সাদা': '9' } }).stock, { '|লাল': 3, '|সাদা': 9 });
  assert.deepEqual(db.saveProduct({ ...rest, stock_changes: { '|লাল': '' } }).stock, { '|সাদা': 9 }, 'emptied means not counted');
});

test('a stock count that is not a number is refused, not forgotten', () => {
  const p = db.saveProduct({ name: 'ওড়না', price: 200, stock: { '|': 5 } });
  const { stock, ...rest } = p;
  assert.throws(() => db.saveProduct({ ...rest, stock_changes: { '|': '5টা' } }), /সংখ্যা/);
  assert.deepEqual(db.getProduct(p.id).stock, { '|': 5 });
  assert.deepEqual(db.saveProduct({ ...rest, stock_changes: { '|': '৭' } }).stock, { '|': 7 });
});

test('"২টা" is a quantity, never the second colour on a list', () => {
  const offer = (payloads) => ({ from_page: 1, mid: 'o', text: 'x', attachments: [{ type: 'options', options: ['লাল', 'কালো'], payloads }] });
  const taps = (payloads, text) => readTaps([offer(payloads), { from_page: 0, mid: 'c', text }], { numbered: true }).taps;
  const colours = ['AI_SET:color:1:লাল', 'AI_SET:color:1:কালো'];
  assert.deepEqual(taps(colours, '২টা'), []);
  assert.deepEqual(taps(colours, '২'), ['AI_SET:color:1:কালো']);
  assert.deepEqual(taps(['AI_SET:qty:1:1', 'AI_SET:qty:1:2'], '২ পিস'), ['AI_SET:qty:1:2']);
});

test('while staff have the chat a tap is answered and the written part is left for them', async () => {
  const id = chat();
  say(id, 'হ্যালো');
  markHumanReplied(id);
  say(id, 'ভাইয়া একটু দেখেন কাপড়টা কেমন');
  say(id, 'এটা নিতে চাই', 'AI_WANT:' + belt.id);
  scheduleAiReply(id);
  await sleep(1200);
  assert.match(sent[0], /কয়টা|কয় পিস/);
  assert.equal(prompts.length, 0);
  const note = db.getMessages(id, 5).find((m) => m.sender_type === 'system');
  assert.match(note.text, /কাপড়টা কেমন/);
  assert.ok(db.getConversationsList().find((x) => x.id === id).unread > 0);
});

test('a question asked just before the form was sent still gets its answer', async () => {
  const id = chat();
  const order = db.saveOpenOrder(id, { items: [line(belt)], ...DETAILS });
  say(id, 'কাপড়টা কি সুতি?');
  scheduleAiReply(id);
  model = { reply: 'জি, সুতি' };
  submitOrderForm(order.form_code, form(order));
  await sleep(6500);
  assert.match(sent[0], /অর্ডার নেওয়া হয়েছে/);
  assert.equal(sent.at(-1), 'জি, সুতি');
});

test('the same item on two lines cannot exceed the stock together', () => {
  const p = db.saveProduct({ name: 'টুপি', price: 100, stock: { '|': 3 } });
  const { order, details } = mergeOrder(null, { items: [{ product: 'P' + p.id, qty: 3 }, { product: 'P' + p.id, qty: 3 }] }, { products: [p] });
  assert.equal(order.items[0].qty, 3);
  assert.equal(details.length, 1);
});

test('when nothing at all is left, no empty list is promised', () => {
  const p = db.saveProduct({ name: 'মোজা', price: 50, in_stock: false });
  const { say: out } = applyTaps(['AI_WANT:' + p.id], { conv: {}, shop: {}, products: [p], draft: null, confirmed: null, lead: null });
  assert.equal(out.length, 1);
  assert.ok(!/এগুলো/.test(out[0].text));
});

test('a channel nobody set up is refused instead of going out through Facebook', async () => {
  await assert.rejects(sendText({ id: 'x', page_id: 'p1', customer_id: 'u', channel: 'telegram' }, 'hi'), /telegram/);
  assert.equal(sent.length, 0);
});
