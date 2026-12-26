// The order form a customer opens from the chat. The random code in the link is the only
// key, so it opens one unfinished order and nothing else, and stops working once used.
import { deliveryCharge, availableColors, hasStock, itemStock, mergeOrder, missingFields, money, orderNumber, orderStage, orderTotals, parseBundles } from './catalog.js';
import { placeFormOrder } from './ai.js';
import { getConversation, getLastConfirmedOrder, getLeadByConversation, getOrderByFormCode, productsForPage, shopForPage } from './db.js';
import { productFileUrl } from './outbound.js';
import { extractPhone } from './signals.js';

const clean = (v, max) => String(v ?? '').normalize('NFC').replace(/[ \t]+/g, ' ').trim().slice(0, max);

function open(code) {
  const order = getOrderByFormCode(code);
  const conv = order && getConversation(order.conversation_id);
  if (!conv) return null;
  return { order, conv, shop: shopForPage(conv.page_id), products: productsForPage(conv.page_id) };
}
// Where a placed order is now. The lead follows the newest order of the chat only.
function stageNow({ order, conv }) {
  const latest = getLastConfirmedOrder(conv.id);
  const lead = latest && latest.id === order.id && getLeadByConversation(conv.id);
  if (lead && lead.status === 'cancelled') return 'cancelled'; // staff can cancel without the CRM knowing
  return (lead && (orderStage(lead.crm_status) || orderStage(lead.status))) || 'placed';
}
const placed = (it) => ({ done: true, shop: it.shop.shop_name, number: orderNumber(it.order), stage: stageNow(it) });

// What the form shows, or null for a link that leads nowhere (any more).
export function orderFormView(code) {
  const it = open(code);
  if (!it) return null;
  const { order, shop, products } = it;
  if (order.status === 'confirmed') return placed(it);
  const items = order.items.flatMap((i) => {
    const p = products.find((x) => x.id === i.product_id);
    if (!p || !hasStock(p)) return [];
    const photos = p.files.filter((f) => !f.endsWith('.mp4'));
    return [{
      product_id: p.id, name: p.name, price: p.price, bundles: Object.fromEntries(parseBundles(p.qty_prices)),
      sizes: p.sizes, colors: availableColors(p), stock: p.stock, size: i.size, color: i.color, qty: i.qty,
      photo: photos.length ? productFileUrl(photos[0]) : '',
      photos: Object.fromEntries(photos.filter((f) => p.photo_colors[f]).map((f) => [p.photo_colors[f], productFileUrl(f)])),
    }];
  });
  return {
    done: false, shop: shop.shop_name, items,
    delivery: { dhaka: deliveryCharge(shop, 'dhaka'), outside: deliveryCharge(shop, 'outside') },
    times: { dhaka: shop.time_dhaka, outside: shop.time_outside }, payment: shop.payment_text,
    name: order.name, phone: order.phone, address: order.address, zone: order.zone, note: order.note,
  };
}

const ERRORS = {
  name: 'নামটা লিখুন', phone: '১১ সংখ্যার মোবাইল নম্বর দিন, যেমন ০১৭১২৩৪৫৬৭৮', address: 'বাসা, রোড আর এলাকার নামসহ পুরো ঠিকানা দিন',
  zone: 'ঢাকার ভেতরে নাকি বাইরে, বেছে নিন', size: 'সাইজ বেছে নিন', color: 'রং বেছে নিন',
};

// Returns { status, body }. Nothing is ordered unless the customer saw exactly this total.
export function submitOrderForm(code, input) {
  const it = open(code);
  if (!it) return { status: 404, body: { error: 'লিংকটার মেয়াদ শেষ। চ্যাটে ফিরে আবার অর্ডার বাটনে চাপুন।' } };
  if (it.order.status === 'confirmed') return { status: 200, body: placed(it) };
  const { conv, shop, products } = it;
  const conflict = (error) => ({ status: 409, body: { error, view: orderFormView(code) } });

  const allowed = new Set(it.order.items.map((i) => i.product_id));
  const wanted = (Array.isArray(input.items) ? input.items : []).slice(0, 20);
  if (!wanted.length || wanted.some((i) => !i || !allowed.has(Number(i.product_id)))) return conflict('অর্ডারটা বদলে গেছে। নিচে দেখে আবার পাঠান।');

  const items = wanted.map((i) => ({ product: 'P' + Number(i.product_id), qty: i.qty, size: clean(i.size, 20), color: clean(i.color, 20) }));
  const { order, problems, details } = mergeOrder(it.order, { items }, { products });
  if (problems.length || details.length || order.items.some((i) => itemStock(products.find((p) => p.id === i.product_id), i) === 0)) {
    return conflict('এর মধ্যে একটা সাইজ বা রং শেষ হয়ে গেছে। নিচে দেখে আবার বেছে নিন।');
  }
  Object.assign(order, {
    name: clean(input.name, 80), phone: extractPhone(String(input.phone ?? '').replace(/[\s-]/g, '')) || '',
    address: clean(input.address, 400), zone: ['dhaka', 'outside'].includes(input.zone) ? input.zone : '', note: clean(input.note, 300),
  });

  const missing = missingFields(order, shop, products);
  if (order.address && order.address.length < 8 && !missing.includes('address')) missing.push('address');
  if (missing.length) return { status: 422, body: { errors: Object.fromEntries(missing.map((f) => [f, ERRORS[f]])) } };

  const { total } = orderTotals(order, shop);
  if (Number(input.total) !== total) return conflict(`দাম বদলেছে, এখন মোট ${money(total)}। ঠিক থাকলে আবার পাঠান।`);

  // The order is saved before the first wait; the bill, the CRM and the notes follow.
  placeFormOrder(conv, order, shop, products).catch((e) => console.error(`[form:${conv.id}] after the order:`, e.message));
  return { status: 200, body: placed(open(code)) };
}
