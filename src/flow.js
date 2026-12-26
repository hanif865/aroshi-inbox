// Ordering by tapping. A tap means exactly one thing, so no model is involved: each one
// changes the draft order, and the next step follows from what the order still lacks.
// Pure functions (no DB / network). ai.js sends what they return.
//
// Payloads:  AI_WANT:<id>  AI_MORE:<id>  AI_LIST
//            AI_SET:<color|size|qty>:<id>:<value>   AI_SET:zone:0:<dhaka|outside>
//            AI_ORDER:<confirm|change|same|cancel>
import {
  CHANGE_TITLE, CONFIRM_TITLE, ZONE_TITLES, availableColors, availableSizes, bn, deliveryCharge, emptyOrder,
  findOption, hasStock, itemStock, missingFields, money, orderNumber, parseBundles, priceText, summaryHash, totalFor,
} from './catalog.js';
import { unansweredCustomerMessages } from './signals.js';

const TAP_RE = /^AI_(WANT:\d+|MORE:\d+|LIST(:\d+)?|SET:(color|size|qty|zone):\d+:.+|ORDER:(confirm|change|same|cancel))$/su;
export const isTap = (payload) => TAP_RE.test(payload || '');

// ---- options a customer can tap: { title, payload, file? } ----
const set = (field, id, value) => `AI_SET:${field}:${id}:${value}`;
export const zoneOptions = () => ['dhaka', 'outside'].map((z, i) => ({ title: ZONE_TITLES[i], payload: set('zone', 0, z) }));
export const sizeOptions = (p, color) => availableSizes(p, color).map((s) => ({ title: s, payload: set('size', p.id, s) }));
export const colorOptions = (p) => availableColors(p).map((c) => ({ title: c, payload: set('color', p.id, c), file: photoOfColor(p, c) }));
export const summaryOptions = () => [{ title: CONFIRM_TITLE, payload: 'AI_ORDER:confirm' }, { title: CHANGE_TITLE, payload: 'AI_ORDER:change' }];
export const photoOfColor = (p, color) => p.files.find((f) => p.photo_colors[f] === color) || '';

function qtyOptions(p, item) {
  const stock = itemStock(p, item) ?? 99;
  return [...new Set([1, 2, 3, ...parseBundles(p.qty_prices).keys()])].filter((q) => q <= Math.max(1, stock)).sort((a, b) => a - b).slice(0, 6)
    .map((q) => ({ title: `${bn(q)}টা · ${money(totalFor(p, q))}`, payload: set('qty', p.id, q) }));
}

// ---- reading taps ----
const NUMBER = /^\s*([0-9০-৯]{1,2})\s*[.।]?\s*$/u;
const PIECES = /^\s*([0-9০-৯]{1,2})\s*(?:টা|টি|পিস|পিছ|ta|pcs?)?\s*[.।]?\s*$/iu;
const numberIn = (text, pattern) => {
  const m = pattern.exec(String(text || '').normalize('NFC'));
  return m ? Number(m[1].replace(/[০-৯]/g, (d) => '০১২৩৪৫৬৭৮৯'.indexOf(d))) : 0;
};

// What a customer message taps, '' if it is ordinary writing. Typing an option's words, or
// its number where options are listed by number, counts as tapping it.
function tapOf(m, history, numbered) {
  if (isTap(m.payload)) return m.payload;
  if (!m.text || m.attachments) return '';
  const before = history.slice(0, history.indexOf(m)).filter((x) => x.from_page).at(-1);
  const offered = before && (before.attachments || []).find((a) => a.payloads);
  const payloads = (offered && offered.payloads) || [];
  if (!payloads.length) return '';
  const hit = findOption(offered.options, m.text);
  if (hit >= 0) return payloads[hit] || '';
  const qty = /^AI_SET:qty:(\d+):/.exec(payloads[0]);
  const n = numberIn(m.text, qty ? PIECES : NUMBER); // "২টা" is a quantity, not the second colour
  if (!n) return '';
  if (qty) return set('qty', qty[1], n);
  return (numbered && payloads[n - 1]) || '';
}

// The unanswered messages, split into taps and everything else.
export function readTaps(history, { numbered = false } = {}) {
  const taps = []; const rest = [];
  for (const m of unansweredCustomerMessages(history)) {
    const t = tapOf(m, history, numbered);
    if (t) taps.push(t); else rest.push(m);
  }
  return { taps, rest };
}

// ---- the order ----
export const startOrder = ({ conv, lead }) => ({
  ...emptyOrder(),
  name: conv.customer_name && conv.customer_name !== 'Unknown' ? conv.customer_name : '',
  phone: (lead && lead.phone) || '',
});

const settled = (i, p) => !!p && (!p.sizes.length || !!i.size) && (!p.colors.length || !!i.color) && !!i.qty_ok;

function newItem(p) {
  const colors = availableColors(p);
  const color = colors.length === 1 ? colors[0] : '';
  const sizes = availableSizes(p, color);
  return {
    product_id: p.id, code: p.code, name: p.name, price: p.price, qty_prices: p.qty_prices,
    qty: 1, qty_ok: false, color, size: sizes.length === 1 && (color || !p.colors.length) ? sizes[0] : '',
  };
}

const LOOK = { title: 'আর কী কী আছে?', payload: 'AI_LIST' };

// Applies the taps in order. Returns { order, effect, say }:
//   effect  null | 'confirm' | 'summary' | 'cancel'
//   say     messages to send: { text, options?, products?, slides?, form? }
export function applyTaps(taps, ctx) {
  const { shop, products, confirmed, lead } = ctx;
  const byId = new Map(products.map((p) => [p.id, p]));
  let order = ctx.draft && { ...ctx.draft, items: ctx.draft.items.map((i) => ({ ...i })) };
  let say = [];
  let effect = null;
  const news = [];
  let step = false; // whether the next question should follow

  const gone = (p) => {
    const others = products.filter((x) => x !== p && hasStock(x)).slice(0, 10);
    step = false;
    if (!others.length) { say = [{ text: `${p ? p.name : 'ওটা'} এখন আর নেই 🙂` }]; return; }
    say = [{ text: p ? `${p.name} এখন স্টকে নেই। এগুলো আছে, দেখুন তো কোনটা ভালো লাগে:` : 'ওটা এখন আর নেই। এগুলো আছে, দেখুন তো:' },
      { products: others }];
  };
  const itemFor = (p) => {
    order ||= startOrder(ctx);
    let item = order.items.find((i) => i.product_id === p.id && !settled(i, p)) || order.items.findLast((i) => i.product_id === p.id);
    if (!item) { item = newItem(p); order.items.push(item); }
    return item;
  };

  // Facebook shows ten cards at most; the rest are one tap away.
  const catalogue = (from = 0) => {
    const all = products.filter(hasStock);
    const rest = all.length - from - 10;
    return [{ products: all.slice(from, from + 10) },
      ...(rest > 0 ? [{ text: `আরও ${bn(rest)}টা আছে, দেখবেন?`, options: [{ title: 'আরও দেখান', payload: 'AI_LIST:' + (from + 10) }] }] : [])];
  };

  for (const t of taps) {
    const [kind, a, b, ...rest] = t.slice(3).split(':');
    if (kind === 'LIST') { say = catalogue(Number(a) || 0); step = false; continue; }

    if (kind === 'ORDER') {
      const done = confirmed && Date.now() - new Date(confirmed.confirmed_at).getTime() < 24 * 3600_000;
      if (!order) {
        step = false;
        say = done ? [{ text: `অর্ডারটা নেওয়া হয়ে গেছে 🙂 নম্বর ${orderNumber(confirmed)}।` }]
          : [{ text: 'এখন কোনো অর্ডার চলছে না। নিতে চাইলে এখান থেকে বেছে নিন:' }, ...catalogue()];
        continue;
      }
      if (a === 'cancel') return { order: null, effect: 'cancel', say: [{ text: 'ঠিক আছে, বাদ দিলাম। আর কিছু লাগলে বলবেন।' }] };
      if (a === 'change') { say = [{ text: 'কী বদলাবেন? এখানে ঠিক করে নিন, নইলে লিখেও বলতে পারেন।', form: true }]; step = false; continue; }
      if (a === 'same' && lead) Object.assign(order, { phone: lead.phone || order.phone, address: lead.address || order.address });
      if (a === 'confirm') {
        news.push(...refresh(order, byId));
        if (!missingFields(order, shop, products).length && summaryHash(order, shop) === order.summary_hash) return { order, effect: 'confirm', say: [] };
      }
      say = []; step = true;
      continue;
    }

    if (kind === 'SET' && a === 'zone') { if (order) { order.zone = rest[0] || order.zone; say = []; step = true; } continue; }

    const p = byId.get(Number(kind === 'SET' ? b : a));
    if (!p || !hasStock(p)) { gone(p); continue; }
    if (kind === 'MORE') { say = details(p, shop); step = false; continue; }

    const item = itemFor(p);
    const value = rest.join(':');
    if (kind === 'SET') {
      if (a === 'color' && availableColors(p).includes(value)) {
        item.color = value;
        if (item.size && !availableSizes(p, value).includes(item.size)) item.size = '';
        const left = availableSizes(p, value);
        if (left.length === 1) [item.size] = left;
      } else if (a === 'size' && availableSizes(p, item.color).includes(value)) item.size = value;
      else if (a === 'qty') {
        item.qty = Math.min(99, itemStock(p, item) ?? 99, Math.max(1, Number(value) || 1));
        item.qty_ok = true;
      }
    }
    say = []; step = true;
  }

  if (order) news.push(...refresh(order, byId));
  if (step && order) {
    if (!order.items.length) gone(null);
    else { const next = nextStep(order, ctx); say = next.say; effect = next.effect; }
    if (news.length) say = say.length ? [{ ...say[0], text: `${news.join('\n')}\n${say[0].text}` }, ...say.slice(1)] : [{ text: news.join('\n') }];
  }
  return { order, effect, say };
}

// Prices and stock as they are now, not as they were when the item was picked.
// Returns what the customer has to be told about it.
function refresh(order, byId) {
  const news = [];
  order.items = order.items.flatMap((old) => {
    const p = byId.get(old.product_id);
    if (!p || !hasStock(p)) { news.push(`${old.name} এইমাত্র শেষ হয়ে গেছে, তাই ওটা বাদ দিলাম।`); return []; }
    const i = { ...old, code: p.code, name: p.name, price: p.price, qty_prices: p.qty_prices };
    const left = itemStock(p, i);
    const which = [p.name, i.size, i.color].filter(Boolean).join(' ');
    if (left === 0) {
      news.push(`${which} এইমাত্র শেষ হয়ে গেছে।`);
      if (!availableSizes(p, i.color).length) i.color = '';
      return [{ ...i, size: '' }];
    }
    if (left != null && left < i.qty) { news.push(`${which} আর ${bn(left)}টা আছে, তাই ${bn(left)}টা রাখলাম।`); i.qty = left; }
    return [i];
  });
  return news;
}

// The one thing to ask next. Wording varies with the chat, so two people (or two products)
// do not get the same line, but one chat always gets the same answer to the same tap.
export function nextStep(order, { conv, shop, products, lead }) {
  const vary = (list) => list[[...String(conv.id) + order.items.length].reduce((n, c) => (n * 31 + c.codePointAt(0)) >>> 0, 7) % list.length];
  const one = (m) => ({ effect: null, say: [m] });

  for (const i of order.items) {
    const p = products.find((x) => x.id === i.product_id);
    if (settled(i, p)) continue;
    const name = order.items.length > 1 ? `${p.name}: ` : '';
    if (p.colors.length && !i.color) return one({ text: name + vary(['কোন রংটা পছন্দ?', 'রং কোনটা দেব?', 'এই রংগুলো আছে, কোনটা নেবেন?']), options: colorOptions(p), product: p });
    if (p.sizes.length && !i.size) return one({ text: name + vary(['সাইজ কোনটা লাগবে?', 'কোন সাইজটা দেব?', 'এই সাইজগুলো আছে, আপনার কোনটা?']), options: sizeOptions(p, i.color) });
    return one({ text: name + vary(['কয়টা নেবেন?', 'কয় পিস দেব?', 'কয়টা লাগবে?']), options: qtyOptions(p, i) });
  }

  const missing = missingFields(order, shop, products);
  if (!missing.length) return { effect: 'summary', say: [] };
  if (missing.length === 1 && missing[0] === 'zone') return one({ text: 'ঠিকানাটা ঢাকার ভেতরে, নাকি বাইরে?', options: zoneOptions() });
  if (lead && lead.phone && lead.address && !order.address) {
    return one({
      text: `আগের ঠিকানাতেই পাঠাব?\n${lead.address}\n${lead.phone}`,
      options: [{ title: 'হ্যাঁ, এখানেই', payload: 'AI_ORDER:same' }, { title: 'অন্য ঠিকানায়', payload: 'AI_ORDER:change' }],
    });
  }
  return one({ text: vary(['কোথায় পাঠাব? নাম, নম্বর আর ঠিকানাটা এখানে দিয়ে দিন।', 'আর শুধু ঠিকানাটা বাকি। এখানে লিখে দিলেই হয়ে যাবে।', 'কোন ঠিকানায় পাঠাব, এখানে লিখে দিন।']), form: true });
}

function details(p, shop) {
  const charge = [deliveryCharge(shop, 'dhaka'), deliveryCharge(shop, 'outside')];
  const fee = (n) => (n ? money(n) : 'ফ্রি');
  const colors = availableColors(p); const sizes = availableSizes(p);
  return [
    ...(p.files.some((f) => !f.endsWith('.mp4')) ? [{ slides: p }] : []),
    {
      text: [
        p.name, p.description, '', priceText(p),
        sizes.length ? 'সাইজ: ' + sizes.join(', ') : '', colors.length ? 'রং: ' + colors.join(', ') : '',
        charge.includes(null) ? '' : charge[0] === charge[1] ? `ডেলিভারি ${fee(charge[0])}` : `ডেলিভারি ঢাকায় ${fee(charge[0])}, বাইরে ${fee(charge[1])}`,
        shop.payment_text,
      ].filter((x, i) => x || i === 2).join('\n').trim(),
      options: [{ title: '🛒 অর্ডার করব', payload: 'AI_WANT:' + p.id }, LOOK],
    },
  ];
}
