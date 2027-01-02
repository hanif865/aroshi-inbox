// The ordinary bot (agent switched off) with what real customers sent on 27 December 2026:
// a thumbs-up, voice clips, pictures, and pain from wearing the belt. Facebook and the model are faked.
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aroshi-ordinary-'));
process.env.DB_PATH = path.join(dir, 'inbox.db');
process.env.TYPING_MS_PER_CHAR = '0';
const PAGE = 'page1';
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
const MP4 = Buffer.from('\0\0\0\x18ftypisom0000', 'latin1');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const sent = []; const replies = []; const looks = []; const fetched = [];
let look; let voice; let plain = ''; let voiceFails; let photoFails; let n = 0;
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
    const content = isLook ? JSON.stringify({ seen: '', written: '', match: 'none', products: [], ...look }) : schema ? JSON.stringify({ ...AGENT, reply: 'উত্তর ' + ++n }) : plain || 'উত্তর ' + ++n;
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
const { cancelPendingAi, scheduleAiReply } = await import('../src/ai.js');
const { storeMessages } = await import('../src/poller.js');
const { spellOut } = await import('../src/signals.js');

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
beforeEach(() => { plain = ''; look = {}; voice = ''; voiceFails = false; photoFails = false; for (const l of [sent, replies, looks, fetched]) l.length = 0; });
after(() => setTimeout(() => process.exit(), 50));

for (const mode of ['off', 'live']) {
  test(`a thumbs-up is a thumbs-up, not a picture (agent ${mode})`, async () => {
    db.saveShopSettings({ agent_mode: mode });
    thread('k' + mode);
    await says('k' + mode, '', LIKE);
    assert.equal(lastTurn(), '👍');
    assert.equal(looks.length + fetched.length, 0);
    await says('k' + mode, 'এটা দেখেন', STICKER, picture);
    assert.match(lastTurn(), /\[স্টিকার\][^]*কাস্টমারের ছবি/);
    assert.equal(looks.length, 1);
  });

  test(`pain from using the product goes straight to the team (agent ${mode})`, async () => {
    db.saveShopSettings({ agent_mode: mode });
    const id = 'h' + mode;
    thread(id, BOUGHT);
    await says(id, 'Apu porla to amar porlm hoy kalka porci pet khub betha korca');
    assert.equal(replies.length, 0);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /ব্যবহার করবেন না[^]*ডাক্তার/);
    assert.equal(notes(id).length, 1);
    assert.equal(status(id), 'complaint_handoff');
  });
}

test('pain told by voice counts too', async () => {
  db.saveShopSettings({ agent_mode: 'off' });
  thread('h3', BOUGHT);
  voice = 'কালকে পরছিলাম, পেটে অনেক ব্যথা করছে';
  await says('h3', '', clip);
  await sleep(REPEAT);
  assert.match(sent[0], /ডাক্তার/);
});

test('a thumbs-up from someone who has ordered needs no answer', async () => {
  thread('k3', BOUGHT);
  await says('k3', '', LIKE);
  await sleep(REPEAT);
  assert.equal(sent.length, 0);
  assert.equal(status('k3'), 'skipped_trivial');
});

test('voice messages are heard, pictures seen, and the sizes are known', async () => {
  thread('k4');
  voice = 'এটার দাম কত';
  await says('k4', '', clip);
  assert.match(lastTurn(), /ভয়েসে বলেছে[^]*এটার দাম কত/);
  look = { seen: 'কালো বেল্ট', match: 'exact', products: ['P' + belt.id] };
  await says('k4', '', picture);
  assert.match(lastTurn(), /কালো বেল্ট[^]*স্লিমিং বেল্ট/);
  assert.match(replies.at(-1).messages[0].content, /স্লিমিং বেল্ট[^\n]*সাইজ: M, L/);
  assert.equal(sent.length, 2);
});

test('what could not be heard goes to the team, not to guesswork', async () => {
  thread('k5');
  voiceFails = true;
  await says('k5', '', clip);
  assert.equal(replies.length, 0);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /লিখে/);
  assert.equal(notes('k5').length, 1);
});

test('when the bot says the team is told, the team is told', async () => {
  thread('n1'); thread('n2');
  plain = 'মঙ্গলবারের পর পাঠানোর কথা টিমকে জানাচ্ছি, প্রতিনিধি যোগাযোগ করবেন।';
  await says('n1', 'মঙ্গলবারের পর পাঠাবেন');
  assert.match(notes('n1')[0].text, /মঙ্গলবারের পর পাঠাবেন/);
  plain = '১ পিস ৩৫০৳, নম্বর দিলে প্রতিনিধি কল করে অর্ডার কনফার্ম করবেন।';
  await says('n2', 'দাম কত');
  assert.equal(notes('n2').length, 0, 'an ordinary sales answer needs nobody');
});

// Fake clock for the waiting: what matters is when the answer is planned for.
function plannedWaits() {
  const real = globalThis.setTimeout;
  const waits = [];
  globalThis.setTimeout = (fn, ms, ...a) => { waits.push(ms); return real(fn, ms, ...a); };
  return { waits, stop: () => { globalThis.setTimeout = real; } };
}
const put = (conv, text, agoSec = 0, from_page = 0) => db.insertMessageIfNew({ mid: 'p' + ++n, conversation_id: conv, page_id: PAGE, from_page, sender_type: from_page ? 'bot' : 'customer', text, created_time: new Date(Date.now() - agoSec * 1000).toISOString() });
const wait = (conv) => { const c = plannedWaits(); try { scheduleAiReply(conv); } finally { c.stop(); cancelPendingAi(conv); } return c.waits[0] / 1000; };

test('after the phone number the bot takes 3 to 5 minutes, but the number itself is answered at once', () => {
  db.saveAiSettings({ reply_delay_new: 12, reply_delay_low: 240 });
  try {
    thread('t1', { phone: '01712345678' });
    put('t1', '01712345678');
    assert.equal(wait('t1'), 12);
    put('t1', 'ধন্যবাদ, প্রতিনিধি কল করবেন', 0, 1);
    put('t1', 'কবে পাবো?');
    const all = Array.from({ length: 40 }, () => wait('t1'));
    assert.ok(Math.min(...all) >= 179 && Math.max(...all) <= 300, `${Math.min(...all)}–${Math.max(...all)}`);
    assert.ok(new Set(all.map(Math.round)).size > 5, 'not the same every time');
  } finally { db.saveAiSettings({ reply_delay_new: 1, reply_delay_low: 1 }); }
});

test('the wait counts from the first question, however much the customer adds', () => {
  db.saveAiSettings({ reply_delay_new: 12, reply_delay_low: 240 });
  try {
    thread('t2', { phone: '01712345678' });
    put('t2', 'ধন্যবাদ', 400, 1);
    put('t2', 'কবে পাবো?', 170);
    put('t2', 'আর রং কোনটা?', 0);
    const w = wait('t2');
    assert.ok(w >= 12 && w <= 131, String(w));
    thread('t3', { phone: '01712345678' });
    put('t3', 'কবে পাবো?', 900);
    assert.equal(wait('t3'), 12);
  } finally { db.saveAiSettings({ reply_delay_new: 1, reply_delay_low: 1 }); }
});

test('someone who is hurt never waits, number or not', () => {
  db.saveAiSettings({ reply_delay_new: 12, reply_delay_low: 240 });
  try {
    thread('t4', BOUGHT);
    put('t4', 'পরার পর পেট ব্যথা করছে');
    assert.equal(wait('t4'), 12);
  } finally { db.saveAiSettings({ reply_delay_new: 1, reply_delay_low: 1 }); }
});

test('an old "ok" that needed no answer does not use up the wait', () => {
  db.saveAiSettings({ reply_delay_new: 12, reply_delay_low: 240 });
  try {
    thread('t5', { phone: '01712345678' });
    put('t5', 'কালকে জানাবো', 90_000); // left without an answer yesterday
    put('t5', 'ok', 100);
    put('t5', 'কবে পাবো?');
    assert.ok(wait('t5') >= 179);
  } finally { db.saveAiSettings({ reply_delay_new: 1, reply_delay_low: 1 }); }
});

// "Belt er pic den" used to be answered with a long web address.
const LINK = 'https://aroshishop.xyz/wp-content/uploads/2026/09/belt_studio.jpeg';
async function withPhotos(run) {
  db.saveShopSettings({ agent_mode: 'off' });
  const files = ['aa11.jpg', 'bb22.jpg'];
  fs.mkdirSync(path.join(dir, 'uploads', 'products'), { recursive: true });
  for (const x of files) fs.writeFileSync(path.join(dir, 'uploads', 'products', x), JPG);
  db.saveProduct({ ...belt, sizes: 'M, L', colors: 'ব্ল্যাক, স্কিন', files, photo_colors: { 'aa11.jpg': 'ব্ল্যাক', 'bb22.jpg': 'স্কিন' } });
  try { await run(); } finally { db.saveProduct({ ...belt, sizes: 'M, L', colors: 'কালো', files: [], photo_colors: {} }); }
}

test('asked for a picture, the bot sends the pictures themselves', () => withPhotos(async () => {
  thread('p1');
  plain = `এই যে আপু: [ছবি P${belt.id}]`;
  await says('p1', 'Belt er pic den');
  assert.match(replies[0].messages[0].content, /\[ছবি P\d+\]/, 'the model knows how to ask for them');
  assert.deepEqual(sent, ['এই যে আপু', '📷 aa11.jpg', '📷 bb22.jpg']);
}));

test('the product name copied along with the mark is not sent', () => withPhotos(async () => {
  thread('pcopy');
  plain = `আসল ছবির কথা টিমকে জানাচ্ছি।\nস্লিমিং বেল্ট: [ছবি P${belt.id}]`;
  await says('pcopy', 'asol pic den');
  assert.deepEqual(sent, ['আসল ছবির কথা টিমকে জানাচ্ছি।', '📷 aa11.jpg', '📷 bb22.jpg']);
}));

test('one colour asked, one picture sent', () => withPhotos(async () => {
  thread('p2');
  plain = `[ছবি P${belt.id} স্কিন]`;
  await says('p2', 'skin color ta dekhan');
  assert.equal(sent.length, 2);
  assert.ok(sent[0] && !/[[\]]/.test(sent[0]), 'never an empty message or a bare mark');
  assert.equal(sent[1], '📷 bb22.jpg');
}));

test('a web address of a picture becomes the picture, whatever the shop note says', () => withPhotos(async () => {
  thread('p3');
  plain = 'এই ছবিতে দেখতে পারবেন: ' + LINK + ' রং আছে ব্ল্যাক ও স্কিন।';
  await says('p3', 'Pic den ki ki color ace');
  assert.deepEqual(sent, ['এই ছবিতে দেখতে পারবেন। রং আছে ব্ল্যাক ও স্কিন।', '📷 aa11.jpg', '📷 bb22.jpg']);
}));

test('an ordinary answer brings no pictures; a failed one is told to the team', () => withPhotos(async () => {
  thread('p4');
  plain = 'M ও L সাইজ আছে।';
  await says('p4', 'size?');
  assert.deepEqual(sent, ['M ও L সাইজ আছে।']);
  thread('p5');
  photoFails = true; plain = `এই যে। [ছবি P${belt.id}]`;
  await says('p5', 'pic den');
  assert.deepEqual(sent.slice(1), ['এই যে।']);
  assert.match(notes('p5')[0].text, /ছবি/);
}));

test('a product without pictures keeps the shop note\'s address, and shows no mark', async () => {
  db.saveShopSettings({ agent_mode: 'off' });
  thread('p6');
  plain = 'এই যে: ' + LINK + ' [ছবি P1]';
  await says('p6', 'pic den');
  assert.deepEqual(sent, ['এই যে: ' + LINK]);
});

// Tapping Facebook's ready-made questions sends several at once; only the last used to be answered.
const openCount = () => ((replies.at(-1).messages[0].content.match(/\[উত্তর বাকি\][^\d]*(\d+)টা/) || [])[1]);
const fromPage = (conv, text) => storeMessages(PAGE, conv, [{ id: 'p' + ++n, from: { id: PAGE }, message: text, created_time: new Date().toISOString() }], {});

test('"Pp" reaches the model as the price question it is', async () => {
  const GLOSS = ' (মানে: দাম কত?)';
  for (const text of ['Pp', 'pp?', 'P.p', 'Ppp', 'pp plz', 'Belt koto pp', 'পিপি']) {
    assert.ok(spellOut(text).includes(GLOSS), text);
    assert.equal(spellOut(text).replace(GLOSS, ''), text, 'their own words stay');
  }
  for (const mode of ['off', 'live']) {
    db.saveShopSettings({ agent_mode: mode });
    thread('pp' + mode);
    await says('pp' + mode, 'Pp');
    assert.equal(lastTurn(), 'Pp' + GLOSS);
    assert.match(replies.at(-1).messages[0].content, /দাম জানতে চায়/);
    assert.equal(db.getMessages('pp' + mode, 5).find((m) => !m.from_page).text, 'Pp', 'the chat itself is not changed');
  }
  db.saveShopSettings({ agent_mode: 'off' });
});

test('a lone "ok" to what we said is not the end of a sale; our own list is read for them', async () => {
  for (const mode of ['off', 'live']) {
    db.saveShopSettings({ agent_mode: mode });
    const id = 'sh' + mode; const rules = () => replies.at(-1).messages[0].content;
    thread(id);
    await says(id, 'সাইজ কি কি আছে?');
    assert.doesNotMatch(rules(), /ছোট মেসেজের মানে/);
    await says(id, 'ও আচ্ছা');
    assert.match(rules(), /থেমো না/);
  }
  db.saveShopSettings({ agent_mode: 'off' });
});

test('words that only look like it are left alone', () => {
  for (const text of ['apps', 'app', 'happy', 'P10', 'L', 'pp@mail.com', 'www.pp.com', 'আপু']) assert.equal(spellOut(text), text);
});

test('several questions at once: the model is told how many are open', async () => {
  db.saveShopSettings({ agent_mode: 'off' });
  thread('q1');
  storeMessages(PAGE, 'q1', ['বেল্টটি কী কী সাইজে পাওয়া যায়?', 'কতদিন ব্যবহার করতে হবে?', 'ok'].map((message) => ({ id: 'c' + ++n, from: { id: 'u_q1' }, message, created_time: new Date().toISOString() })), {});
  await says('q1', 'প্রতিদিন কত ঘণ্টা ব্যবহার করতে হবে?');
  assert.equal(replies.length, 1);
  assert.equal(openCount(), '3');
  await says('q1', 'ধন্যবাদ, দাম কত?');
  assert.equal(openCount(), undefined, 'one question is just answered');
});

test('the same question sent again is one question', async () => {
  thread('q2');
  storeMessages(PAGE, 'q2', [{ id: 'c' + ++n, from: { id: 'u_q2' }, message: 'সাইজ কি কি?', created_time: new Date().toISOString() }], {});
  await says('q2', 'সাইজ কি কি?');
  assert.equal(openCount(), undefined);
});

test("Facebook's automatic welcome answers nothing, what staff write does", async () => {
  thread('q3');
  storeMessages(PAGE, 'q3', [{ id: 'c' + ++n, from: { id: 'u_q3' }, message: 'সাইজ কি কি?', created_time: new Date().toISOString() }], {});
  fromPage('q3', 'আসসালামু আলাইকুম, Rina!');
  await says('q3', 'কত ঘণ্টা পরব?');
  assert.equal(openCount(), '2');
});

// "আপনার অর্ডারটি এখনো on-hold আছে" reached a customer on 28 December 2026.
test("the CRM's own words for an order never reach the model", async () => {
  db.saveShopSettings({ agent_mode: 'off' });
  for (const [id, stage, expected] of [['s1', 'on-hold', /এখনো কনফার্ম হয়নি/], ['s2', 'agent_review', /প্রতিনিধি জানাবেন/], ['s3', 'in_transit', /কুরিয়ারে/]]) {
    thread(id, { phone: '01712345678' });
    db.setLeadCrmResult(id, { order_id: 'o_' + id, crm_status: stage });
    await says(id, 'আসতে কয়দিন লাগবে?');
    await sleep(REPEAT);
    const prompt = replies.at(-1).messages[0].content;
    assert.match(prompt, expected, stage);
    assert.ok(!prompt.includes(stage), stage);
  }
});

test('"হ" to our question is an answer, "ok" is not', async () => {
  db.saveShopSettings({ agent_mode: 'off' });
  thread('y1', BOUGHT);
  fromPage('y1', 'Hi Rina! Do you have any questions?');
  await says('y1', 'হ');
  await sleep(REPEAT);
  assert.equal(sent.length, 1);
  thread('y2', BOUGHT);
  fromPage('y2', 'আর কিছু জানতে চান?');
  await says('y2', 'ok');
  await sleep(REPEAT);
  thread('y3', BOUGHT);
  fromPage('y3', 'প্রতিনিধি কল করবেন।');
  await says('y3', 'জি');
  await sleep(REPEAT);
  assert.equal(sent.length, 1);
});

// Facebook dates messages by the second, our own by the millisecond: what a customer sends in the
// second we answer looks older than the answer. "এটাতে কাজ হবে তো" got no reply on 29 December 2026.
const crossed = (conv, message) => {
  const ours = db.getMessages(conv, 20).filter((m) => m.from_page).at(-1);
  storeMessages(PAGE, conv, [{ id: 'c' + ++n, from: { id: 'u_' + conv }, message, created_time: ours.created_time.slice(0, 19) + '+0000' }],
    { trackUnread: true, emitEvents: true, lastReadAt: db.getConversation(conv).last_read_at });
};

test('a message sent in the very second we answered is answered too', async () => {
  db.saveShopSettings({ agent_mode: 'off' });
  thread('x1');
  await says('x1', 'এটাই এক নাম্বার তো');
  assert.equal(sent.length, 1);
  crossed('x1', 'এটাতে কাজ হবে তো');
  await sleep(1400);
  assert.equal(sent.length, 2);
  assert.match(lastTurn(), /কাজ হবে তো/);
});

test('and it is not forgotten when the customer goes on writing', async () => {
  db.saveShopSettings({ agent_mode: 'off' });
  thread('x2');
  await says('x2', 'দাম কত');
  crossed('x2', 'ঢাকার বাইরে ডেলিভারি চার্জ কত');
  await says('x2', 'এটা কি পেটের ভুঁড়ি কমায়');
  assert.equal(sent.length, 2);
  assert.equal(openCount(), '2');
  assert.deepEqual(replies.at(-1).messages.slice(-3).map((m) => m.role), ['assistant', 'user', 'user']);
  await says('x2', 'আচ্ছা, রং কি কি');
  assert.equal(openCount(), undefined, 'answered once, not again');
});

test('an old message that only now reaches us starts no answer', async () => {
  db.saveShopSettings({ agent_mode: 'off' });
  thread('x3');
  await says('x3', 'দাম কত');
  storeMessages(PAGE, 'x3', [{ id: 'c' + ++n, from: { id: 'u_x3' }, message: 'হ্যালো', created_time: new Date(Date.now() - 3600_000).toISOString() }],
    { trackUnread: true, emitEvents: true, lastReadAt: db.getConversation('x3').last_read_at });
  await sleep(1400);
  assert.equal(sent.length, 1);
});

test('"নিব না" after giving the number: the team is told, the model knows', async () => {
  db.saveShopSettings({ agent_mode: 'off' });
  thread('r1', { phone: '01712345678' });
  db.setLeadCrmResult('r1', { order_id: 'o_r1', crm_status: 'on-hold' });
  await says('r1', 'বেল নিমু না ভাই');
  await sleep(REPEAT);
  assert.equal(sent.length, 1);
  assert.match(replies.at(-1).messages[0].content, /অর্ডারটা নিতে চাচ্ছেন না/);
  assert.equal(notes('r1').filter((m) => /নিতে চাচ্ছেন না/.test(m.text)).length, 1);
  thread('r2', { phone: '01712345678' });
  db.setLeadCrmResult('r2', { order_id: 'o_r2', crm_status: 'in_transit' });
  await says('r2', 'nibo na');
  await sleep(REPEAT);
  assert.match(replies.at(-1).messages[0].content, /জোর করবে না/, 'on its way: no persuading');
  assert.equal(notes('r2').filter((m) => /নিতে চাচ্ছেন না/.test(m.text)).length, 1);
});
