// Comments under posts: real database, with Facebook and the model faked.
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aroshi-comments-'));
process.env.DB_PATH = path.join(dir, 'inbox.db');
process.env.COMMENT_DELAY_MS = '0';
const PAGE = '900';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const publicReplies = []; const dms = []; const plans = []; const posts = [];
let answers = []; let look = {}; let failCards = false; let failDm = false; let failPublic = false; let slow = 0;
let n = 0;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
globalThis.fetch = async (url, opt = {}) => {
  const u = String(url);
  if (u.includes('api.openai.com')) {
    const body = JSON.parse(opt.body);
    if ('seen' in body.response_format.json_schema.schema.properties) return json({ choices: [{ message: { content: JSON.stringify({ seen: '', written: '', match: 'none', products: [], ...look }) } }] });
    plans.push(body);
    if (slow) await sleep(slow);
    const a = answers.length > 1 ? answers.shift() : answers[0];
    return json({ choices: [{ message: { content: JSON.stringify({ action: 'reply', public_reply: '', products: [], dm: '', ...a }) } }] });
  }
  if (u.includes('fbcdn')) return new Response(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]));
  if (u.includes('/comments?')) {
    if (failPublic) return json({ error: { message: 'no permission' } }, 400);
    publicReplies.push({ to: u.match(/\/([^/]+)\/comments/)[1], text: JSON.parse(opt.body).message });
    return json({ id: 'r' + ++n });
  }
  if (u.includes('/messages?')) {
    const body = JSON.parse(opt.body);
    if (failDm || (failCards && body.message.attachment)) return json({ error: { message: 'refused' } }, 400);
    dms.push(body);
    return json({ recipient_id: 'psid1', message_id: 'dm' + ++n });
  }
  if (u.includes('/conversations?')) {
    const mid = 'dm' + n;
    return json({ data: [{ id: 't_1', updated_time: new Date().toISOString(), unread_count: 0, participants: { data: [{ id: PAGE, name: 'Shop' }, { id: 'psid1', name: 'Rina' }] },
      messages: { data: [{ id: mid, from: { id: PAGE }, message: '', created_time: new Date().toISOString() }] } }] });
  }
  posts.push(u);
  return json({ message: 'নতুন কালেকশন', permalink_url: 'https://facebook.com/p', full_picture: 'https://scontent.fbcdn.net/p.jpg' });
};

const db = await import('../src/db.js');
const { handleFeedChange, planComment, resumeComments, sendComment, setPostProducts } = await import('../src/comments.js');

let belt; let gown;
const comment = (id, text = 'দাম কত?', extra = {}) => ({
  item: 'comment', verb: 'add', comment_id: id, post_id: PAGE + '_1', from: { id: 'fb_' + id, name: 'Rina' }, message: text, created_time: Math.floor(Date.now() / 1000), ...extra,
});
async function arrives(id, text, extra, answer) {
  if (answer) answers = [answer].flat();
  handleFeedChange(PAGE, comment(id, text, extra));
  await sleep(120);
  return db.getComment(id);
}

before(() => {
  db.savePage({ id: PAGE, name: 'Shop', token: 't', active: true });
  db.saveAiSettings({ enabled: true, provider: 'openai', openai_api_key: 'k' });
  db.saveChannelAiConfig({ channel_id: PAGE, enabled: true });
  belt = db.saveProduct({ name: 'স্লিমিং বেল্ট', price: 350 });
  gown = db.saveProduct({ name: 'গাউন', price: 1200 });
  look = { match: 'exact', products: ['P' + belt.id, 'P' + gown.id] };
});
beforeEach(() => {
  for (const l of [publicReplies, dms, plans, posts]) l.length = 0;
  answers = [{}]; failCards = failDm = failPublic = false; slow = 0;
  db.saveShopSettings({ delivery_dhaka: '60', delivery_outside: '120', public_url: 'https://shop.example', comment_mode: 'auto' });
});
after(() => setTimeout(() => process.exit(), 50));

test('off: nothing is stored or sent', async () => {
  db.saveShopSettings({ comment_mode: 'off' });
  assert.equal(await arrives('c0', 'দাম কত?', {}, { public_reply: 'x' }), null);
});

test('auto: price range in public, cards of every product in the inbox', async () => {
  const c = await arrives('c1', 'দাম কত?', {}, { public_reply: '৩৫০৳ থেকে ১২০০৳ আপু', products: ['P' + belt.id, 'P' + gown.id] });
  assert.equal(c.status, 'replied');
  assert.deepEqual(db.getPost(PAGE + '_1').product_ids, [belt.id, gown.id]);
  assert.match(plans[0].messages[0].content, /দামের রেঞ্জ: .*(350|৩৫০).*(1200|১২০০|1,200|১,২০০)/);
  assert.equal(publicReplies.length, 1);
  assert.match(publicReplies[0].text, /^৩৫০৳ থেকে ১২০০৳ আপু\nইনবক্সে/);
  assert.equal(dms[0].recipient.comment_id, 'c1');
  assert.equal(dms[0].message.attachment.payload.elements.length, 2);
  const own = db.getMessages('t_1').filter((m) => m.sender_type === 'bot');
  assert.equal(own.length, 1, 'shown as the bot, so the bot is not paused');
  assert.equal(own[0].attachments[0].cards.length, 2);
});

test('repeated deliveries, own, old, edited and empty comments are left alone', async () => {
  answers = [{ public_reply: 'হ্যাঁ আপু আছে' }];
  await arrives('d1');
  await arrives('d1');
  await arrives('d2', 'x', { from: { id: PAGE } });
  await arrives('d3', 'x', { created_time: Math.floor(Date.now() / 1000) - 86400 });
  await arrives('d4', 'x', { verb: 'edited' });
  await arrives('d5', '');
  assert.deepEqual(publicReplies.map((r) => r.to), ['d1']);
});

test('review: waits for staff, sends their text once', async () => {
  db.saveShopSettings({ comment_mode: 'review' });
  const c = await arrives('e1', 'দাম?', {}, { public_reply: '৩৫০৳ আপু', products: ['P' + belt.id] });
  assert.equal(c.status, 'waiting');
  assert.equal(publicReplies.length + dms.length, 0);
  const both = await Promise.allSettled([sendComment('e1', { public_text: 'নিজের লেখা', by_staff: true }), sendComment('e1')]);
  assert.deepEqual(both.map((r) => r.status), ['fulfilled', 'rejected']);
  assert.equal(publicReplies.length, 1);
  assert.match(publicReplies[0].text, /^নিজের লেখা/);
});

test('a wrong price, an invented discount or a phone number never goes public', async () => {
  for (const [i, bad] of ['দাম ৯৯৯ টাকা', '৫০% ছাড় চলছে', 'কল করুন 01712345678'].entries()) {
    const c = await arrives('f' + i, 'দাম?', {}, { public_reply: bad });
    assert.equal(c.status, 'waiting', bad);
    assert.equal(c.needs_team, 1);
  }
  assert.equal(publicReplies.length, 0);
});

test('no inbox claim when the inbox message failed; text when cards are refused', async () => {
  failDm = true;
  const c = await arrives('g1', 'দাম?', {}, { public_reply: '৩৫০৳ আপু', products: ['P' + belt.id] });
  assert.equal(publicReplies[0].text, '৩৫০৳ আপু');
  assert.match(c.error, /ইনবক্সে যায়নি/);
  failDm = false; failCards = true;
  await arrives('g2', 'দাম?', {}, { public_reply: '৩৫০৳ আপু', products: ['P' + belt.id] });
  assert.match(dms[0].message.text, /স্লিমিং বেল্ট/);
});

test('a failed public reply can be sent again without a second inbox message', async () => {
  failPublic = true;
  const c = await arrives('h1', 'দাম?', {}, { public_reply: '৩৫০৳ আপু', products: ['P' + belt.id] });
  assert.equal(c.status, 'error');
  failPublic = false;
  await sendComment('h1');
  assert.equal(dms.length, 1);
  assert.equal(publicReplies.length, 1);
});

test('one person: one inbox message and at most three public replies per post', async () => {
  const from = { from: { id: 'same', name: 'Rina' } };
  for (let i = 0; i < 5; i++) await arrives('i' + i, 'দাম?', from, { public_reply: '৩৫০৳ আপু', products: ['P' + belt.id] });
  assert.equal(dms.length, 1);
  assert.equal(publicReplies.length, 3);
});

test('complaints are flagged for the team; tags are ignored', async () => {
  const c = await arrives('j1', 'পণ্য পাইনি এখনো', {}, { action: 'team', public_reply: 'দুঃখিত আপু, ইনবক্সে জানান, টিম দেখছে', products: ['P' + belt.id] });
  assert.equal(c.needs_team, 1);
  assert.equal(dms.length, 0);
  assert.equal((await arrives('j2', '@Mita', {}, { action: 'ignore' })).status, 'ignored');
});

test('a comment deleted while the answer is written gets no reply', async () => {
  slow = 100;
  answers = [{ public_reply: 'আছে আপু' }];
  handleFeedChange(PAGE, comment('k1'));
  await sleep(50);
  handleFeedChange(PAGE, { ...comment('k1'), verb: 'remove' });
  await sleep(200);
  assert.equal(db.getComment('k1').status, 'removed');
  assert.equal(publicReplies.length, 0);
});

test('AI switched off for the page: drafted, not sent', async () => {
  db.saveChannelAiConfig({ channel_id: PAGE, enabled: false });
  const c = await arrives('l1', 'দাম?', {}, { public_reply: '৩৫০৳ আপু' });
  db.saveChannelAiConfig({ channel_id: PAGE, enabled: true });
  assert.equal(c.status, 'waiting');
  assert.equal(publicReplies.length, 0);
});

test("staff's choice of products is kept and used for waiting comments", async () => {
  db.saveShopSettings({ comment_mode: 'review' });
  await arrives('m1', 'দাম?', {}, { public_reply: '৩৫০৳ থেকে ১২০০৳ আপু' });
  answers = [{ public_reply: '১২০০৳ আপু' }];
  setPostProducts(PAGE + '_1', [gown.id]);
  await sleep(150);
  assert.equal(db.getComment('m1').public_text, '১২০০৳ আপু');
  await arrives('m2');
  assert.deepEqual(db.getPost(PAGE + '_1').product_ids, [gown.id]);
  assert.equal(posts.length, 0);
});

test('after a restart a half-sent comment is shown to staff, not sent again', async () => {
  db.addComment({ id: 'n1', page_id: PAGE, post_id: PAGE + '_1', user_id: 'z', user_name: 'Z', text: 'দাম?', created_time: new Date().toISOString() });
  db.updateComment('n1', { public_text: 'x', status: 'sending' });
  resumeComments();
  await sleep(80);
  assert.equal(db.getComment('n1').status, 'error');
  assert.equal(publicReplies.length, 0);
});

test('the simulator plans an answer and sends nothing', async () => {
  answers = [{ public_reply: '১২০০৳ আপু', products: ['P' + gown.id] }];
  const plan = await planComment({ text: 'দাম?', postText: 'গাউন', postProductIds: [gown.id], pageId: PAGE });
  assert.deepEqual(plan.products.map((p) => p.id), [gown.id]);
  assert.equal(publicReplies.length + dms.length, 0);
});
