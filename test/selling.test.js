// The bot sells like someone who knows the product: no doubt where there is none, our own
// product recognised, and the ad a customer came from understood. Facebook and the model are faked.
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aroshi-selling-'));
process.env.DB_PATH = path.join(dir, 'inbox.db');
process.env.TYPING_MS_PER_CHAR = '0';
const PAGE = 'page1';
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
const MP4 = Buffer.from('\0\0\0\x18ftypisom0000', 'latin1');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const sent = []; const replies = []; const looks = []; const fetched = [];
let look; let voice; let drafts = []; let plain = ''; let voiceFails; let photoFails; let n = 0;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const AGENT = { reply: 'জি', call_as: 'unknown', show_products: [], media: 'none', media_product: '', ask: 'none', ask_product: '', action: 'none', team_note: '', order: { items: [], name: '', phone: '', address: '', zone: 'unknown', note: '' } };
globalThis.fetch = async (url, opt = {}) => {
  const u = String(url);
  if (u.includes('audio/transcriptions')) return voiceFails ? json({ error: { message: 'down' } }, 500) : json({ text: voice });
  if (u.includes('api.openai.com')) {
    const body = JSON.parse(opt.body);
    const schema = body.response_format && body.response_format.json_schema.schema.properties;
    const isLook = !!schema && 'seen' in schema;
    (isLook ? looks : replies).push(body);
    const content = isLook ? JSON.stringify({ seen: '', written: '', match: 'none', products: [], ...look }) : schema ? JSON.stringify({ ...AGENT, reply: 'উত্তর ' + ++n }) : drafts.shift() || plain || 'উত্তর ' + ++n;
    return json({ choices: [{ message: { content } }] });
  }
  if (!opt.body) { fetched.push(u); return new Response(u.includes('voice') ? MP4 : JPG); }
  if (opt.body instanceof FormData) {
    if (photoFails) return json({ error: { message: 'down' } }, 500);
    sent.push('📷 ' + opt.body.get('filedata').name);
    return json({ message_id: 'm' + ++n });
  }
  const body = JSON.parse(opt.body);
  if (body.message) sent.push(body.message.text);
  return json({ message_id: 'm' + ++n });
};

const db = await import('../src/db.js');
const { cancelPendingAi, guardViolation, scheduleAiReply } = await import('../src/ai.js');
const { storeMessages } = await import('../src/poller.js');

const LIKE = { mime_type: 'image/png', name: 'sticker-369239263222822', image_data: { url: 'https://scontent.xx.fbcdn.net/like.png', render_as_sticker: true, sticker_id: 369239263222822 } };
const STICKER = { ...LIKE, name: 'sticker-1', image_data: { ...LIKE.image_data, sticker_id: 1 } };
const picture = { mime_type: 'image/jpeg', name: 'x.jpg', image_data: { url: 'https://scontent.xx.fbcdn.net/pic.jpg', render_as_sticker: false } };
const clip = { mime_type: 'audio/mpeg', name: 'audioclip-17.mp4', file_url: 'https://cdn.fbsbx.com/voice.mp4' };
let belt;
function thread(id, lead) {
  db.upsertConversation({ id, page_id: PAGE, customer_id: 'u_' + id, customer_name: 'Rina Akter', last_message_text: '' });
  db.upsertLead({ conversation_id: id, page_id: PAGE, customer_id: 'u_' + id, customer_name: 'Rina Akter' });
  if (lead) db.updateLead(db.getLeadByConversation(id).id, lead);
}
const BOUGHT = { phone: '01712345678', status: 'confirmed' };
async function says(conv, text, ...files) {
  storeMessages(PAGE, conv, [{
    id: 'c' + ++n, from: { id: 'u_' + conv }, message: text, created_time: new Date().toISOString(),
    ...(files.length ? { attachments: { data: files } } : {}),
  }], { trackUnread: true, emitEvents: true });
  await sleep(1400);
}
const REPEAT = 4200; // someone who has ordered is answered after 5 seconds at the earliest
const lastTurn = () => replies.at(-1).messages.at(-1).content;
const notes = (id) => db.getMessages(id, 20).filter((m) => m.from_page && m.sender_type === 'system');
const status = (id) => db.getConversation(id).ai_status;

before(() => {
  db.savePage({ id: PAGE, name: 'Test', token: 't', active: true });
  db.saveAiSettings({ enabled: true, provider: 'openai', openai_api_key: 'k', system_prompt: '১ পিস ৩৫০৳', reply_delay_new: 1, reply_delay_low: 1 });
  db.saveChannelAiConfig({ channel_id: PAGE, enabled: true });
  db.saveShopSettings({ delivery_dhaka: '60', delivery_outside: '120', public_url: 'https://shop.example' });
  belt = db.saveProduct({ name: 'স্লিমিং বেল্ট', price: 350, sizes: 'M, L', colors: 'কালো' });
});
beforeEach(() => { plain = ''; drafts = []; look = {}; voice = ''; voiceFails = false; photoFails = false; for (const l of [sent, replies, looks, fetched]) l.length = 0; });
after(() => setTimeout(() => process.exit(), 50));

// ---- sells like someone who knows the product (screenshots of 2 January 2027) ----
const UNSURE = [
  'নিয়মিত প্রায় ৩ মাস ব্যবহার করতে হয়। ফল একেকজনের একেক রকম।',
  'পেট টাইট রাখতে ও মেদ কমাতে সাহায্য করে, তবে ফল সবার একরকম হয় না।',
  'পুরুষদের জন্য ব্যবহার উপযোগী কি না নিশ্চিত তথ্য নেই, প্রতিনিধি জেনে জানাবেন।',
  'ফল নিশ্চিত নয়; কাজ না হলে ফেরত বা বদলের নিয়মটা প্রতিনিধি থেকে জেনে জানাতে হবে।',
  'তবে পেট কতটা কমবে তা নিশ্চিত বলা যায় না।',
  'ছবি দেখে বেল্টটা আমাদের পণ্য কি না নিশ্চিত বলতে পারছি না।',
  'ছবির বেল্টটা আমাদের বেল্টের মতো, তবে আমাদের রং ব্ল্যাক ও স্কিন।',
  'Result ekek joner ekek rokom.',
];
const SURE = [
  'জি, নারী-পুরুষ দুজনেই পরতে পারবেন।',
  'পেট টাইট রাখে আর শেপ সুন্দর দেখায়। দিনে ৭–৮ ঘণ্টা করে ৩ মাস পরবেন।',
  'অর্ডার নিশ্চিত করতে মোবাইল নম্বরটা দিন।',
  'নম্বরটা দিন, আমাদের প্রতিনিধি কল করে বিস্তারিত বলে দেবেন।',
  'জি, এটা আমাদের বেল্ট। কী জানতে চাচ্ছেন?',
];
test('unsure wording is recognised, plain confident wording is not touched', () => {
  for (const t of UNSURE) assert.equal(guardViolation(t, { confident: true }), 'unsure', t);
  for (const t of SURE) assert.equal(guardViolation(t, { confident: true }), null, t);
  assert.equal(guardViolation(UNSURE[0]), null, 'only where a customer is being sold to');
});

test('an unsure answer is written again before it goes out', async () => {
  db.saveShopSettings({ agent_mode: 'off' });
  thread('u1');
  drafts = [UNSURE[0], SURE[1]];
  await says('u1', 'কতদিন ব্যবহার করতে হবে?');
  assert.deepEqual(sent, [SURE[1]]);
  assert.match(lastTurn(), /ভেতরের নোট/);
});

// ---- no sending people to a doctor (screenshot of 2 January 2027) ----
const TO_DOCTOR = [
  'বেল্টটি পেট টাইট রাখতে ও বাড়তি চর্বি কমাতে সাহায্য করে; তবে ফ্যাটি লিভার গ্রেড ২ থাকায় ব্যবহারের আগে ডাক্তারের পরামর্শ নিন।',
  'বেল্টটি কোমর ও পিঠে সাপোর্ট দেয়, তবে পিঠের ব্যথার জন্যও ডাক্তারকে জিজ্ঞেস করে নেবেন।',
  'Belt ta porar age doctor er sathe kotha bolben.',
];
const HELPS = 'জি, আমাদের বেল্টটা ব্যবহার করতে পারবেন, পেট টাইট রাখে। মোবাইল নম্বরটা দিন, প্রতিনিধি কল করে আপনার সমস্যা শুনে সমাধান জানাবেন।';
test('the bot does not send a customer to a doctor of its own accord', async () => {
  for (const t of TO_DOCTOR) assert.equal(guardViolation(t, { confident: true }), 'doctor', t);
  assert.equal(guardViolation(HELPS, { confident: true }), null);
  db.saveShopSettings({ agent_mode: 'off' });
  thread('d1');
  drafts = [TO_DOCTOR[0], HELPS];
  await says('d1', 'পেট অনেক বড়।চড়বি আছে ফ্যাটি লিভার গ্রেড ২');
  assert.deepEqual(sent, [HELPS]);
  assert.match(lastTurn(), /ভেতরের নোট[^]*ডাক্তার/);
  drafts = [TO_DOCTOR[1], HELPS.replace('পেট টাইট রাখে', 'পিঠে সাপোর্ট দেয়')];
  await says('d1', 'পিছে ব্যথা আছে পিঠে বেথা আছে');
  assert.doesNotMatch(sent[1], /ডাক্তার/);
});

test('a doctor may be mentioned to someone who brought one up or is unwell now', async () => {
  db.saveShopSettings({ agent_mode: 'off' });
  for (const [id, text] of [['d2', 'ডাক্তার বেল্ট পরতে বলেছে, এটা হবে?'], ['d3', 'আমার বুকে ব্যথা করছে এখন']]) {
    thread(id);
    replies.length = 0;
    drafts = ['জি, ডাক্তার যেভাবে বলেছেন সেভাবে পরবেন।', SURE[1]];
    await says(id, text);
    assert.equal(replies.length, 1, text);
  }
});

test('the rules: number and a call for a health problem, and never a yes in pregnancy', async () => {
  for (const mode of ['off', 'live']) {
    db.saveShopSettings({ agent_mode: mode });
    thread('d4' + mode);
    await says('d4' + mode, 'ডায়াবেটিস আছে, পরা যাবে?');
    const rules = JSON.stringify(replies.at(-1).messages[0].content);
    assert.match(rules, /শারীরিক সমস্যা[^]*মোবাইল নম্বর[^]*প্রতিনিধি/, mode);
    assert.match(rules, /গর্ভবতী[^।]*পরতে না করো/, mode);
    assert.doesNotMatch(rules, /আগে ডাক্তারকে জিজ্ঞেস/, mode);
  }
});

test('asked for a guarantee, the honest answer may go out', async () => {
  db.saveShopSettings({ agent_mode: 'off' });
  thread('u2');
  drafts = ['জি, পেট টাইট রাখে। তবে কতটা কমবে তা নিশ্চিত বলা যায় না।', SURE[1]];
  await says('u2', 'গ্যারান্টি দিবেন তো?');
  assert.equal(replies.length, 1);
  assert.match(sent[0], /নিশ্চিত বলা যায় না/);
});

test('a question only a person can answer reaches the team when the number is known', async () => {
  db.saveShopSettings({ agent_mode: 'off' });
  thread('u3', BOUGHT);
  plain = 'এটা আমাদের প্রতিনিধি কল করে বলে দেবেন।';
  await says('u3', 'কাজ না হলে কি নিয়ম?');
  await sleep(REPEAT);
  assert.match(notes('u3').at(-1).text, /কাজ না হলে/);
});

const fromAd = (id, ad_id, photo = 'https://scontent.xx.fbcdn.net/ad.jpg') => {
  thread(id);
  db.setConversationAdInfo(id, { ad_id, ad_title: 'Aroshi msg ads', ad_photo: photo, ad_source: 'ADS' });
};
const system = () => replies.at(-1).messages[0].content;
for (const mode of ['off', 'live']) {
  test(`the ad a customer came from is looked at once, and the bot knows what it shows (agent ${mode})`, async () => {
    db.saveShopSettings({ agent_mode: mode });
    const shirt = db.saveProduct({ name: 'সুতি শার্ট', price: 900 });
    look = { seen: 'গোলাপি স্লিমিং বেল্ট', written: '৩৫০৳ + ফ্রি ডেলিভারি', match: 'exact', products: ['P' + belt.id] };
    fromAd('a1' + mode, 'ad-' + mode);
    await says('a1' + mode, 'এটা কি আছে?');
    assert.equal(looks.length, 1);
    assert.match(system(), new RegExp(`বিজ্ঞাপনের পণ্য: P${belt.id} স্লিমিং বেল্ট`));
    assert.match(system(), /গোলাপি স্লিমিং বেল্ট[^]*ফ্রি ডেলিভারি/);
    fromAd('a2' + mode, 'ad-' + mode);
    await says('a2' + mode, 'দাম কত?');
    assert.equal(looks.length, 1, 'paid for once per ad');
    assert.match(system(), /বিজ্ঞাপনের পণ্য: P/);
    db.deleteProduct(shirt.id);
  });
}

test('an ad that cannot be read does not hold up the answer', async () => {
  db.saveShopSettings({ agent_mode: 'off' });
  fromAd('a3', 'ad-3', 'https://evil.example/fbcdn.net.jpg');
  await says('a3', 'দাম কত?');
  assert.equal(sent.length, 1);
  assert.equal(looks.length, 0);
  assert.match(system(), new RegExp(`বিজ্ঞাপনের পণ্য: P${belt.id}`), 'the shop sells one thing, so that is what the ad is for');
  look = { seen: 'বেল্ট', match: 'exact', products: ['P' + belt.id] };
  fromAd('a5', 'ad-3');
  await says('a5', 'দাম কত?');
  assert.deepEqual(db.getAd('ad-3').product_ids, [belt.id], "the next customer's address of the same picture works");
});

test('a thumbs-up does not replace the ad the customer came from', async () => {
  fromAd('a4', 'ad-4');
  storeMessages(PAGE, 'a4', [{ id: 'c' + ++n, from: { id: 'u_a4' }, message: '', created_time: new Date().toISOString(),
    shares: { data: [{ id: '369239263222822', link: 'https://scontent.xx.fbcdn.net/like.png' }] } }], {});
  assert.equal(db.getConversation('a4').ad_id, 'ad-4');
});
