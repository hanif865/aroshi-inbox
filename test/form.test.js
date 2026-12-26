// The order form a customer opens from the chat: a public page, so also what a stranger could do.
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aroshi-form-'));
Object.assign(process.env, { DB_PATH: path.join(dir, 'inbox.db'), PORT: '0', POLLER_ENABLED: 'false', TYPING_MS_PER_CHAR: '0', ADMIN_PASSWORD: 'x' });
const realFetch = globalThis.fetch;
const sent = []; let n = 0; let facebookDown = false;
globalThis.fetch = async (url, opt = {}) => {
  if (String(url).startsWith('http://127.0.0.1')) return realFetch(url, opt);
  if (facebookDown) return new Response(JSON.stringify({ error: { message: 'outside window' } }), { status: 400 });
  if (!(opt.body instanceof FormData)) { const b = JSON.parse(opt.body || '{}'); if (b.message) sent.push(b.message.text); }
  return new Response(JSON.stringify({ message_id: 'm' + ++n }));
};
const { server } = await import('../src/server.js');
const db = await import('../src/db.js');
let base; let abaya; let belt;

before(async () => {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
  db.savePage({ id: 'p1', name: 'Unique Sunnah Shop - ইউনিক', token: 't', active: true });
  db.saveShopSettings({ delivery_dhaka: '60', delivery_outside: '120', payment_text: 'ক্যাশ অন ডেলিভারি' });
  abaya = db.saveProduct({ name: 'আবায়া', price: 1500, sizes: '52, 54', colors: 'কালো, নীল', stock: { '54|নীল': 0 } });
  belt = db.saveProduct({ name: 'বেল্ট', price: 350, qty_prices: '2=600' });
});
beforeEach(() => { sent.length = 0; facebookDown = false; });
after(() => setTimeout(() => process.exit(), 50));

const line = (p, extra = {}) => ({ product_id: p.id, code: '', name: p.name, price: p.price, qty_prices: p.qty_prices, qty: 1, qty_ok: true, size: '', color: '', ...extra });
let c = 0;
function draft(items, extra = {}) {
  const id = 'c' + ++c;
  db.upsertConversation({ id, page_id: 'p1', customer_id: 'u' + id, customer_name: 'Rina' });
  db.upsertLead({ conversation_id: id, page_id: 'p1', customer_id: 'u' + id });
  return { id, code: db.saveOpenOrder(id, { items, name: 'Rina', phone: '', address: '', zone: '', note: '', ...extra }).form_code };
}
const view = async (code) => { const r = await realFetch(`${base}/api/o/${code}`); return { status: r.status, headers: r.headers, body: await r.json() }; };
const submit = async (code, body, ip = '10.1.0.1') => {
  const r = await realFetch(`${base}/api/o/${code}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const details = { name: 'রিনা আক্তার', phone: '০১৭১২-৩৪৫৬৭৮', address: 'বাসা ৫, রোড ২, মিরপুর ১০', zone: 'dhaka', note: '' };
const item = (p, extra = {}) => ({ product_id: p.id, qty: 1, size: '', color: '', ...extra });

test('shows the shop, the items and what they cost, without logging in', async () => {
  const { code } = draft([line(belt, { qty: 2 })]);
  const { body, headers } = await view(code);
  assert.equal(body.shop, 'Unique Sunnah Shop');
  assert.deepEqual([body.items[0].name, body.items[0].qty, body.items[0].bundles], ['বেল্ট', 2, { 2: 600 }]);
  assert.deepEqual(body.delivery, { dhaka: 60, outside: 120 });
  assert.equal(body.name, 'Rina');
  assert.match(headers.get('cache-control'), /no-store/);
  assert.ok(!JSON.stringify(body).includes('uc1'), 'nothing internal goes out');
});

test('sending the form places the order and the bill arrives in the chat', async () => {
  const { id, code } = draft([line(belt)]);
  const res = await submit(code, { ...details, items: [item(belt, { qty: 2 })], total: 660 });
  assert.equal(res.status, 200);
  assert.match(res.body.number, /^#\d+$/);
  const order = db.getLastConfirmedOrder(id);
  assert.deepEqual([order.phone, order.address, order.total, order.items[0].qty], ['01712345678', details.address, 660, 2]);
  assert.equal(db.getLeadByConversation(id).phone, '01712345678');
  await new Promise((r) => setTimeout(r, 100));
  assert.match(sent.join('\n'), /অর্ডার নেওয়া হয়েছে/);
});

test('pressing the button twice places one order', async () => {
  const { id, code } = draft([line(belt)]);
  const body = { ...details, items: [item(belt)], total: 410 };
  const [a, b] = await Promise.all([submit(code, body), submit(code, body)]);
  assert.deepEqual([a.status, b.status], [200, 200]);
  assert.equal(a.body.number, b.body.number);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(sent.filter((t) => /অর্ডার নেওয়া/.test(t || '')).length, 1);
  assert.equal(db.getOpenOrder(id), null);
});

test('a used link shows the order number but no personal details', async () => {
  const { code } = draft([line(belt)]);
  await submit(code, { ...details, items: [item(belt)], total: 410 });
  const { body } = await view(code);
  assert.equal(body.done, true);
  assert.ok(!/মিরপুর|01712345678|রিনা/.test(JSON.stringify(body)));
});

test('says exactly which field is wrong and orders nothing', async () => {
  const { id, code } = draft([line(abaya)]);
  const res = await submit(code, { ...details, phone: '12345', address: ' ', zone: '', items: [item(abaya, { size: '52' })], total: 0 });
  assert.equal(res.status, 422);
  assert.deepEqual(Object.keys(res.body.errors).sort(), ['address', 'color', 'phone', 'zone']);
  assert.equal(db.getLastConfirmedOrder(id), null);
});

test('a price that changed, or a size that sold out, is shown before anything is ordered', async () => {
  let d = draft([line(belt)]);
  let res = await submit(d.code, { ...details, items: [item(belt)], total: 300 });
  assert.equal(res.status, 409);
  assert.match(res.body.error, /৪১০৳/);
  d = draft([line(abaya)]);
  res = await submit(d.code, { ...details, items: [item(abaya, { size: '54', color: 'নীল' })], total: 1560 });
  assert.equal(res.status, 409);
  assert.match(res.body.error, /শেষ/);
  assert.equal(db.getLastConfirmedOrder(d.id), null);
});

test('only products of this order can be bought through its link', async () => {
  const { id, code } = draft([line(belt)]);
  const res = await submit(code, { ...details, items: [item(belt), item(abaya, { size: '52', color: 'কালো' })], total: 1910 });
  assert.equal(res.status, 409);
  assert.equal(db.getLastConfirmedOrder(id), null);
});

test('the order stands even when Facebook refuses the bill', async () => {
  const { id, code } = draft([line(belt)]);
  facebookDown = true;
  assert.equal((await submit(code, { ...details, items: [item(belt)], total: 410 })).status, 200);
  assert.ok(db.getLastConfirmedOrder(id));
});

test('unknown links are not found, and guessing them is stopped', async () => {
  assert.equal((await view('nope')).status, 404);
  const { id, code } = draft([line(belt)]);
  db.closeOpenOrder(id);
  assert.equal((await view(code)).status, 404);
  let last;
  for (let i = 0; i < 40; i++) last = await submit('guess' + i, {}, '10.1.0.77');
  assert.equal(last.status, 429);
});

test('the page may open inside Messenger and nowhere else', async () => {
  const res = await realFetch(`${base}/o/whatever`);
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /frame-ancestors https:\/\/\*\.facebook\.com https:\/\/\*\.messenger\.com/);
  assert.match(res.headers.get('x-robots-tag'), /noindex/);
  assert.match((await realFetch(base + '/')).headers.get('content-security-policy'), /frame-ancestors 'none'/);
});
