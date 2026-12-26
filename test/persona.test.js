// How রোকসানা addresses people: by a clear name only, once only, never by guesswork.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aroshi-persona-'));
process.env.DB_PATH = path.join(dir, 'inbox.db');
process.env.TYPING_MS_PER_CHAR = '0';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HONORIFIC = /আপু|ভাইয়া|স্যার|ম্যাম/;

const sent = []; const prompts = []; let reply = ''; let n = 0;
globalThis.fetch = async (url, opt = {}) => {
  const body = JSON.parse(opt.body || '{}');
  if (String(url).includes('api.openai.com')) {
    prompts.push(body.messages[0].content);
    return new Response(JSON.stringify({ choices: [{ message: { content: reply } }] }));
  }
  if (body.message) sent.push(body.message.text);
  return new Response(JSON.stringify({ message_id: 'm' + ++n }));
};
const db = await import('../src/db.js');
const { addressOnce, firstName, withoutAddress } = await import('../src/persona.js');
const { storeMessages } = await import('../src/poller.js');
const { decideFollowup } = await import('../src/crm.js');
const { nudgeText } = await import('../src/nudger.js');
await import('../src/ai.js');

before(() => {
  db.savePage({ id: 'pg', name: 'Unique Sunnah Shop - ইউনিক সুন্নাহ সপ', token: 't', active: true });
  db.saveAiSettings({ enabled: true, provider: 'openai', openai_api_key: 'k', system_prompt: '১ পিস ৩৫০৳', reply_delay_new: 1, reply_delay_low: 5 });
  db.saveChannelAiConfig({ channel_id: 'pg', enabled: true });
});
after(() => setTimeout(() => process.exit(), 50));

async function says(conv, text, answer) {
  reply = answer;
  if (!db.getConversation(conv)) {
    db.upsertConversation({ id: conv, page_id: 'pg', customer_id: 'u' + conv, customer_name: 'Rina Akter' });
    db.upsertLead({ conversation_id: conv, page_id: 'pg', customer_id: 'u' + conv });
  }
  const from = sent.length;
  storeMessages('pg', conv, [{ id: 'c' + ++n, from: { id: 'u' + conv }, message: text, created_time: new Date().toISOString() }], { trackUnread: true, emitEvents: true });
  await sleep(1300);
  return sent.slice(from);
}

test('taking an honorific out leaves a natural sentence', () => {
  assert.equal(withoutAddress('জি আপু, আছে 🙂'), 'জি, আছে 🙂');
  assert.equal(withoutAddress('আপু, কোন সাইজ লাগবে?'), 'কোন সাইজ লাগবে?');
  assert.equal(withoutAddress('ধন্যবাদ ভাইয়া!'), 'ধন্যবাদ!');
  assert.equal(withoutAddress('আচ্ছা আপু\nঠিকানাটা দিন স্যার।'), 'আচ্ছা\nঠিকানাটা দিন।');
  assert.equal(withoutAddress('আপনার আপু পরতে পারবেন, আপুর মাপটা দিন'), 'আপনার আপু পরতে পারবেন, আপুর মাপটা দিন');
});

test('an honorific is used once in a chat', () => {
  assert.equal(addressOnce('জি আপু আছে', ['কিছু না']), 'জি আপু আছে');
  assert.equal(addressOnce('জি আপু আছে', ['আসসালামু আলাইকুম আপু']), 'জি আছে');
  assert.equal(addressOnce('জি আপু আছে আপু', []), 'জি আপু আছে', 'and only once inside one message');
});

test('the classic bot is রোকসানা from this page, and does not repeat আপু', async () => {
  assert.deepEqual(await says('a', 'দাম কত?', 'জি আপু, ১ পিস ৩৫০৳'), ['জি আপু, ১ পিস ৩৫০৳']);
  assert.match(prompts.at(-1), /রোকসানা/);
  assert.match(prompts.at(-1), /Unique Sunnah Shop/);
  assert.doesNotMatch(prompts.at(-1), /Aroshi Shop/);
  assert.deepEqual(await says('a', 'কালো রঙ আছে?', 'কালোটা আছে আপু'), ['কালোটা আছে']);
});

test('fixed messages never guess an honorific', () => {
  const ev = (event, data) => decideFollowup({ event, data, order: { contactRef: '1' } }).message;
  for (const m of [
    ev('order.note_changed', { to: 'কল ধরে না' }), ev('order.status_changed', { to: 'confirmed' }),
    ...['delivered', 'shipped', 'assigned_for_delivery'].map((phase) => ev('order.courier_updated', { phase })),
  ]) { assert.ok(m); assert.doesNotMatch(m, HONORIFIC); }
});

test('the first answer after a price it cannot confirm has no honorific either', async () => {
  const out = await says('b', '৪ পিস কত?', '৪ পিস ৯৯৯ টাকা');
  assert.equal(out.length, 1);
  assert.doesNotMatch(out[0], HONORIFIC);
});

test('a follow-up greets by name, or by nothing at all', () => {
  assert.equal(nudgeText('হ্যালো {g} 🙂 কিছু জানতে চান?', 'Rina Akter'), 'হ্যালো Rina 🙂 কিছু জানতে চান?');
  assert.equal(nudgeText('{g}, কিছু জানতে চান?', 'Unknown'), 'কিছু জানতে চান?');
  assert.equal(nudgeText('হ্যালো {g} 🙂 কিছু জানতে চান?', ''), 'হ্যালো 🙂 কিছু জানতে চান?');
});

test('names that start with মোঃ or মোছাঃ are called by the real name', () => {
  for (const [full, name] of [['Md Rahim', 'Rahim'], ['Md. Rahim Uddin', 'Rahim'], ['মোঃ করিম', 'করিম'], ['মো: করিম', 'করিম'], ['মোছাঃ সালমা', 'সালমা'], ['Mst. Salma', 'Salma'], ['Mohammad Ali', 'Ali'], ['Rina Akter', 'Rina'], ['Md', '']]) {
    assert.equal(firstName(full), name, full);
  }
});

test('ভাই, English spellings and "আপু/ভাইয়া" are honorifics too', () => {
  assert.equal(withoutAddress('জি ভাই, আছে'), 'জি, আছে');
  assert.equal(withoutAddress('ji apu, ache'), 'ji, ache');
  assert.equal(withoutAddress('ache bhaiya'), 'ache');
  assert.equal(withoutAddress('আসসালামু আলাইকুম আপু/ভাইয়া, কেমন আছেন?'), 'আসসালামু আলাইকুম, কেমন আছেন?');
  assert.equal(withoutAddress('আপনার ভাই পরতে পারবেন, apnar bhai er size?'), 'আপনার ভাই পরতে পারবেন, apnar bhai er size?');
});

test('the classic bot uses no honorific when the name is not known', async () => {
  db.upsertConversation({ id: 'c', page_id: 'pg', customer_id: 'uc', customer_name: 'Unknown' });
  db.upsertLead({ conversation_id: 'c', page_id: 'pg', customer_id: 'uc' });
  assert.deepEqual(await says('c', 'দাম কত?', 'জি আপু, ১ পিস ৩৫০৳'), ['জি, ১ পিস ৩৫০৳']);
});

test('an honorific is not repeated later in a long chat', async () => {
  await says('d', 'দাম কত?', 'জি আপু, ১ পিস ৩৫০৳');
  for (let i = 0; i < 45; i++) db.insertMessageIfNew({ mid: 'old' + i, conversation_id: 'd', page_id: 'pg', from_page: i % 2, text: 'কথা ' + i, created_time: new Date(Date.now() + i).toISOString() });
  await sleep(60);
  assert.deepEqual(await says('d', 'লাল আছে?', 'লালটা আছে আপু'), ['লালটা আছে']);
});
