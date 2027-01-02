// The address, colour, size and quantity a customer types in the chat end up in the order and the CRM.
// Real server code and database; the CRM, Facebook and the model are faked.
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aroshi-details-'));
Object.assign(process.env, { DB_PATH: path.join(dir, 'inbox.db'), DETAILS_DELAY_MS: '60' });
const PAGE = '77';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const crm = []; const asked = []; const sent = [];
let found = {}; let down = false; let slow = 0; let n = 0;
const json = (b, status = 200) => new Response(JSON.stringify(b), { status });
globalThis.fetch = async (url, opt = {}) => {
  const body = JSON.parse(opt.body || '{}');
  if (String(url).includes('api.openai.com')) {
    asked.push(body.messages.map((m) => m.content).join('\n'));
    if (slow) await sleep(slow);
    if (down) return json({ error: { message: 'down' } }, 500);
    return json({ choices: [{ message: { content: JSON.stringify({ name: '', address: '', color: '', size: '', waist: '', weight: '', qty: 0, wish: '', ...found }) } }] });
  }
  if (String(url).includes('safecommerce')) { crm.push(body); return json({ ok: true, orderId: body.orderId || 'sc' + ++n, amount: 350 }); }
  sent.push(body);
  return json({ message_id: 'm' + ++n });
};

const db = await import('../src/db.js');
const { storeMessages } = await import('../src/poller.js');
const { handleSafeCommerceEvent } = await import('../src/crm.js');
const { retryDetails } = await import('../src/details.js');

before(() => {
  db.savePage({ id: PAGE, name: 'Aroshi Shop', token: 't', active: true });
  db.saveAiSettings({ enabled: false, provider: 'openai', openai_api_key: 'k' }); // works while the bot is off
  db.saveCrmSettings({ enabled: true, auto_create: true, api_url: 'https://safecommerce.test/o', api_key: 'k', unit_price: 350, qty_prices: '2=600' });
  db.saveProduct({ name: 'স্লিমিং বেল্ট', code: 'beltv1', price: 350, qty_prices: '2=600', sizes: 'M, L, XL', colors: 'স্কিন, ব্ল্যাক' });
});
beforeEach(() => { found = {}; down = false; slow = 0; for (const l of [crm, asked, sent]) l.length = 0; });
after(() => setTimeout(() => process.exit(), 50));

const phones = { n: 0 };
const newPhone = () => '0191' + String(1000000 + ++phones.n);
const lead = (id) => db.getLeadByConversation(id);
const notes = (id) => db.getMessages(id, 30).filter((m) => m.from_page && m.sender_type === 'system').map((m) => m.text);
async function says(id, text, at = Date.now(), wait = 200) {
  storeMessages(PAGE, id, [{ id: 'c' + ++n, from: { id: 'u_' + id }, message: text, created_time: new Date(at).toISOString() }], {});
  await sleep(wait);
}
async function ordered(id) { // a chat whose number is already in the CRM
  db.upsertConversation({ id, page_id: PAGE, customer_id: 'u_' + id, customer_name: 'Rina Akter', last_message_text: '' });
  db.upsertLead({ conversation_id: id, page_id: PAGE, customer_id: 'u_' + id, customer_name: 'Rina Akter' });
  const phone = newPhone();
  await says(id, phone);
  crm.length = 0; asked.length = 0;
  return lead(id).order_id;
}

test('an address typed after the number goes into the order and the CRM', async () => {
  const id = await ordered('a');
  found = { address: 'কুষ্টিয়া আলামপুর বাজার' };
  await says('a', 'কুষ্টিয়া আলামপুর বাজার');
  assert.equal(lead('a').address, 'কুষ্টিয়া আলামপুর বাজার');
  assert.deepEqual(crm, [{ orderId: id, address: 'কুষ্টিয়া আলামপুর বাজার' }]);
  assert.equal(sent.length, 0, 'the customer hears nothing of it');
});

test('colour, size and pieces too, with the price for two', async () => {
  await ordered('b');
  found = { color: 'স্কিন', size: 'L', qty: 2 };
  await says('b', 'স্কিন কালার, L সাইজ, দুইটা দিবেন');
  assert.equal(lead('b').color, 'স্কিন');
  assert.equal(lead('b').size, 'L');
  assert.equal(lead('b').qty, 2);
  assert.equal(crm[0].items[0].qty, 2);
  assert.equal(crm[0].items[0].unitPrice, 300);
});

test('two pieces in two sizes or colours keep both', async () => {
  await ordered('b3');
  found = { size: 'M', qty: 2 };
  await says('b3', 'দুই পিস লাগবে এক পিস এম');
  found = { size: 'M, L', color: '1 ব্ল্যাক + 1 স্কিন', qty: 2 };
  await says('b3', 'একটা L আর একটা M দিয়ে দেন, একটা ব্ল্যাক একটা স্কিন');
  assert.equal(lead('b3').size, 'M, L');
  assert.equal(lead('b3').color, 'ব্ল্যাক, স্কিন');
  assert.equal(crm.at(-1).size, 'M, L');
});

test('a waist or a weight is kept where the size goes, until a size is chosen', async () => {
  await ordered('b2');
  found = { waist: '36', weight: '72 kg' };
  await says('b2', '72 kg komor 36');
  assert.equal(lead('b2').size, 'কোমর 36, ওজন 72 kg');
  found = { waist: '36', weight: '৭০ এর মতো হবে হয় তো' };
  await says('b2', 'ওজন ৭০ এর মতো হবে হয় তো');
  assert.equal(lead('b2').size, 'কোমর 36, ওজন ৭০', 'the measure alone, not the talk around it');
  found = { waist: '36', weight: '72 kg', size: 'XL' };
  await says('b2', 'XL দেন');
  assert.equal(lead('b2').size, 'XL');
});

test('what was written before the number counts, and several messages are read together', async () => {
  db.upsertConversation({ id: 'c', page_id: PAGE, customer_id: 'u_c', customer_name: 'Rina', last_message_text: '' });
  db.upsertLead({ conversation_id: 'c', page_id: PAGE, customer_id: 'u_c' });
  await says('c', 'ঠিকানা বগুড়া সদর');
  assert.equal(asked.length, 0, 'no number yet: nothing to fill in');
  found = { address: 'বগুড়া সদর, সাতমাথা' };
  await says('c', newPhone(), Date.now(), 10);
  await says('c', 'সাতমাথা');
  assert.equal(asked.length, 1);
  assert.match(asked[0], /বগুড়া সদর/);
  assert.equal(lead('c').address, 'বগুড়া সদর, সাতমাথা');
});

test('nothing the customer did not write is believed', async () => {
  await ordered('d');
  found = { address: 'মিরপুর ১০, ঢাকা', color: 'লাল', size: 'S', qty: 3 };
  await says('d', 'মিরপুর এ থাকি');
  const l = lead('d');
  assert.deepEqual([l.address || '', l.color || '', l.size || '', l.qty], ['', '', '', 1]);
  assert.equal(crm.length, 0);
});

test('what staff wrote stays; what the customer corrects changes', async () => {
  await ordered('e');
  found = { address: 'মিরপুর ১০' };
  await says('e', 'মিরপুর ১০');
  found = { address: 'মিরপুর ১১' };
  await says('e', 'না, মিরপুর ১১');
  assert.equal(lead('e').address, 'মিরপুর ১১');
  db.updateLead(lead('e').id, { address: 'বাসা ৫, রোড ২, মিরপুর ১১', qty: 2 });
  found = { address: 'মিরপুর ১২', qty: 1 };
  await says('e', 'মিরপুর ১২, ১ পিস');
  assert.equal(lead('e').address, 'বাসা ৫, রোড ২, মিরপুর ১১');
  assert.equal(lead('e').qty, 2);
  assert.match(notes('e')[0], /মিরপুর ১২/, 'staff are told instead');
  await says('e', 'আচ্ছা মিরপুর ১২ কিন্তু');
  assert.equal(notes('e').length, 1, 'once');
});

test('a confirmed order is not touched, the team is told; a delivered one is left alone', async () => {
  const id = await ordered('f');
  await handleSafeCommerceEvent({ event: 'order.status_changed', orderId: id, at: new Date().toISOString(), order: { id }, data: { to: 'confirmed' } });
  found = { address: 'গাজীপুর চৌরাস্তা' };
  await says('f', 'গাজীপুর চৌরাস্তা পাঠান');
  assert.equal(lead('f').address || '', '');
  assert.equal(crm.length, 0);
  assert.match(notes('f')[0], /গাজীপুর চৌরাস্তা/);
  await handleSafeCommerceEvent({ event: 'order.courier_updated', orderId: id, at: new Date().toISOString(), order: { id }, data: { phase: 'delivered' } });
  asked.length = 0;
  await says('f', 'গাজীপুর থেকে বলছি');
  assert.equal(asked.length, 0);
});

test('while the CRM sends us no news, an older order may have been filled in there: the team is told', async () => {
  await ordered('g');
  db.default.prepare('UPDATE crm_settings SET sc_last_event_at = NULL').run();
  db.default.prepare("UPDATE leads SET crm_synced_at = ? WHERE conversation_id = 'g'").run(new Date(Date.now() - 4 * 3600_000).toISOString());
  found = { address: 'সাভার বাজার' };
  await says('g', 'সাভার বাজার');
  assert.equal(crm.length, 0);
  assert.match(notes('g')[0], /সাভার বাজার/);
});

test('small talk and old messages cost nothing; a failed reading is tried again', async () => {
  await ordered('h');
  await says('h', 'ok');
  await says('h', '👍');
  await says('h', 'সাভার বাজার', Date.now() - 30 * 3600_000);
  assert.equal(asked.length, 0);
  down = true;
  await says('h', 'সাভার বাজার');
  assert.equal(asked.length, 1);
  down = false; found = { address: 'সাভার বাজার' };
  db.default.prepare("UPDATE leads SET details_due = ? WHERE conversation_id = 'h'").run(new Date(Date.now() - 1000).toISOString());
  await retryDetails();
  await sleep(60);
  assert.equal(lead('h').address, 'সাভার বাজার');
});

const newChat = (id) => {
  db.upsertConversation({ id, page_id: PAGE, customer_id: 'u_' + id, customer_name: 'Karim Mia', last_message_text: '' });
  db.upsertLead({ conversation_id: id, page_id: PAGE, customer_id: 'u_' + id, customer_name: 'Karim Mia' });
};

test('name, address and number in one message: the order is complete from the start', async () => {
  newChat('k');
  found = { name: 'salma', address: 'notunpara munshi para, sherpur, bogura' };
  await says('k', `nam: salma Thana:sherpur Jela: bogura Thikana:notunpara munshi para Namber:${newPhone()}`);
  assert.equal(crm.length, 1, 'one order, no correction after it');
  assert.equal(crm[0].customerName, 'salma', 'the name for the parcel, not the one on Facebook');
  assert.equal(crm[0].address, 'notunpara munshi para, sherpur, bogura');
  assert.match(crm[0].note, /Aroshi Shop/);
  assert.doesNotMatch(crm[0].note, /বাকি|লিখেছেন|Thikana/);
  assert.equal(asked.length, 1, 'read once');
  assert.equal(db.getConversation('k').customer_name, 'Karim Mia');
});

test('a wish for the caller stays in the note', async () => {
  newChat('k2');
  found = { address: 'সাভার বাজার', wish: 'বিকালে কল দিবেন' };
  await says('k2', `সাভার বাজার, বিকালে কল দিবেন ${newPhone()}`);
  assert.match(crm[0].note, /বিকালে কল দিবেন/);
});

test('when it cannot be read, the order still goes, with the words in the note', async () => {
  newChat('k3');
  down = true;
  await says('k3', `সাভার বাজার ${newPhone()}`);
  assert.equal(crm.length, 1);
  assert.match(crm[0].note, /সাভার বাজার/);
  assert.ok(lead('k3').details_due, 'and it is tried again');
});

test('a piece sent while the first message is being read is not missed', async () => {
  newChat('k4');
  slow = 80; found = { address: 'বগুড়া সদর' };
  await says('k4', `বগুড়া সদর ${newPhone()}`, Date.now(), 20);
  found = { address: 'সাতমাথা, বগুড়া সদর' };
  await says('k4', 'সাতমাথা', Date.now() + 5, 500);
  assert.equal(lead('k4').address, 'সাতমাথা, বগুড়া সদর');
  assert.equal(crm.filter((o) => !o.orderId).length, 1);
  assert.equal(crm.at(-1).address, 'সাতমাথা, বগুড়া সদর');
});

test('the same address in other commas or order is no news', async () => {
  const id = await ordered('k5');
  found = { address: 'sherpur, bogura, munshi para' };
  await says('k5', 'sherpur bogura munshi para');
  await handleSafeCommerceEvent({ event: 'order.status_changed', orderId: id, at: new Date().toISOString(), order: { id }, data: { to: 'confirmed' } });
  found = { name: 'salma', address: 'munshi para sherpur bogura', qty: 2 };
  await says('k5', 'salma, 2 ta niben');
  assert.equal(notes('k5').length, 1);
  assert.match(notes('k5')[0], /পিস: 2/);
  assert.doesNotMatch(notes('k5')[0], /ঠিকানা:|নাম:/);
});

test('a correction still gets in after the same address was read with other commas', async () => {
  await ordered('k7');
  found = { address: 'মিরপুর ১০, ঢাকা' };
  await says('k7', 'মিরপুর ১০ ঢাকা');
  found = { address: 'মিরপুর ১০ ঢাকা' };
  await says('k7', 'তাড়াতাড়ি দিয়েন');
  found = { address: 'মিরপুর ১১, ঢাকা' };
  await says('k7', 'না, মিরপুর ১১');
  assert.equal(lead('k7').address, 'মিরপুর ১১, ঢাকা');
  assert.equal(notes('k7').length, 0);
});

test('a name staff wrote stays, and a name nobody wrote is not believed', async () => {
  await ordered('k6');
  found = { name: 'Salma' };
  await says('k6', 'দাম কত ভাই');
  assert.equal(lead('k6').customer_name, 'Rina Akter');
  db.updateLead(lead('k6').id, { customer_name: 'রিনা আক্তার (বড়)' });
  found = { name: 'রিনা' };
  await says('k6', 'আমার নাম রিনা');
  assert.equal(lead('k6').customer_name, 'রিনা আক্তার (বড়)');
});
