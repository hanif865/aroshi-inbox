// A phone number goes to the CRM the moment it is typed. Real server and database; the CRM and Facebook faked.
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aroshi-crm-'));
Object.assign(process.env, { DB_PATH: path.join(dir, 'inbox.db'), PORT: '0', POLLER_ENABLED: 'false', ADMIN_PASSWORD: 'x' });
const PAGE = '77';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const realFetch = globalThis.fetch;
const crm = []; const sent = [];
let answer = null; let slow = 0; let n = 0;
const json = (b, status = 200) => new Response(JSON.stringify(b), { status });
globalThis.fetch = async (url, opt = {}) => {
  if (String(url).startsWith('http://127.0.0.1')) return realFetch(url, opt);
  const body = JSON.parse(opt.body || '{}');
  if (String(url).includes('safecommerce')) {
    crm.push(body);
    if (slow) await sleep(slow);
    if (answer) return answer(body);
    return json({ ok: true, orderId: body.orderId || 'sc' + ++n, amount: 350, status: 'pending' });
  }
  sent.push(body);
  return json({ message_id: 'm' + ++n });
};

const { server } = await import('../src/server.js');
const db = await import('../src/db.js');
const { storeMessages } = await import('../src/poller.js');
const { handleSafeCommerceEvent, retryDueLeads, syncLeadToCrm } = await import('../src/crm.js');
const { classifyConversation } = await import('../src/signals.js');
let base; let cookie;

before(async () => {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
  const r = await realFetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'x' }) });
  cookie = r.headers.get('set-cookie').split(';')[0];
  db.savePage({ id: PAGE, name: 'Aroshi Shop', token: 't', active: true });
  db.saveCrmSettings({ enabled: true, auto_create: true, api_url: 'https://safecommerce.test/o', api_key: 'k' });
});
beforeEach(() => {
  for (const l of db.getLeads()) if (l.order_id) db.updateLead(l.id, { status: 'done' }); // each test starts with no running order
  crm.length = 0; sent.length = 0; answer = null; slow = 0; });
after(() => setTimeout(() => process.exit(), 50));

function thread(id, extra = {}) {
  const c = { id, page_id: PAGE, customer_id: 'u_' + id, customer_name: 'Rina Akter', last_message_text: '', ...extra };
  db.upsertConversation(c);
  db.upsertLead({ conversation_id: id, page_id: PAGE, customer_id: c.customer_id, customer_name: c.customer_name });
}
async function says(id, text, at = Date.now()) {
  storeMessages(PAGE, id, [{ id: 'c' + ++n, from: { id: 'u_' + id }, message: text, created_time: new Date(at).toISOString() }], {});
  await sleep(40);
}
const lead = (id) => db.getLeadByConversation(id);
const edit = async (id, fields) => {
  const r = await realFetch(base + '/api/leads/' + lead(id).id, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(fields) });
  assert.equal(r.status, 200);
  await sleep(40);
};
const later = (id) => db.setLeadCrmState(id, { crm_due: new Date(Date.now() - 1000).toISOString() });

test('a typed number reaches the CRM at once, without an address', async () => {
  thread('a');
  await says('a', 'দাম কত?');
  assert.equal(crm.length, 0);
  await says('a', '০১৭১২-৩৪৫৬৭৮');
  assert.equal(crm.length, 1);
  assert.equal(crm[0].phone, '01712345678');
  assert.equal(crm[0].customerName, 'Rina Akter');
  assert.match(crm[0].note, /Aroshi Shop/);
  assert.doesNotMatch(crm[0].note, /বাকি/, 'the address may come a minute later, and the note would still say it is missing');
  assert.match(lead('a').order_id, /^sc/);
});

test('what the customer wrote around the number goes along in the note', async () => {
  thread('a2');
  await says('a2', 'রিনা, মিরপুর ১০ ঢাকা 01712345678');
  assert.match(crm[0].note, /মিরপুর ১০ ঢাকা/);
});

test('a place whose letters all carry vowel signs is not lost from the note', async () => {
  thread('a3');
  await says('a3', '01712345679 সাভার বাজার');
  assert.match(crm[0].note, /সাভার বাজার/);
});

test('the same customer never becomes two orders', async () => {
  thread('b');
  slow = 80;
  await says('b', '01712345678');
  await says('b', '01712345678 এই নম্বর');
  await sleep(250);
  await says('b', '01712345678');
  assert.equal(crm.filter((o) => !o.orderId).length, 1);
});

test('an address written later updates that order, and only that field', async () => {
  thread('c');
  await says('c', '01712345678');
  const { order_id } = lead('c');
  await edit('c', { customer_name: 'Rina Akter', phone: '01712345678', address: 'মিরপুর ১০, ঢাকা', qty: 1, size: '', note: '', status: 'new' });
  assert.equal(crm.length, 2);
  assert.deepEqual(crm[1], { orderId: order_id, address: 'মিরপুর ১০, ঢাকা' }, 'what staff changed in the CRM is not overwritten');
  await edit('c', { status: 'contacted' });
  assert.equal(crm.length, 2, 'nothing the CRM needs has changed');
  await edit('c', { qty: 2, size: 'L' });
  assert.equal(crm[2].size, 'L');
  assert.equal(crm[2].items[0].qty, 2);
  assert.equal(lead('c').order_id, order_id);
});

test('an order the CRM no longer lets us change is not made again', async () => {
  thread('d');
  await says('d', '01712345678');
  answer = () => json({ error: 'not editable' }, 409);
  await edit('d', { address: 'সাভার' });
  assert.equal(crm.length, 2);
  assert.match(lead('d').crm_error, /CRM/);
  later('d'); answer = null; await retryDueLeads();
  assert.equal(crm.filter((o) => !o.orderId).length, 1);
});

test('numbers given before today stay out', async () => {
  thread('e');
  await says('e', '01712345678', Date.now() - 3 * 24 * 3600_000);
  assert.equal(lead('e').phone, '01712345678');
  await edit('e', { status: 'contacted' });
  await retryDueLeads();
  assert.equal(crm.length, 0);
});

test('while the CRM is down the number waits, and goes once it is back', async () => {
  thread('f');
  answer = () => json({ error: 'down' }, 503);
  await says('f', '01712345678');
  assert.equal(lead('f').order_id, null);
  assert.ok(lead('f').crm_due > new Date().toISOString());
  await retryDueLeads();
  assert.equal(crm.length, 1, 'not before its time');
  answer = () => { throw new Error('fetch failed'); };
  later('f'); await retryDueLeads();
  assert.equal(lead('f').crm_tries, 2);
  answer = null;
  later('f'); await retryDueLeads();
  assert.match(lead('f').order_id, /^sc/);
  assert.equal(lead('f').crm_due, null);
  assert.equal(lead('f').crm_error, null);
  await retryDueLeads();
  assert.equal(crm.length, 3);
});

test('a refusal is shown to staff, not repeated for ever', async () => {
  thread('g');
  answer = () => json({ error: 'bad phone' }, 400);
  await says('g', '01712345678');
  assert.equal(lead('g').crm_due, null);
  assert.match(lead('g').crm_error, /bad phone/);
});

test('switched off, or a test chat: nothing is sent', async () => {
  thread('h'); thread('h2');
  db.saveCrmSettings({ auto_create: false });
  await says('h', '01712345678');
  db.saveCrmSettings({ auto_create: true });
  db.setConversationTest('h2', true);
  await says('h2', '01712345678');
  await retryDueLeads();
  assert.equal(crm.length, 0);
});

test('a number alone is not an order: the bot keeps selling and no automatic message goes out', async () => {
  thread('i');
  await says('i', '01712345678');
  assert.equal(crm[0].contactRef, undefined, 'the CRM is not told whom to message');
  assert.equal(classifyConversation(db.getConversation('i'), lead('i'), [{ from_page: 0, text: 'সাইজ?' }]).hasRecord, false);
  const r = await handleSafeCommerceEvent({ event: 'order.status_changed', orderId: lead('i').order_id, data: { to: 'confirmed' }, order: {} });
  assert.ok(!r.sent);
  assert.equal(sent.length, 0);
  assert.equal(lead('i').crm_status, 'confirmed', 'where the order is, is still kept');
});

const item = { product_id: 9, name: 'আবায়া', code: 'aba', price: 1500, qty: 2, size: '54', color: 'কালো' };
const order = { items: [item], name: 'রিনা', phone: '01712345678', address: 'মিরপুর', zone: 'dhaka', note: '' };
const confirm = (id) => { db.saveOpenOrder(id, order); db.confirmOpenOrder(id, { delivery: 60, total: 3060, lead_note: 'বট অর্ডার' }); return syncLeadToCrm(id, { final: true }); };

test('confirming in the chat completes the order the number started', async () => {
  thread('j');
  await says('j', '01712345678');
  const { order_id } = lead('j');
  await confirm('j');
  assert.equal(crm.length, 2);
  assert.equal(crm[1].orderId, order_id);
  assert.deepEqual(crm[1].items, [{ code: 'aba', name: 'আবায়া', unitPrice: 1500, qty: 2 }]);
  assert.equal(crm[1].contactRef, 'u_j');
  assert.equal(lead('j').crm_early, 0);
  await confirm('j');
  assert.equal(crm[2].orderId, undefined, 'the next purchase is an order of its own');
  assert.notEqual(lead('j').order_id, order_id);
});

test('confirming while the number is still on its way, or after the CRM closed that order', async () => {
  thread('k'); slow = 80;
  storeMessages(PAGE, 'k', [{ id: 'c' + ++n, from: { id: 'u_k' }, message: '01712345678', created_time: new Date().toISOString() }], {});
  await confirm('k');
  assert.equal(crm.length, 2);
  assert.equal(crm[1].orderId, lead('k').order_id);
  assert.equal(lead('k').crm_early, 0);

  slow = 0; crm.length = 0; thread('l');
  await says('l', '01812345678');
  const first = lead('l').order_id;
  answer = (b) => (b.orderId ? json({ error: 'not editable' }, 409) : json({ ok: true, orderId: 'new1' }));
  await confirm('l');
  assert.equal(lead('l').order_id, 'new1');
  assert.equal(db.getLeadByOrderId(first).conversation_id, 'l');
});

// ---- the same number, and news from the CRM ----
const secret = () => db.getCrmSettingsRaw().sc_webhook_secret;
const phones = { n: 1 };
const newPhone = () => '0181' + String(1000000 + phones.n++);
async function event(orderId, type, data, extra = {}, key = secret()) {
  const body = JSON.stringify({ event: type, orderId, at: new Date().toISOString(), order: { id: orderId }, data, ...extra });
  const r = await realFetch(base + '/api/webhook/safecommerce', {
    method: 'POST', body, headers: { 'Content-Type': 'application/json', 'X-Event': type, 'X-Signature': 'sha256=' + crypto.createHmac('sha256', key).update(body).digest('hex') },
  });
  await sleep(40);
  return r.status;
}

test('the same number from another chat joins the running order', async () => {
  const p = newPhone();
  thread('m1'); thread('m2', { customer_name: 'Rina 2' });
  await says('m1', p);
  await says('m2', p);
  assert.equal(crm.length, 1, 'no second order, and nothing to tell the CRM');
  assert.equal(lead('m2').order_id, lead('m1').order_id);
  assert.equal(lead('m2').crm_due, null);
  await edit('m2', { address: 'উত্তরা' });
  assert.deepEqual(crm[1], { orderId: lead('m1').order_id, address: 'উত্তরা' });
});

test('two chats typing the same number at the same moment make one order', async () => {
  const p = newPhone();
  thread('m3'); thread('m4'); slow = 60;
  await Promise.all([says('m3', p), says('m4', p)]);
  await sleep(200);
  assert.equal(crm.filter((o) => !o.orderId).length, 1);
  assert.equal(lead('m3').order_id, lead('m4').order_id);
});

test('what the new chat already knows goes to the running order; one the CRM has closed is not doubled, one it lost is made again', async () => {
  for (const [status, id] of [[200, 'q1'], [409, 'q2'], [404, 'q3']]) {
    const p = newPhone();
    thread(id); thread(id + 'b');
    await says(id, p);
    db.updateLead(lead(id + 'b').id, { address: 'বনানী' });
    crm.length = 0;
    answer = (b) => (b.orderId && status !== 200 ? json({ error: 'no' }, status) : json({ ok: true, orderId: b.orderId || 'again' + id }));
    await says(id + 'b', p);
    answer = null;
    assert.deepEqual(crm[0], { orderId: lead(id).order_id, address: 'বনানী' });
    assert.equal(crm.length, status === 404 ? 2 : 1, String(status));
    assert.equal(lead(id + 'b').order_id, status === 404 ? 'againq3' : lead(id).order_id);
    if (status === 409) assert.match(lead(id + 'b').crm_error, /CRM/);
  }
});

test('a cancelled or delivered order is over: the next number is a new order', async () => {
  const p = newPhone();
  thread('r1'); thread('r2');
  await says('r1', p);
  const first = lead('r1').order_id;
  assert.equal(await event(first, 'order.status_changed', { from: 'processing', to: 'cancelled' }), 200);
  await says('r2', p);
  assert.notEqual(lead('r2').order_id, first);
  await event(lead('r2').order_id, 'order.courier_updated', { phase: 'delivered' });
  await says('r2', p + ' পণ্য নষ্ট পেয়েছি, টাকা ফেরত দেন');
  assert.equal(crm.length, 2, 'a complaint is not a new order');
  await says('r2', p + ' আরেকটা নিব');
  assert.equal(crm.length, 3);
  assert.equal(crm[2].orderId, undefined);
  assert.equal(lead('r2').status, 'new');
  assert.equal(db.getLeadByOrderId(first).conversation_id, 'r1');
});

test('news from the CRM shows up in the orders tab of every chat that has the order', async () => {
  const p = newPhone();
  thread('s1'); thread('s2');
  await says('s1', p); await says('s2', p);
  const id = lead('s1').order_id;
  assert.equal(await event(id, 'order.status_changed', { to: 'confirmed' }, {}, 'wrong'), 401);
  assert.equal(lead('s1').crm_status, null);
  assert.equal(await event(id, 'order.status_changed', { from: 'processing', to: 'confirmed' }, { order: { id, address: 'মানিকগঞ্জ' } }), 200);
  for (const c of ['s1', 's2']) {
    assert.equal(lead(c).crm_status, 'confirmed');
    assert.equal(lead(c).status, 'confirmed');
    assert.equal(lead(c).address, 'মানিকগঞ্জ');
  }
  crm.length = 0;
  await edit('s1', { note: 'x' });
  assert.equal(crm.length, 0, 'an address that came from the CRM is not sent back');
  const rows = await (await realFetch(base + '/api/leads', { headers: { Cookie: cookie } })).json();
  assert.equal(rows.find((r) => r.conversation_id === 's1').crm_stage, 'confirmed');
  assert.ok(db.getCrmSettingsPublic().sc_last_event_at);
});

test('late or repeated news never turns an order back, nor undoes what staff wrote here', async () => {
  thread('u1');
  await says('u1', newPhone());
  const id = lead('u1').order_id;
  const before = new Date(Date.now() - 60_000).toISOString();
  await event(id, 'order.courier_updated', { phase: 'delivered' });
  assert.equal(lead('u1').status, 'done');
  await event(id, 'order.status_changed', { to: 'confirmed' }, { at: before });
  assert.equal(lead('u1').crm_status, 'delivered');
  await edit('u1', { address: 'নতুন ঠিকানা' });
  await event(id, 'order.note_changed', { to: 'x' }, { at: before, order: { id, address: 'পুরনো' } });
  assert.equal(lead('u1').address, 'নতুন ঠিকানা');
});

test('customers are messaged about their order only when that is switched on', async () => {
  thread('v1');
  db.updateLead(lead('v1').id, { phone: newPhone() });
  db.insertMessageIfNew({ mid: 'v' + ++n, conversation_id: 'v1', from_page: 0, text: 'ok', created_time: new Date().toISOString() });
  await syncLeadToCrm('v1');
  const id = lead('v1').order_id;
  await event(id, 'order.status_changed', { to: 'confirmed' });
  assert.equal(sent.length, 0);
  db.saveCrmSettings({ notify_customer: true });
  await event(id, 'order.courier_updated', { phase: 'shipped' });
  assert.equal(sent.length, 1);
  db.saveCrmSettings({ notify_customer: false });
});

test('confirming in one chat completes the entry the same number started in another, but never replaces a confirmed order', async () => {
  const p = newPhone();
  const buy = (id) => { db.saveOpenOrder(id, { ...order, phone: p }); db.confirmOpenOrder(id, { delivery: 60, total: 3060, lead_note: 'বট' }); return syncLeadToCrm(id, { final: true }); };
  thread('w1'); thread('w2');
  await says('w1', p);
  const first = lead('w1').order_id;
  await buy('w2');
  assert.equal(crm.at(-1).orderId, first);
  assert.equal(lead('w1').crm_early, 0);
  await buy('w1');
  assert.equal(crm.at(-1).orderId, undefined);
  assert.notEqual(lead('w1').order_id, first);
});
