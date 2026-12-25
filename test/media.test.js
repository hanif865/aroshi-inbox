// Voice messages, pictures, quoted messages and suggestions: real engine and database,
// with Facebook and the model faked.
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aroshi-media-'));
process.env.DB_PATH = path.join(dir, 'inbox.db');
process.env.TYPING_MS_PER_CHAR = '0';
const PAGE = 'page1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
const MP4 = Buffer.from('\0\0\0\x18ftypisom0000', 'latin1');

const sent = [];
const replies = [];   // bodies of the calls that write the reply
const looks = [];     // bodies of the calls that look at a picture
const heard = [];     // transcription forms
const fetched = [];
let answer = {}; let look = {}; let voice = ''; let voiceFails = false;
let n = 0;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const ORDER = { items: [], name: '', phone: '', address: '', zone: 'unknown', note: '' };
const BLANK = { reply: 'জি আপু', call_as: 'unknown', show_products: [], media: 'none', media_product: '', ask: 'none', ask_product: '', action: 'none', team_note: '' };
globalThis.fetch = async (url, opt = {}) => {
  const u = String(url);
  if (u.includes('audio/transcriptions')) {
    heard.push(opt.body);
    return voiceFails ? json({ error: { message: 'down' } }, 500) : json({ text: voice });
  }
  if (u.includes('api.openai.com')) {
    const body = JSON.parse(opt.body);
    const isLook = 'seen' in body.response_format.json_schema.schema.properties;
    (isLook ? looks : replies).push(body);
    const content = isLook ? { seen: '', written: '', match: 'none', products: [], ...look } : { ...BLANK, ...answer, order: { ...ORDER, ...answer.order } };
    return json({ choices: [{ message: { content: JSON.stringify(content) } }] });
  }
  if (!opt.body) { fetched.push(u); return new Response(u.includes('voice') ? MP4 : JPG); }
  if (opt.body instanceof FormData) { sent.push({ file: true }); return json({ message_id: 'm' + ++n }); }
  const body = JSON.parse(opt.body);
  if (body.message) sent.push(body.message);
  return json({ message_id: 'm' + ++n });
};

const db = await import('../src/db.js');
await import('../src/ai.js');
const { storeMessages } = await import('../src/poller.js');
const { PRODUCT_DIR } = await import('../src/outbound.js');
const { matchPicture } = await import('../src/media.js');

let belt; let gown; let pads;
function thread(id) {
  const c = { id, page_id: PAGE, customer_id: 'u_' + id, customer_name: 'Rina Akter', last_message_text: '' };
  db.upsertConversation(c);
  db.upsertLead({ conversation_id: id, page_id: PAGE, customer_id: c.customer_id, customer_name: c.customer_name });
}
async function says(conv, text, { files, replyTo } = {}) {
  const id = 'c' + ++n;
  storeMessages(PAGE, conv, [{
    id, from: { id: 'u_' + conv }, message: text, created_time: new Date().toISOString(),
    ...(files ? { attachments: { data: files } } : {}),
  }], { trackUnread: true, emitEvents: true });
  if (replyTo) db.setMessageReplyTo(id, replyTo);
  await sleep(1400);
  return id;
}
const picture = { mime_type: 'image/jpeg', name: 'x.jpg', image_data: { url: 'https://scontent.xx.fbcdn.net/pic.jpg' } };
const clip = { mime_type: 'video/mp4', name: 'audioclip-17.mp4', file_url: 'https://cdn.fbsbx.com/voice.mp4' };
const lastTurn = () => replies.at(-1).messages.at(-1).content;

before(() => {
  fs.writeFileSync(path.join(PRODUCT_DIR, 'belt.jpg'), JPG);
  db.savePage({ id: PAGE, name: 'Test', token: 't', active: true });
  db.saveAiSettings({ enabled: true, provider: 'openai', openai_api_key: 'k', reply_delay_new: 1, reply_delay_low: 1 });
  db.saveChannelAiConfig({ channel_id: PAGE, enabled: true });
  pads = db.saveProduct({ name: 'হিট প্যাড', price: 200 });
  belt = db.saveProduct({ name: 'স্লিমিং বেল্ট', price: 350, sizes: 'M, L', files: ['belt.jpg'], related: [pads.id] });
  gown = db.saveProduct({ name: 'গাউন', price: 1200 });
  db.saveShopSettings({ delivery_dhaka: '60', delivery_outside: '120', public_url: 'https://shop.example' });
  db.saveShopSettings({ agent_mode: 'live' });
});
beforeEach(() => { answer = {}; look = {}; voice = ''; voiceFails = false; for (const l of [replies, looks, heard, fetched, sent]) l.length = 0; });
after(() => setTimeout(() => process.exit(), 50));

test('a voice clip is written out and answered', async () => {
  thread('v1');
  voice = 'বেল্টের দাম কত?';
  const mid = await says('v1', '', { files: [clip] });
  assert.deepEqual(db.getMessage(mid).understood, [{ kind: 'voice', text: 'বেল্টের দাম কত?' }]);
  assert.equal(heard[0].get('model'), 'gpt-transcribe');
  assert.equal(heard[0].get('file').name, 'voice.mp4');
  assert.deepEqual(heard[0].getAll('languages[]'), ['bn', 'en']);
  assert.match(lastTurn(), /ভয়েসে বলেছে.*\n?.*বেল্টের দাম কত/s);
  assert.equal(sent.at(-1).text, 'জি আপু');
  await says('v1', 'আচ্ছা বলেন');
  assert.equal(heard.length, 1, 'the clip is paid for once');
});

test('a voice clip that cannot be read is not guessed at, and retried only once', async () => {
  thread('v2');
  voiceFails = true;
  const mid = await says('v2', '', { files: [clip] });
  assert.equal(db.getMessage(mid).understood, null);
  assert.match(lastTurn(), /শোনা যায়নি/);
  for (const t of ['হ্যালো আছেন?', 'কেউ আছেন?', 'দাম বলেন']) await says('v2', t);
  assert.ok(heard.length <= 2, `${heard.length} tries`);
});

test('a picture is compared with the catalogue photos', async () => {
  thread('p1');
  look = { seen: 'কালো বেল্ট', match: 'exact', products: ['P' + belt.id, 'P999'] };
  const mid = await says('p1', 'এটা আছে?', { files: [picture] });
  assert.deepEqual(db.getMessage(mid).understood[0].refs, ['P' + belt.id]);
  const parts = looks[0].messages[1].content;
  assert.equal(parts.filter((p) => p.type === 'image_url').length, 2, "the customer's picture and the belt's photo");
  assert.match(lastTurn(), new RegExp(`ক্যাটালগের এই পণ্য: P${belt.id} স্লিমিং বেল্ট`));
});

test('a similar picture is called similar, and no match shows no product', async () => {
  thread('p2');
  look = { seen: 'লাল গাউন', match: 'similar', products: ['P' + gown.id] };
  await says('p2', '', { files: [picture] });
  assert.match(lastTurn(), /হুবহু এটা ক্যাটালগে নেই, কাছাকাছি: P\d+ গাউন/);
  answer = { reply: 'এটা আমাদের কাছে নেই, কী খুঁজছেন?' };
  look = { seen: 'জুতা', match: 'exact', products: ['P999'] };
  await says('p2', '', { files: [picture] });
  assert.match(lastTurn(), /কোনো পণ্যের সাথে মেলেনি/);
});

test('only files from Facebook are downloaded', async () => {
  thread('p3');
  const mid = await says('p3', 'দেখেন', { files: [{ ...picture, image_data: { url: 'https://evil.example/fbcdn.net.jpg' } }] });
  assert.deepEqual(fetched.filter((u) => u.includes('evil')), []);
  assert.equal(db.getMessage(mid).understood, null);
  assert.match(lastTurn(), /ছবি, দেখা যায়নি/);
});

test('numbers read from a picture are not taken as the phone number', async () => {
  thread('p4');
  look = { seen: 'স্ক্রিনশট', written: '01799999999' };
  answer = { action: 'update_order', order: { items: [{ product: 'P' + belt.id, qty: 1, size: 'L', color: '' }], phone: '01799999999' } };
  await says('p4', 'একটা L নিব', { files: [picture] });
  assert.notEqual(db.getOpenOrder('p4').phone, '01799999999');
  assert.notEqual(db.getLeadByConversation('p4').phone, '01799999999');
});

test('a quoted message tells the model what "this" is', async () => {
  thread('q1');
  db.insertMessageIfNew({ mid: 'card1', conversation_id: 'q1', page_id: PAGE, from_page: 1, sender_type: 'bot', text: '', attachments: JSON.stringify([{ mime_type: 'image/jpeg', name: 'g.jpg', product: { ref: gown.id, title: 'গাউন' } }]), created_time: new Date(Date.now() - 5000).toISOString() });
  const id = 'q' + ++n;
  storeMessages(PAGE, 'q1', [{ id, from: { id: 'u_q1' }, message: 'এটার দাম কত', created_time: new Date().toISOString() }], { trackUnread: true, emitEvents: true });
  db.setMessageReplyTo(id, 'card1');
  await sleep(1400);
  assert.match(lastTurn(), new RegExp(`যে মেসেজ টেনে লিখেছে: .*P${gown.id} গাউন.*\\]\\s*এটার দাম কত`, 's'));
});

test('a product that goes along is suggested once, while the order is open', async () => {
  thread('s1');
  const system = () => replies.at(-1).messages[0].content + JSON.stringify(replies.at(-1).messages.slice(-2));
  const line = new RegExp(`সাথে দেখাতে পারো: P${pads.id}`);
  answer = { action: 'update_order', order: { items: [{ product: 'P' + belt.id, qty: 1, size: 'L', color: '' }] } };
  await says('s1', 'বেল্ট একটা L নিব');
  assert.doesNotMatch(system(), line);
  answer = { show_products: ['P' + pads.id] };
  await says('s1', 'আচ্ছা');
  assert.match(system(), line);
  answer = {};
  await says('s1', 'না লাগবে না');
  assert.doesNotMatch(system(), line);
});

test('a big catalogue is narrowed down before photos are compared', async () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ ...gown, id: 100 + i, name: i === 33 ? 'লাল শাড়ি' : 'পণ্য ' + i, files: ['belt.jpg'], related: [] }));
  look = { seen: 'লাল শাড়ি', match: 'exact', products: ['P133'] };
  const out = await matchPicture({ provider: 'openai', apiKey: 'k', image: { mime: 'image/jpeg', data: JPG }, products: many });
  assert.deepEqual(out.refs, ['P133']);
  assert.equal(looks.length, 2);
  assert.ok(looks[1].messages[1].content.filter((p) => p.type === 'image_url').length <= 13);
});
