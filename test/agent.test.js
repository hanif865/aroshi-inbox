// The smart agent end to end: real engine and database, with Facebook, the CRM and the model faked.
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aroshi-agent-'));
process.env.DB_PATH = path.join(dir, 'inbox.db');
process.env.TYPING_MS_PER_CHAR = '0';
const PAGE = 'page1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const sent = [];    // { to, text, options, cards, file }
const actions = [];
const crm = [];
const calls = [];   // system prompt + messages of every model call
let answers = [];   // queued model answers; the last one repeats
let failCards = false;
let n = 0;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
globalThis.fetch = async (url, opt = {}) => {
  if (opt.body instanceof FormData) {
    sent.push({ to: JSON.parse(opt.body.get('recipient')).id, file: opt.body.get('filedata').type });
    return json({ message_id: 'm' + ++n });
  }
  const body = opt.body ? JSON.parse(opt.body) : {};
  if (String(url).includes('api.openai.com')) {
    calls.push(body);
    const a = answers.length > 1 ? answers.shift() : answers[0];
    const content = typeof a === 'string' ? a : JSON.stringify({ ...BLANK, ...a, order: { ...BLANK.order, ...a.order } });
    return json({ choices: [{ message: { content } }] });
  }
  if (String(url).includes('safecommerce')) { crm.push(body); return json({ ok: true, orderId: 'sc' + ++n }); }
  if (body.sender_action) { actions.push(body.sender_action); return json({}); }
  const tpl = (body.message.attachment || {}).payload || {};
  const cards = tpl.elements;
  if (cards && failCards) return json({ error: { message: 'bad image' } }, 400);
  sent.push({ to: body.recipient.id, text: body.message.text || tpl.text, form: tpl.text && tpl.buttons[0].url, options: (body.message.quick_replies || []).map((q) => q.title), cards });
  return json({ message_id: 'm' + ++n });
};
const BLANK = {
  reply: '', call_as: 'আপু', show_products: [], media: 'none', media_product: '', ask: 'none', ask_product: '',
  action: 'none', order: { items: [], name: '', phone: '', address: '', zone: 'unknown', note: '' }, team_note: '',
};

const db = await import('../src/db.js');
const { recoverUnanswered } = await import('../src/ai.js');
const { storeMessages } = await import('../src/poller.js');
const { PRODUCT_DIR } = await import('../src/outbound.js');
const catalog = await import('../src/catalog.js');

let belt; let gown; let gone;
function thread(id, extra = {}) {
  const c = { id, page_id: PAGE, customer_id: 'u_' + id, customer_name: 'Rina Akter', last_message_text: '', ...extra };
  db.upsertConversation(c);
  db.upsertLead({ conversation_id: id, page_id: c.page_id, channel: c.channel, customer_id: c.customer_id, customer_name: c.customer_name });
}
async function says(conv, text, ...replies) {
  if (replies.length) answers = replies;
  const from = sent.length;
  storeMessages(PAGE, conv, [{ id: 'c' + ++n, from: { id: 'u_' + conv }, message: text, created_time: new Date().toISOString() }], { trackUnread: true, emitEvents: true });
  await sleep(1350);
  return sent.slice(from);
}
const notes = (conv) => db.getMessages(conv).filter((m) => m.sender_type === 'system').map((m) => m.text);
const full = (extra = {}) => ({
  action: 'update_order',
  order: { items: [{ product: 'P' + belt.id, qty: 2, size: 'L', color: '' }], phone: '01712345678', address: 'মিরপুর ১০, ঢাকা', zone: 'dhaka', ...extra },
});
const DETAILS = '২টা L সাইজ দেন। 01712345678, মিরপুর ১০, ঢাকা';

before(() => {
  fs.writeFileSync(path.join(PRODUCT_DIR, 'abc1.jpg'), 'x');
  db.savePage({ id: PAGE, name: 'Test', token: 't', active: true });
  db.saveAiSettings({ enabled: true, provider: 'openai', openai_api_key: 'k', system_prompt: 'ক্যাশ অন ডেলিভারি।', reply_delay_new: 1, reply_delay_low: 5 });
  db.saveChannelAiConfig({ channel_id: PAGE, enabled: true });
  belt = db.saveProduct({ name: 'স্লিমিং বেল্ট', code: 'beltv1', price: '৩৫০', qty_prices: '2=600', sizes: 'M, L', files: ['abc1.jpg'] });
  gown = db.saveProduct({ name: 'গাউন', code: 'gown7', price: 1200 });
  gone = db.saveProduct({ name: 'হিজাব', code: 'hij', price: 250, in_stock: false });
  db.saveShopSettings({ delivery_dhaka: '60', delivery_outside: '120', public_url: 'https://shop.example' });
  db.saveShopSettings({ agent_mode: 'live' });
  db.saveCrmSettings({ enabled: true, auto_create: true, api_url: 'https://safecommerce.test/o', api_key: 'k' });
});
beforeEach(() => { calls.length = 0; crm.length = 0; actions.length = 0; });
after(() => setTimeout(() => process.exit(), 50));

test('shows cards with catalogue prices, after seen and typing', async () => {
  thread('a');
  const out = await says('a', 'বেল্ট দেখান', { reply: 'এটা দেখুন আপু', show_products: ['P' + belt.id, 'P' + gone.id] });
  assert.equal(out[0].text, 'এটা দেখুন আপু');
  assert.equal(out[1].cards.length, 1, 'out-of-stock product is not offered');
  assert.match(out[1].cards[0].subtitle, /৩৫০৳, ২ পিস ৬০০৳/);
  assert.equal(out[1].cards[0].image_url, 'https://shop.example/pub/products/abc1.jpg');
  assert.equal(out[1].cards[0].buttons[0].payload, 'AI_WANT:' + belt.id);
  assert.deepEqual(actions, ['mark_seen', 'typing_on']);
  assert.match(calls[0].messages[0].content, /P1 \| স্লিমিং বেল্ট/);
});

test('a name that does not show who it is gets no honorific, whatever the model wrote', async () => {
  thread('a0', { customer_name: 'Sky Blue' });
  const out = await says('a0', 'আছে?', { reply: 'জি আপু, আছে', call_as: 'unknown' });
  assert.equal(out[0].text, 'জি, আছে');
});

test('falls back to text when Facebook refuses the cards', async () => {
  thread('a2'); failCards = true;
  const out = await says('a2', 'গাউন আছে?', { reply: 'আছে আপু', show_products: ['P' + gown.id] });
  failCards = false;
  assert.match(out[1].text, /গাউন — ১ পিস ১২০০৳/);
});

test('full order: size buttons, summary, button confirm, receipt, CRM, staff note', async () => {
  thread('b');
  let out = await says('b', 'বেল্ট নিব ২টা', { reply: 'কোন সাইজ দেব আপু?', ask: 'size', action: 'update_order', order: { items: [{ product: 'P' + belt.id, qty: 2, size: '', color: '' }] } });
  assert.deepEqual(out[0].options, ['M', 'L']);
  assert.equal(db.getOpenOrder('b').items[0].qty, 2);

  out = await says('b', 'L। 01712345678, মিরপুর ১০, ঢাকা', full());
  assert.match(out[0].text, /× ২ = ৬০০৳/);
  assert.match(out[0].text, /ডেলিভারি: ৬০৳/);
  assert.match(out[0].text, /মোট: ৬৬০৳/);
  assert.deepEqual(out[0].options, [catalog.CONFIRM_TITLE, catalog.CHANGE_TITLE]);
  assert.equal(crm.length, 1, 'the number is in the CRM at once');
  assert.equal(crm[0].address, '', 'the order itself waits for the customer to confirm');
  const started = db.getLeadByConversation('b').order_id;

  calls.length = 0;
  out = await says('b', catalog.CONFIRM_TITLE);
  assert.equal(calls.length, 0, 'the button needs no model');
  assert.equal(out[0].file, 'image/jpeg');
  assert.match(out[1].text, /অর্ডার নেওয়া হয়েছে — #1001/);
  assert.equal(crm.length, 2);
  assert.equal(crm[1].orderId, started, 'and completes that same entry');
  assert.deepEqual(crm[1].items, [{ code: 'beltv1', name: 'স্লিমিং বেল্ট', unitPrice: 300, qty: 2 }]);
  assert.equal(crm[1].size, 'L');
  const lead = db.getLeadByConversation('b');
  assert.equal(lead.address, 'মিরপুর ১০, ঢাকা');
  assert.match(lead.order_id, /^sc/);
  assert.match(notes('b').join(), /🛒 নতুন অর্ডার #1001/);
  assert.ok(db.getConversationsList().find((c) => c.id === 'b').unread > 0, 'staff see it as unread');
});

test('two sizes of one product still get the two-piece price', () => {
  const items = ['M', 'L'].map((size) => ({ product_id: belt.id, name: belt.name, price: 350, qty_prices: '2=600', qty: 1, size, color: '' }));
  assert.equal(catalog.orderTotals({ items, zone: 'dhaka' }, db.getShopSettings()).subtotal, 600);
});

test('an old summary cannot confirm a changed order', async () => {
  thread('c');
  await says('c', DETAILS, full());
  crm.length = 0; // the number itself
  // The model says "confirm" while also changing the quantity: ask again instead.
  let out = await says('c', 'ঠিক আছে তবে ১টা', { action: 'confirm_order', order: { items: [{ product: 'P' + belt.id, qty: 1, size: 'L', color: '' }] } });
  assert.equal(crm.length, 0);
  assert.match(out[0].text, /মোট: ৪১০৳/);
  // Price changes in the catalogue before the tap: the button must not take the old price.
  belt = db.saveProduct({ ...belt, price: 400 });
  out = await says('c', catalog.CONFIRM_TITLE, { action: 'confirm_order' });
  assert.equal(crm.length, 0);
  assert.match(out[0].text, /মোট: ৪৬০৳/);
  belt = db.saveProduct({ ...belt, price: 350 });
});

test('confirming in words works, and cancelling clears the draft', async () => {
  thread('d'); thread('d2');
  await says('d', DETAILS, full());
  const out = await says('d', 'জি কনফার্ম করেন', { reply: 'ধন্যবাদ', action: 'confirm_order' });
  assert.match(out.at(-1).text, /অর্ডার নেওয়া হয়েছে/);
  await says('d2', DETAILS, full());
  await says('d2', 'থাক, বাতিল করেন', { reply: 'ঠিক আছে আপু, বাতিল করে দিলাম।', action: 'cancel_order' });
  assert.equal(db.getOpenOrder('d2'), null);
  assert.equal(db.getConversation('d2').ai_paused_until, null, 'cancelling a draft is not a complaint');
});

test('invented prices, discounts, orders and details never reach the customer', async () => {
  thread('e');
  let out = await says('e', 'দাম কত?', { reply: 'মাত্র ২৯৯ টাকা আপু' }, { reply: '১ পিস ৩৫০ টাকা আপু' });
  assert.equal(out[0].text, '১ পিস ৩৫০ টাকা আপু');
  assert.match(calls[1].messages.at(-1).content, /ক্যাটালগে নেই/);

  out = await says('e', 'ছাড় আছে?', { reply: 'আজ ২০% ছাড় আছে' }, { reply: 'ডেলিভারি ফ্রি আপু' }, { reply: 'এই দামটাই সেরা আপু' });
  assert.equal(out[0].text, 'এই দামটাই সেরা', 'and আপু is not said a second time');

  out = await says('e', 'নিব', { reply: 'আপনার অর্ডার কনফার্ম হয়েছে', action: 'confirm_order' });
  assert.match(out[0].text, /নিশ্চিত হয়ে জানাচ্ছি/);
  assert.equal(db.getConversation('e').ai_status, 'agent_unsure');
  assert.equal(db.getOpenOrder('e'), null);

  thread('e2');
  out = await says('e2', 'বেল্ট নিব L', full({ address: 'গুলশান', phone: '01999999999' }), { ...full({ address: '', phone: '' }), reply: 'ফোন আর ঠিকানাটা দিন আপু' });
  assert.equal(out[0].text, 'ফোন আর ঠিকানাটা দিন আপু');
  assert.equal(db.getOpenOrder('e2').phone, '');
  assert.equal(db.getOpenOrder('e2').address, '');

  thread('e3');
  out = await says('e3', 'হিজাব নিব', { reply: 'দিচ্ছি', action: 'update_order', order: { items: [{ product: 'P' + gone.id, qty: 1, size: '', color: '' }] } }, { reply: 'হিজাব এখন স্টকে নেই আপু' });
  assert.equal(out[0].text, 'হিজাব এখন স্টকে নেই আপু');
});

test('a short "জি" mid-order is answered, and change words are not a complaint', async () => {
  thread('f');
  await says('f', '01712345678 বেল্ট নিব', { reply: 'সাইজ কোনটা?', ask: 'size', action: 'update_order', order: { items: [{ product: 'P' + belt.id, qty: 1, size: '', color: '' }], phone: '01712345678' } });
  let out = await says('f', 'জি', { reply: 'M নাকি L দেব আপু?', ask: 'size' });
  assert.equal(out.length, 1);
  out = await says('f', 'সাইজ চেঞ্জ করে L দেন', { reply: 'L দিলাম, ঠিকানাটা দিন', action: 'update_order', order: { items: [{ product: 'P' + belt.id, qty: 1, size: 'L', color: '' }] } });
  assert.equal(db.getOpenOrder('f').items[0].size, 'L');
  assert.equal(db.getConversation('f').ai_paused_until, null);
});

test('hand-overs leave a note; a complaint also pauses the bot', async () => {
  thread('g');
  await says('g', 'ওয়ারেন্টি আছে?', { reply: 'জেনে জানাচ্ছি আপু', action: 'handoff_question', team_note: 'ওয়ারেন্টি আছে কি না' });
  assert.match(notes('g')[0], /ওয়ারেন্টি আছে কি না/);
  assert.equal(db.getConversation('g').ai_paused_until, null);
  await says('g', 'আপনারা খুব খারাপ', { reply: 'দুঃখিত আপু, একজন দেখছেন', action: 'handoff_complaint', team_note: 'রেগে আছেন' });
  assert.ok(new Date(db.getConversation('g').ai_paused_until) > new Date());
  assert.equal(db.getConversation('g').ai_status, 'complaint_handoff');
});

test('photos are sent as files, and broken model output is retried', async () => {
  thread('h');
  const out = await says('h', 'আরো ছবি দেন', 'not json', { reply: 'এই নিন আপু', media: 'photos', media_product: 'P' + belt.id });
  assert.equal(out[0].text, 'এই নিন আপু');
  assert.equal(out[1].file, 'image/jpeg');
});

test('practice mode: only test chats get the agent, and their orders stay out of the CRM', async () => {
  db.saveShopSettings({ agent_mode: 'practice' });
  thread('i'); thread('j');
  db.setConversationTest('j', true);
  let out = await says('i', 'ডেলিভারি কেমনে?', 'সারা দেশে ক্যাশ অন ডেলিভারি আপু');
  assert.equal(out[0].text, 'সারা দেশে ক্যাশ অন ডেলিভারি আপু', 'others keep the classic bot');
  assert.equal(calls[0].response_format, undefined);
  await says('j', DETAILS, full());
  out = await says('j', 'কনফার্ম করছি');
  assert.match(out.at(-1).text, /অর্ডার নেওয়া হয়েছে/);
  assert.equal(crm.length, 0);
  db.saveShopSettings({ agent_mode: 'live' });
});

test('the in-app practice chat works without Facebook, even with the bot off', async () => {
  db.saveAiSettings({ enabled: false });
  const id = db.resetPracticeChat();
  answers = [{ reply: 'জি আছে আপু', show_products: ['P' + belt.id] }];
  const before = sent.length;
  storeMessages('practice', id, [{ id: 'p1', from: { id: 'practice_customer' }, message: 'বেল্ট আছে?', created_time: new Date().toISOString() }], { emitEvents: true, trackUnread: true });
  await sleep(1900);
  db.saveAiSettings({ enabled: true });
  assert.equal(sent.length, before);
  const msgs = db.getMessages(id);
  assert.deepEqual(msgs.map((m) => m.text), ['বেল্ট আছে?', 'জি আছে আপু', '']);
  assert.equal(msgs[2].attachments[0].type, 'product_cards');
  assert.ok(!db.getLeads('all', 'all').some((l) => l.conversation_id === id), 'not listed as a real order');
});

test('the agent cannot be switched on half set up', () => {
  db.saveShopSettings({ agent_mode: 'off' });
  assert.throws(() => db.saveShopSettings({ agent_mode: 'live', delivery_dhaka: '' }), /ডেলিভারি চার্জ/);
  assert.equal(db.getShopSettings().agent_mode, 'off');
  assert.throws(() => db.saveProduct({ name: 'x', price: 'abc' }), /দাম/);
  recoverUnanswered();
});
