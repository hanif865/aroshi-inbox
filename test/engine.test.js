// Runs the real bot engine on a temporary database, with Facebook and the AI faked.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aroshi-test-'));
process.env.DB_PATH = path.join(dir, 'inbox.db');
const PAGE = 'page1';
const NOTE = '১ পিস ৩৫০৳, ২ পিস ৬০০৳। ডেলিভারি ফ্রি।';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const sent = [];     // { to, text, tag }
const prompts = [];  // { system, last }
let ai = () => 'ডেলিভারি একদম ফ্রি আপু 🙂';
let onSend = null;   // runs before Facebook "responds"
let n = 0;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
globalThis.fetch = async (url, opt = {}) => {
  const body = opt.body ? JSON.parse(opt.body) : {};
  if (String(url).includes('api.openai.com')) {
    const last = body.messages.at(-1);
    prompts.push({ system: body.messages[0].content, last });
    return json({ choices: [{ message: { content: await ai(last.content) } }] });
  }
  if (String(url).includes('safecommerce')) return json({ ok: true, orderId: 'ord' + ++n, amount: body.items[0].unitPrice * body.items[0].qty });
  if (body.tag) return json({ error: { message: '(#100) tag not supported', code: 100 } }, 400);
  const mid = 'm_real_' + ++n;
  sent.push({ to: body.recipient.id, text: body.message.text });
  if (onSend) await onSend(body.recipient.id, body.message.text, mid);
  return json({ message_id: mid });
};

const db = await import('../src/db.js');
const { scheduleAiReply, markHumanReplied, recoverUnanswered, registerAiWaSender } = await import('../src/ai.js');
const { storeMessages } = await import('../src/poller.js');
const { handleSafeCommerceEvent, syncLeadToCrm } = await import('../src/crm.js');

const iso = (agoSec = 0) => new Date(Date.now() - agoSec * 1000).toISOString();
function thread(id, extra = {}) {
  const c = { id, page_id: PAGE, customer_id: 'psid_' + id, customer_name: 'Rina Akter', last_message_at: iso(), last_message_text: '', last_from_page: 0, unread: 0, ...extra };
  db.upsertConversation(c);
  db.upsertLead({ conversation_id: id, page_id: c.page_id, channel: c.channel, customer_id: c.customer_id, customer_name: c.customer_name });
  return id;
}
const incoming = (conv, text, agoSec = 0) =>
  storeMessages(PAGE, conv, [{ id: 'c_' + ++n, from: { id: 'psid_' + conv }, message: text, created_time: iso(agoSec) }],
    { trackUnread: true, isNewConv: true, emitEvents: true });
const pageSide = (conv, text, agoSec = 0, id = 'p_' + ++n) =>
  storeMessages(PAGE, conv, [{ id, from: { id: PAGE }, message: text, created_time: iso(agoSec) }], { emitEvents: true });
const to = (conv) => sent.filter((s) => s.to === 'psid_' + conv).map((s) => s.text);
const status = (conv) => db.getConversation(conv).ai_status;

before(() => {
  db.savePage({ id: PAGE, name: 'Test', token: 't', active: true });
  db.saveAiSettings({ enabled: true, provider: 'openai', openai_api_key: 'k', system_prompt: NOTE, reply_delay_new: 1, reply_delay_low: 5 });
  db.saveChannelAiConfig({ channel_id: PAGE, enabled: true });
  db.saveChannelAiConfig({ channel_id: 'wa1', enabled: true });
});
after(() => setTimeout(() => process.exit(), 50));

test('new customer asking about delivery or returns gets a sales reply', async () => {
  thread('a1'); thread('a2');
  incoming('a1', 'ডেলিভারি চার্জ কত?');
  incoming('a2', 'কাজ না হলে রিটার্ন করা যাবে?');
  await sleep(1400);
  assert.equal(to('a1').length, 1);
  assert.equal(to('a2').length, 1);
  assert.equal(status('a2'), 'replied');
  assert.equal(db.getConversation('a2').ai_paused_until, null);
  assert.match(prompts.at(-1).system, /মোড: নতুন বিক্রি/);
});

test('an ad notice after the message neither blocks the reply nor the first salam', async () => {
  thread('b1');
  ai = () => 'আসসালামু আলাইকুম আপু 🙂 কার জন্য নিবেন?';
  incoming('b1', 'hi', 2);
  pageSide('b1', 'Rina replied to an ad', 0);
  await sleep(1400);
  assert.deepEqual(to('b1'), ['আসসালামু আলাইকুম আপু 🙂 কার জন্য নিবেন?']);
});

test('a message sent while the bot is writing is answered together with the first', async () => {
  thread('c1');
  let calls = 0;
  ai = async (last) => { calls++; if (calls === 1) await sleep(600); return 'উত্তর: ' + last; };
  incoming('c1', 'দাম কত?', 3);
  await sleep(1200);
  incoming('c1', 'কালো রঙ আছে?', 1);
  await sleep(1800);
  assert.deepEqual(to('c1'), ['উত্তর: কালো রঙ আছে?']);
});

test('a message that arrives late with an older timestamp is still answered', async () => {
  thread('d1');
  ai = (last) => 'উত্তর ' + last;
  incoming('d1', 'দাম কত?', 5);
  await sleep(1300);
  incoming('d1', 'সাইজ কী কী আছে?', 3);
  await sleep(1400);
  assert.deepEqual(to('d1'), ['উত্তর দাম কত?', 'উত্তর সাইজ কী কী আছে?']);
});

test('an echo that beats the send response is not mistaken for staff', async () => {
  thread('e1');
  ai = () => 'জি আপু আছে 🙂';
  onSend = (psid, text, mid) => { if (psid === 'psid_e1') assert.equal(pageSide('e1', text, 0, mid).newFromPage, 0); };
  incoming('e1', 'আছে?', 2);
  await sleep(1400);
  onSend = null;
  const mine = db.getMessages('e1').filter((m) => m.from_page);
  assert.equal(mine.length, 1);
  assert.equal(mine[0].sender_type, 'bot');
  assert.equal(pageSide('e1', 'আমি স্টাফ বলছি').newFromPage, 1);
});

test('real complaint: handed over once, and a staff reply does not shorten the pause', async () => {
  thread('f1');
  db.updateLead(db.getLeadByConversation('f1').id, { status: 'done' });
  incoming('f1', 'বেল্ট নষ্ট, টাকা ফেরত দিন', 2);
  await sleep(1400);
  assert.equal(to('f1').length, 1);
  assert.equal(status('f1'), 'complaint_handoff');
  markHumanReplied('f1');
  assert.ok(new Date(db.getConversation('f1').ai_paused_until) - Date.now() > 20 * 86400_000);
  incoming('f1', 'কী হলো?');
  assert.equal(status('f1'), 'complaint_handoff');
});

test('recovery answers customers left waiting, and only them', async () => {
  ai = (last) => 'উত্তর: ' + last;
  for (const id of ['g1', 'g2', 'g3', 'g4', 'g5']) thread(id);
  const put = (conv, text, page, ago) => db.insertMessageIfNew({ mid: 'x' + ++n, conversation_id: conv, page_id: PAGE, from_page: page, text, created_time: iso(ago) });
  put('g1', 'সাইজ বলেন', 0, 60); db.setAiStatus('g1', 'handover_active'); db.pauseConversationAiUntil('g1', iso(5));
  put('g2', 'দাম কত?', 0, 60); db.setAiStatus('g2', 'waiting');
  put('g3', 'দাম কত?', 0, 60); put('g3', '৩৫০ টাকা', 1, 30); db.setAiStatus('g3', 'handover_active');
  put('g4', 'আচ্ছা ঠিক আছে', 0, 60); db.setAiStatus('g4', 'handover_active');
  put('g5', 'দাম কত?', 0, 8 * 3600); db.setAiStatus('g5', 'handover_active');
  assert.equal(recoverUnanswered(), 2);
  assert.equal(recoverUnanswered(), 0);
  await sleep(1400);
  assert.deepEqual(['g1', 'g2', 'g3', 'g4', 'g5'].map((x) => to(x).length), [1, 1, 0, 0, 0]);
  assert.equal(status('g4'), 'skipped_trivial');
});

test('a price outside the shop note never reaches the customer', async () => {
  thread('h1');
  ai = () => '৪ পিস ১২০০ টাকা আপু';
  incoming('h1', '৪ পিস কত?', 2);
  await sleep(1400);
  assert.equal(to('h1').length, 1);
  assert.doesNotMatch(to('h1')[0], /[0-9০-৯]/);
  assert.equal(status('h1'), 'price_unsure');
});

test('WhatsApp customers are sold to', async () => {
  const wa = [];
  registerAiWaSender(async (_acc, _jid, text) => { wa.push(text); return { message_id: 'wa' + ++n }; });
  ai = () => 'কার জন্য নিবেন আপু?';
  thread('w1', { page_id: 'wa1', channel: 'whatsapp' });
  db.setLeadPhoneIfEmpty('w1', '01700000000');
  db.insertMessageIfNew({ mid: 'w' + ++n, conversation_id: 'w1', page_id: 'wa1', from_page: 0, text: 'দাম কত?', created_time: iso(1) });
  scheduleAiReply('w1');
  await sleep(1400);
  assert.equal(wa.length, 1);
  assert.match(prompts.at(-1).system, /মোড: নতুন বিক্রি/);
});

test('CRM totals follow the bundle price', async () => {
  db.saveCrmSettings({ enabled: true, api_key: 'k', auto_create: false });
  assert.equal(db.getCrmSettingsPublic().qty_prices, '2=600');
  for (const [id, qty, total] of [['k1', 1, 350], ['k2', 2, 600], ['k3', 3, 1050]]) {
    thread(id);
    db.updateLead(db.getLeadByConversation(id).id, { phone: '01700000000', qty });
    assert.equal((await syncLeadToCrm(id)).amount, total);
  }
});

test('order updates: normal message inside 24h, a staff note after it', async () => {
  db.saveCrmSettings({ notify_customer: true });
  const ev = (orderId, phase) => handleSafeCommerceEvent({ event: 'order.courier_updated', orderId, data: { phase }, order: {} });
  for (const id of ['s1', 's2']) { thread(id); db.setLeadCrmResult(id, { order_id: 'O_' + id, crm_status: 'created' }); }
  db.insertMessageIfNew({ mid: 's' + ++n, conversation_id: 's1', from_page: 0, text: 'ok', created_time: iso(3600) });
  db.insertMessageIfNew({ mid: 's' + ++n, conversation_id: 's2', from_page: 0, text: 'ok', created_time: iso(30 * 3600) });
  await ev('O_s1', 'shipped');
  assert.equal(to('s1').length, 1);
  await assert.rejects(ev('O_s2', 'delivered'));
  assert.equal(to('s2').length, 0);
  assert.equal(db.getMessages('s2').at(-1).sender_type, 'system');
  assert.equal(db.getLeadByConversation('s2').crm_status, 'delivered');
});
