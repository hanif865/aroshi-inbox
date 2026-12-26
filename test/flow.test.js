// Ordering by tapping: real server, engine and database; Facebook and the model faked.
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aroshi-flow-'));
Object.assign(process.env, { DB_PATH: path.join(dir, 'inbox.db'), PORT: '0', POLLER_ENABLED: 'false', TYPING_MS_PER_CHAR: '0', ADMIN_PASSWORD: 'x' });
const PAGE = '77';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const realFetch = globalThis.fetch;
const sent = []; const calls = []; const wa = [];
let model = {}; let n = 0;
const json = (b, status = 200) => new Response(JSON.stringify(b), { status });
globalThis.fetch = async (url, opt = {}) => {
  const u = String(url);
  if (u.startsWith('http://127.0.0.1')) return realFetch(url, opt);
  if (u.includes('/conversations?')) {
    const psid = /user_id=(\w+)/.exec(u)[1];
    return json({ data: [{ id: 't_' + psid, updated_time: new Date().toISOString(), participants: { data: [{ id: PAGE }, { id: psid, name: 'Rina Akter' }] }, messages: { data: [] } }] });
  }
  if (opt.body instanceof FormData) { sent.push({ to: JSON.parse(opt.body.get('recipient')).id, file: true }); return json({ message_id: 'm' + ++n }); }
  const body = JSON.parse(opt.body || '{}');
  if (u.includes('api.openai.com')) {
    calls.push(body);
    return json({ choices: [{ message: { content: JSON.stringify({ reply: '', call_as: 'আপু', show_products: [], media: 'none', media_product: '', ask: 'none', ask_product: '', action: 'none', order: { items: [], name: '', phone: '', address: '', zone: 'unknown', note: '' }, team_note: '', ...model }) } }] });
  }
  if (!body.message) return json({});
  const tpl = body.message.attachment && body.message.attachment.payload;
  sent.push({ to: body.recipient.id, text: body.message.text, cards: tpl && (tpl.elements || [tpl]), options: body.message.quick_replies || [] });
  return json({ message_id: 'm' + ++n });
};

const { server } = await import('../src/server.js');
const db = await import('../src/db.js');
const { storeMessages } = await import('../src/poller.js');
const { asksForPictures } = await import('../src/agent.js');
const { registerAiWaSender, markHumanReplied, scheduleAiReply } = await import('../src/ai.js');
let base; let abaya; let belt; let old;

before(async () => {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
  db.savePage({ id: PAGE, name: 'Shop', token: 't', active: true });
  db.saveAiSettings({ enabled: true, provider: 'openai', openai_api_key: 'k', reply_delay_new: 1, reply_delay_low: 5 });
  for (const channel_id of [PAGE, 'wa1']) db.saveChannelAiConfig({ channel_id, enabled: true });
  abaya = db.saveProduct({ name: 'আবায়া', price: 1500, sizes: '52, 54', colors: 'কালো, নীল', files: ['a1.jpg', 'a2.jpg'], photo_colors: { 'a1.jpg': 'কালো', 'a2.jpg': 'নীল' } });
  belt = db.saveProduct({ name: 'বেল্ট', price: 350, qty_prices: '2=600', files: ['b1.jpg', 'b2.jpg'], description: 'নরম কাপড়ের বেল্ট।' });
  old = db.saveProduct({ name: 'হিজাব', price: 250, in_stock: false });
  db.saveShopSettings({ delivery_dhaka: '60', delivery_outside: '120', public_url: 'https://shop.example' });
  db.saveShopSettings({ agent_mode: 'live' });
});
beforeEach(() => { sent.length = 0; calls.length = 0; wa.length = 0; model = {}; });
after(() => setTimeout(() => process.exit(), 50));

const hook = (ev) => realFetch(base + '/api/webhook/messenger', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ object: 'page', entry: [{ id: PAGE, messaging: [ev] }] }),
});
async function tap(psid, payload, title = 'x', mid = 'tap' + ++n) {
  const from = sent.length;
  await hook({ sender: { id: psid }, recipient: { id: PAGE }, timestamp: Date.now(), postback: { mid, title, payload } });
  await sleep(750);
  return sent.slice(from);
}
async function pick(psid, option, mid = 'qr' + ++n) {
  const from = sent.length;
  await hook({ sender: { id: psid }, recipient: { id: PAGE }, timestamp: Date.now(), message: { mid, text: option.title, quick_reply: { payload: option.payload } } });
  await sleep(750);
  return sent.slice(from);
}
const option = (msg, title) => msg.options.find((o) => o.title.includes(title));
const buttons = (card) => card.buttons.map((b) => b.payload || b.url);

test('order button, colour, size, quantity, form: every step comes by itself, without the model', async () => {
  let out = await tap('1', 'AI_WANT:' + abaya.id);
  assert.equal(out.length, 1, 'one message per step');
  assert.deepEqual(out[0].cards.map((c) => c.title), ['কালো', 'নীল'], 'colours are shown as pictures');
  assert.equal(out[0].cards[1].image_url, 'https://shop.example/pub/products/a2.jpg');

  out = await tap('1', buttons(out[0].cards[1])[0]);
  assert.deepEqual(out[0].options.map((o) => o.title), ['52', '54']);
  out = await pick('1', option(out[0], '54'));
  assert.ok(option(out[0], '২টা · ৩০০০৳'));
  out = await pick('1', option(out[0], '২টা'));

  const [form] = out[0].cards[0].buttons;
  assert.equal(form.type, 'web_url');
  assert.match(form.url, /^https:\/\/shop\.example\/o\/[\w-]{16,}$/);
  assert.equal(calls.length, 0);
  const [item] = db.getOpenOrder('t_1').items;
  assert.deepEqual([item.name, item.color, item.size, item.qty], ['আবায়া', 'নীল', '54', 2]);
});

test('a product without sizes or colours goes straight to the quantity, with the bundle price', async () => {
  const [msg] = await tap('2', 'AI_WANT:' + belt.id);
  assert.deepEqual(msg.options.map((o) => o.title), ['১টা · ৩৫০৳', '২টা · ৬০০৳', '৩টা · ১০৫০৳']);
});

test('the same tap delivered twice, or two quick taps, get one answer', async () => {
  await tap('3', 'AI_WANT:' + abaya.id);
  sent.length = 0;
  const ev = (mid, payload) => hook({ sender: { id: '3' }, recipient: { id: PAGE }, timestamp: Date.now(), postback: { mid, payload, title: 'x' } });
  await ev('same', `AI_SET:color:${abaya.id}:কালো`); await ev('same', `AI_SET:color:${abaya.id}:কালো`);
  await ev('other', `AI_SET:size:${abaya.id}:52`);
  await sleep(900);
  assert.equal(sent.length, 1);
  assert.ok(option(sent[0], '১টা'));
  assert.equal(db.getOpenOrder('t_3').items.length, 1);
});

test('pressing order twice on one card does not double the order; another card adds to it', async () => {
  await tap('4', 'AI_WANT:' + belt.id);
  let out = await tap('4', 'AI_WANT:' + belt.id);
  out = await pick('4', option(out[0], '১টা'));
  await tap('4', 'AI_WANT:' + belt.id);
  assert.deepEqual(db.getOpenOrder('t_4').items.map((i) => i.qty), [1]);
  await tap('4', 'AI_WANT:' + abaya.id);
  assert.deepEqual(db.getOpenOrder('t_4').items.map((i) => i.name), ['বেল্ট', 'আবায়া']);
});

test('an old card for something sold out or removed says so and shows what there is', async () => {
  for (const id of [old.id, 9999]) {
    const out = await tap('5' + id, 'AI_WANT:' + id);
    assert.match(out[0].text, /নেই/);
    assert.deepEqual(out[1].cards.map((c) => c.title), ['আবায়া', 'বেল্ট']);
    assert.equal(db.getOpenOrder('t_5' + id), null);
  }
});

test('sold-out sizes and colours are not offered', async () => {
  const p = db.saveProduct({ name: 'গাউন', price: 900, sizes: 'M, L, XL', colors: 'লাল, সবুজ', stock: { 'M|লাল': 0, 'L|লাল': 4, 'XL|লাল': 1, 'M|সবুজ': 0, 'L|সবুজ': 0, 'XL|সবুজ': 0 } });
  let [msg] = await tap('6', 'AI_WANT:' + p.id);
  assert.deepEqual(msg.options.map((o) => o.title), ['L', 'XL'], 'the only colour left is taken for granted');
  [msg] = await pick('6', option(msg, 'XL'));
  assert.deepEqual(msg.options.map((o) => o.title), ['১টা · ৯০০৳'], 'no more than there are');
  db.deleteProduct(p.id);
});

test('details: photos as slides, the facts, and an order button', async () => {
  const out = await tap('7', 'AI_MORE:' + belt.id);
  assert.equal(out[0].cards.length, 2);
  assert.match(out[1].text, /নরম কাপড়ের বেল্ট/);
  assert.equal(option(out[1], 'অর্ডার').payload, 'AI_WANT:' + belt.id);
  assert.equal(calls.length, 0);
});

test('a question typed along with a tap goes to the model, which sees the tapped order', async () => {
  await tap('8', 'AI_WANT:' + abaya.id);
  sent.length = 0;
  model = { reply: '১–২ দিনে পাবেন। সাইজ কোনটা?', ask: 'size', ask_product: 'P' + abaya.id };
  hook({ sender: { id: '8' }, recipient: { id: PAGE }, timestamp: Date.now(), postback: { mid: 'q1', payload: `AI_SET:color:${abaya.id}:কালো`, title: 'x' } });
  db.insertMessageIfNew({ mid: 'q2', conversation_id: 't_8', page_id: PAGE, from_page: 0, text: 'কবে পাবো?', created_time: new Date(Date.now() + 5).toISOString() });
  await sleep(1500);
  assert.equal(calls.length, 1);
  assert.match(calls[0].messages[0].content, /রং কালো/);
  assert.equal(sent.length, 1);
  assert.equal(option(sent[0], '52').payload, `AI_SET:size:${abaya.id}:52`);
});

test('a tap is answered during a staff hand-over, but not when the bot is switched off for the chat', async () => {
  await tap('9', 'AI_WANT:' + belt.id);
  markHumanReplied('t_9');
  assert.equal((await tap('9', 'AI_WANT:' + abaya.id)).length, 1);
  db.setConversationAiPaused('t_9', true);
  assert.equal((await tap('9', 'AI_WANT:' + abaya.id)).length, 0);
});

test('where there are no buttons the choices are numbered, and a number or the word works', async () => {
  registerAiWaSender(async (_a, _j, text) => { wa.push(text); return { message_id: 'w' + ++n }; }, { media: async () => ({ message_id: 'w' + ++n }) });
  db.upsertConversation({ id: 'w', page_id: 'wa1', channel: 'whatsapp', customer_id: 'x@s.whatsapp.net', customer_name: 'Karim' });
  db.upsertLead({ conversation_id: 'w', page_id: 'wa1', channel: 'whatsapp' });
  const write = async (text, payload) => {
    db.insertMessageIfNew({ mid: 'wi' + ++n, conversation_id: 'w', page_id: 'wa1', from_page: 0, text, payload, created_time: new Date().toISOString() });
    scheduleAiReply('w'); await sleep(750); return wa.at(-1);
  };
  assert.match(await write('নিব', 'AI_WANT:' + abaya.id), /১\. কালো\n২\. নীল/);
  assert.match(await write('২'), /১\. 52\n২\. 54/);
  await write('54');
  assert.match(await write('২টা'), /https:\/\/shop\.example\/o\//);
  const [i] = db.getOpenOrder('w').items;
  assert.deepEqual([i.color, i.size, i.qty], ['নীল', '54', 2]);
});

test('asking for pictures always brings the catalogue, even when the model forgets', async () => {
  model = { reply: 'জি, দেখাচ্ছি' };
  await tap('10', 'AI_NONE');           // makes the chat known
  sent.length = 0;
  storeMessages(PAGE, 't_10', [{ id: 'pic', from: { id: '10' }, message: 'ছবি দেন', created_time: new Date().toISOString() }], { trackUnread: true, emitEvents: true });
  await sleep(1500);
  assert.deepEqual(sent.map((s) => (s.cards ? s.cards.map((c) => c.title) : s.text)), ['জি, দেখাচ্ছি', ['আবায়া', 'বেল্ট']]);
  assert.deepEqual(buttons(sent[1].cards[0]), ['AI_WANT:' + abaya.id, 'AI_MORE:' + abaya.id]);
});

test('what counts as asking for pictures', () => {
  const asks = (text) => asksForPictures([{ from_page: 0, text }]);
  for (const t of ['ছবি দেন', 'আরও ছবি আছে?', 'pic', 'Pic dekhan', 'send me photos', 'ক্যাটালগ', 'chobi den']) assert.ok(asks(t), t);
  for (const t of ['ছবি পাঠিয়েছি', 'দাম কত?', 'picnic e jabo', 'ঠিকানা মিরপুর']) assert.ok(!asks(t), t);
});

test('a long catalogue comes ten at a time', async () => {
  const extra = Array.from({ length: 10 }, (_, i) => db.saveProduct({ name: 'পণ্য ' + (i + 1), price: 100 }));
  await tap('11', 'AI_NONE');
  const out = await tap('11', 'AI_LIST');
  assert.equal(out[0].cards.length, 10);
  const more = option(out[1], 'আরও');
  assert.equal((await pick('11', more))[0].cards.length, 2);
  for (const p of extra) db.deleteProduct(p.id);
});

test('a tap whose text Facebook delivered first still counts as a tap', async () => {
  await tap('12', 'AI_NONE');
  storeMessages(PAGE, 't_12', [{ id: 'early', from: { id: '12' }, message: 'অর্ডার করুন', created_time: new Date().toISOString() }], { trackUnread: true, emitEvents: true });
  sent.length = 0;
  const out = await tap('12', 'AI_WANT:' + belt.id, 'x', 'early');
  assert.ok(option(out[0], '১টা'));
  assert.equal(calls.length, 0);
});

test('a confirmed order takes its pieces out of the stock count', async () => {
  const p = db.saveProduct({ name: 'বোরকা', price: 800, sizes: 'M, L', stock: { 'M|': 2 } });
  const ready = (psid, size, qty) => db.saveOpenOrder('t_' + psid, {
    items: [{ product_id: p.id, code: '', name: p.name, price: 800, qty_prices: '', qty, qty_ok: true, size, color: '' }],
    name: 'রিনা', phone: '01712345678', address: 'মিরপুর ১০', zone: 'dhaka', note: '',
  });
  for (const id of ['21', '22', '23']) await tap(id, 'AI_NONE');
  ready('21', 'M', 1); ready('22', 'M', 2); ready('23', 'L', 1);
  const confirm = 'AI_ORDER:confirm';
  assert.match((await tap('21', confirm))[0].text, /মিলিয়ে নিন/, 'the first press only shows the bill');
  await tap('22', confirm);
  await tap('21', confirm);
  assert.deepEqual(db.getProduct(p.id).stock, { 'M|': 1 });

  let out = await tap('22', confirm);
  assert.match(out[0].text, /বোরকা M.*১টা/s, 'two were wanted, one is left');
  assert.equal(db.getOpenOrder('t_22').items[0].qty, 1);
  await tap('22', confirm);
  assert.deepEqual(db.getProduct(p.id).stock, { 'M|': 0 });
  await tap('23', confirm); await tap('23', confirm);
  assert.deepEqual(db.getProduct(p.id).stock, { 'M|': 0 }, 'a size that is not counted stays uncounted');

  ready('23', 'M', 1);
  out = await tap('23', confirm);
  assert.match(out[0].text, /শেষ হয়ে গেছে/);
  assert.deepEqual(out[0].options.map((o) => o.title), ['L']);
  db.deleteProduct(p.id);
});

test('changing the price of a product keeps its photo colours and stock', () => {
  const p = db.saveProduct({ ...db.getProduct(abaya.id), stock: { '52|কালো': '৩' } });
  assert.deepEqual(p.stock, { '52|কালো': 3 });
  const same = db.saveProduct({ id: p.id, name: p.name, price: 1500, sizes: '52, 54', colors: 'কালো, নীল', files: p.files });
  assert.deepEqual([same.stock, same.photo_colors], [p.stock, p.photo_colors]);
  db.saveProduct({ ...same, stock: {} });
});
