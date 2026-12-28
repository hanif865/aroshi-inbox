// Product, price and order rules. Pure functions (no DB / network): every number a
// customer sees on a card, summary or receipt is worked out here, never by the model.
import crypto from 'node:crypto';

const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
const ascii = (s) => String(s ?? '').normalize('NFC').replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));
const key = (s) => ascii(s).toLowerCase().replace(/\s+/g, ' ').trim();

export const bn = (n) => String(n).replace(/\d/g, (d) => BN_DIGITS[Number(d)]);
export const money = (n) => bn(n) + '৳';
export const productRef = (p) => 'P' + p.id;
export const orderNumber = (order) => '#' + (1000 + Number(order.id));

export const CONFIRM_TITLE = '✅ কনফার্ম করছি';
export const CHANGE_TITLE = '✏️ বদলাতে চাই';
export const ZONE_TITLES = ['ঢাকার ভেতরে', 'ঢাকার বাইরে'];
export const WANT_TITLE = '🛒 অর্ডার করুন';
export const DETAILS_TITLE = 'বিস্তারিত দেখুন';

// Which of the offered options a typed text names, emoji and punctuation aside. -1 if none.
export function findOption(titles, text) {
  const plain = (s) => key(s).replace(/[^\p{L}\p{M}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
  const said = plain(text);
  return said ? titles.findIndex((t) => plain(t) === said) : -1;
}

// ---- stock per size and colour ----
// product.stock holds { "L|কালো": 4 } (either part may be empty). A pair that is not
// listed is not being counted and is always available.
export const stockKey = (size, color) => `${size || ''}|${color || ''}`;
export const itemStock = (p, i) => p.stock[stockKey(i.size, i.color)] ?? null;
const orNone = (list) => (list.length ? list : ['']);
const sellable = (p, size, color) => p.stock[stockKey(size, color)] !== 0;
export const availableColors = (p) => p.colors.filter((c) => orNone(p.sizes).some((s) => sellable(p, s, c)));
export const availableSizes = (p, color = '') => p.sizes.filter((s) => (color ? [color] : orNone(p.colors)).some((c) => sellable(p, s, c)));
export const hasStock = (p) => p.in_stock && orNone(p.sizes).some((s) => orNone(p.colors).some((c) => sellable(p, s, c)));

// ---- prices ----
// "2=600, 3=850" -> Map { 2 => 600, 3 => 850 } (total for that many pieces)
export function parseBundles(text) {
  const out = new Map();
  for (const m of ascii(text).matchAll(/(\d+)\s*=\s*(\d+)/g)) {
    if (Number(m[1]) > 1 && Number(m[2]) > 0) out.set(Number(m[1]), Number(m[2]));
  }
  return out;
}

export function totalFor(product, qty) {
  return parseBundles(product.qty_prices).get(qty) ?? Number(product.price) * qty;
}

export function priceText(product) {
  const parts = [`১ পিস ${money(product.price)}`];
  for (const [qty, total] of parseBundles(product.qty_prices)) parts.push(`${bn(qty)} পিস ${money(total)}`);
  return parts.join(', ');
}

// null = not set, or it depends on an area we do not know yet.
export function deliveryCharge(shop, zone) {
  const { delivery_dhaka: inside, delivery_outside: outside } = shop;
  if (inside == null || outside == null) return null;
  if (Number(inside) === Number(outside)) return Number(inside);
  if (zone === 'dhaka') return Number(inside);
  if (zone === 'outside') return Number(outside);
  return null;
}

// Every total the bot may legitimately mention, written so priceViolation() can read it.
export function priceNote(products, shop) {
  const lines = [];
  const withDelivery = new Set();
  const charges = [shop.delivery_dhaka, shop.delivery_outside].filter((n) => n != null).map(Number);
  for (const p of products) {
    for (let qty = 1; qty <= 5; qty++) {
      const total = totalFor(p, qty);
      lines.push(`${qty} পিস ${total}৳`);
      for (const c of charges) withDelivery.add(total + c);
    }
  }
  for (const c of charges) lines.push(`ডেলিভারি ${c}৳`);
  return { note: lines.join('\n'), extra: [...withDelivery] };
}

// What a bot that only writes text needs to know about each product.
export const factsText = (products) => products.map((p) => [
  p.name, priceText(p), hasStock(p) ? '' : 'স্টক শেষ',
  p.sizes.length ? 'সাইজ: ' + availableSizes(p).join(', ') : '',
  p.colors.length ? 'রং: ' + availableColors(p).join(', ') : '',
  p.description ? 'বিবরণ: ' + p.description.replace(/\s+/g, ' ').slice(0, 500) : '',
].filter(Boolean).join(' | ')).join('\n');

// ---- finding products ----
export function searchProducts(products, text, limit = 30) {
  if (products.length <= limit) return products;
  const words = [...new Set(key(text).split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => w.length > 1))];
  const score = (p) => {
    const name = key(p.name);
    const rest = key([p.keywords, p.code, p.description].join(' '));
    return words.reduce((n, w) => n + (name.includes(w) ? 3 : 0) + (rest.includes(w) ? 1 : 0), 0);
  };
  return products
    .map((p, i) => ({ p, i, s: score(p) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.p);
}

// ---- orders ----
const pick = (list, value) => list.find((x) => key(x) === key(value)) || '';

export const emptyOrder = () => ({ items: [], name: '', phone: '', address: '', zone: '', note: '' });

// Lays the model's reading of the chat over the current draft. Anything that is not in
// the catalogue, or that the customer never wrote, is refused.
export function mergeOrder(current, wanted, { products, knownPhones = [], customerText = '' }) {
  const order = { ...emptyOrder(), ...current };
  const problems = [];
  const details = []; // worth another try, but the order is right without it
  const byRef = new Map(products.map((p) => [productRef(p), p]));

  const source = wanted.items.length
    ? wanted.items
    : order.items.map((i) => ({ product: 'P' + i.product_id, qty: i.qty, qty_ok: i.qty_ok, size: i.size, color: i.color }));
  order.items = [];
  for (const w of source) {
    const p = byRef.get(w.product);
    if (!p) { problems.push(`"${w.product}" নামে কোনো প্রোডাক্ট ক্যাটালগে নেই`); continue; }
    if (!hasStock(p)) { problems.push(`${p.name} এখন স্টকে নেই, অর্ডারে নেওয়া যাবে না`); continue; }
    const item = {
      product_id: p.id, code: p.code, name: p.name, price: p.price, qty_prices: p.qty_prices,
      qty: Math.min(99, Math.max(1, Math.round(Number(w.qty)) || 1)),
      qty_ok: w.qty_ok ?? true, // false only while the customer has not been asked yet
      size: pick(p.sizes, w.size), color: pick(p.colors, w.color),
    };
    if (itemStock(p, item) === 0) { details.push(`${p.name} ${[item.size, item.color].filter(Boolean).join(' ')} এখন শেষ, অন্য সাইজ বা রং বাছতে বলো`); item.size = ''; }
    const same = order.items.find((i) => i.product_id === p.id && i.size === item.size && i.color === item.color);
    if (same) same.qty += item.qty; else order.items.push(item);
    const line = same || item;
    const left = itemStock(p, line) || 99; // 0 has been dealt with above
    if (line.qty > left && left < 99) details.push(`${p.name} ${[line.size, line.color].filter(Boolean).join(' ')} আছে মাত্র ${left}টা, সেটা জানাও`);
    line.qty = Math.min(99, left, line.qty);
  }

  if (wanted.name) order.name = wanted.name;
  if (wanted.phone) {
    if (knownPhones.includes(wanted.phone)) order.phone = wanted.phone;
    else details.push('ফোন নম্বরটা কাস্টমার দেয়নি বা ভুল — ঠিক নম্বর চেয়ে নাও');
  }
  if (wanted.address) {
    const said = key(customerText);
    const words = key(wanted.address).split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => w.length > 1);
    if (words.some((w) => said.includes(w))) order.address = wanted.address;
    else details.push('ঠিকানাটা কাস্টমারের লেখায় নেই — বানাবে না, চেয়ে নাও');
  }
  if (wanted.zone === 'dhaka' || wanted.zone === 'outside') order.zone = wanted.zone;
  if (wanted.note) order.note = wanted.note;
  return { order, problems, details };
}

export function missingFields(order, shop, products) {
  const out = [];
  if (!order.items.length) out.push('items');
  for (const i of order.items) {
    const p = products.find((x) => x.id === i.product_id);
    if (p && p.sizes.length && !i.size) out.push('size');
    if (p && p.colors.length && !i.color) out.push('color');
  }
  for (const f of ['name', 'phone', 'address']) if (!order[f]) out.push(f);
  if (deliveryCharge(shop, order.zone) == null) out.push('zone');
  return [...new Set(out)];
}

// One group per product: two sizes of the same product still earn the two-piece price.
export function orderGroups(items) {
  const groups = new Map();
  for (const i of items) {
    if (!groups.has(i.product_id)) groups.set(i.product_id, []);
    groups.get(i.product_id).push(i);
  }
  return [...groups.values()].map((lines) => {
    const qty = lines.reduce((n, i) => n + i.qty, 0);
    return { lines, qty, total: totalFor(lines[0], qty) };
  });
}

export function orderTotals(order, shop) {
  const subtotal = orderGroups(order.items).reduce((n, g) => n + g.total, 0);
  const delivery = deliveryCharge(shop, order.zone);
  return { subtotal, delivery, total: subtotal + (delivery || 0) };
}

function groupText({ lines }) {
  const parts = lines.map((i) => {
    const extra = [i.size && 'সাইজ ' + i.size, i.color && 'রং ' + i.color].filter(Boolean).join(', ');
    return `${extra ? `(${extra}) ` : ''}× ${bn(i.qty)}`;
  });
  return `${lines[0].name} ${parts.join(' + ')}`;
}
export const itemsText = (order) => orderGroups(order.items).map(groupText).join(' | ');

function deliveryTime(order, shop) {
  if (order.zone === 'dhaka') return shop.time_dhaka;
  if (order.zone === 'outside') return shop.time_outside;
  return shop.time_dhaka === shop.time_outside ? shop.time_dhaka : `ঢাকায় ${shop.time_dhaka}, ঢাকার বাইরে ${shop.time_outside}`;
}

function billLines(order, shop) {
  const t = orderTotals(order, shop);
  return [
    ...orderGroups(order.items).map((g) => `• ${groupText(g)} = ${money(g.total)}`),
    `ডেলিভারি: ${t.delivery ? money(t.delivery) : 'ফ্রি'}`,
    `মোট: ${money(t.total)}${shop.payment_text ? ` (${shop.payment_text})` : ''}`,
    '',
    `নাম: ${order.name}`,
    `ফোন: ${order.phone}`,
    `ঠিকানা: ${order.address}`,
    ...(order.note ? [`নোট: ${order.note}`] : []),
    ...(deliveryTime(order, shop) ? [`পাবেন: ${deliveryTime(order, shop)}`] : []),
  ];
}

export function summaryText(order, shop) {
  return ['🧾 অর্ডারটা একবার মিলিয়ে নিন', ...billLines(order, shop), '', 'সব ঠিক থাকলে "কনফার্ম করছি" লিখুন বা চাপুন।'].join('\n');
}

// The CRM's many words for where an order is, as one of a few steps ('' when unknown).
export const OUT_TODAY_RE = /(assigned_for_delivery|out_for_delivery|out-for)/i;
export function orderStage(raw) {
  const s = String(raw || '').toLowerCase();
  if (/(cancel|return|refund|ফেরত|বাতিল)/.test(s)) return 'cancelled';
  if (OUT_TODAY_RE.test(s)) return 'shipped';
  if (/(^|[^a-z])(delivered|done|completed?)$/.test(s) && !/(partial|not|fail)/.test(s)) return 'delivered';
  if (/(deliver|ship|transit|courier|dispatch)/.test(s)) return 'shipped';
  if (/(confirm|pack)/.test(s)) return 'confirmed';
  return /(created|updated|processing|pending|new)/.test(s) ? 'placed' : '';
}

export function receiptText(order, shop, url = '') {
  return [`✅ অর্ডার নেওয়া হয়েছে — ${orderNumber(order)}`, ...billLines(order, shop), '', ...(url ? [`অর্ডার এখন কোথায়, এখানে দেখবেন: ${url}`] : []), 'আমাদের প্রতিনিধি প্রয়োজনে কল দেবেন। ধন্যবাদ 🌸'].join('\n');
}

// Fingerprint of exactly what the customer was shown. Any change to price, item or
// address changes it, so an old "confirm" can never confirm something different.
// Spacing and punctuation do not count.
export const summaryHash = (order, shop) => crypto.createHash('sha1')
  .update(key(summaryText(order, shop)).replace(/[^\p{L}\p{M}\p{N}]/gu, '')).digest('hex');
