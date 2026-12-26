// SafeCommerce CRM order integration — create/update orders from the inbox,
// and handle post-purchase order-status events.
// Replaces the n8n "Dizara — Save/Update Order" + "SafeCommerce Events" workflows.
import { orderStage as stageOf } from './catalog.js';
import {
  getCrmSettingsRaw,
  getLeadByConversation,
  getLeadByOrderId,
  getConversation,
  getLastConfirmedOrder,
  getLastCustomerAt,
  getOpenOrder,
  getPageById,
  setLeadCrmResult,
  insertMessageIfNew,
  touchConversationOnSend,
} from './db.js';
import { sendTaggedMessage, sendTextMessage } from './graph.js';
import { broadcast } from './events.js';
import { registerOwnSend } from './ownSends.js';
import { orderGroups } from './catalog.js';

// Unit price for an order of `qty` pieces. qty_prices holds bundle totals ("2=600, 3=850");
// the CRM multiplies unitPrice × qty, so a bundle total is divided back per piece.
export function unitPriceFor(qty, lead, cfg) {
  if (Number(lead.unit_price)) return Number(lead.unit_price);
  for (const m of String(cfg.qty_prices || '').matchAll(/(\d+)\s*=\s*(\d+)/g)) {
    if (Number(m[1]) === qty) return Math.round((Number(m[2]) / qty) * 100) / 100;
  }
  return Number(cfg.unit_price) || 350;
}

// Build the inbound-order request body from a lead + its conversation.
function buildOrderItems(lead, conv, cfg) {
  const qty = Math.max(1, Number(lead.qty) || 1);
  const order = conv && getLastConfirmedOrder(conv.id);
  // Several items: exactly what the customer confirmed. A single item follows the lead,
  // so staff can still correct the quantity in the Orders tab before pushing again.
  if (order && order.items.length > 1) {
    return orderGroups(order.items).flatMap((g) => g.lines.map((i) => ({
      code: i.code || 'P' + i.product_id,
      name: [i.name, i.size, i.color].filter(Boolean).join(' - '),
      unitPrice: Math.round((g.total / g.qty) * 100) / 100,
      qty: i.qty,
    })));
  }
  if (order && order.items.length) {
    const [i] = order.items;
    return [{ code: i.code || 'P' + i.product_id, name: i.name, unitPrice: unitPriceFor(qty, lead, { unit_price: i.price, qty_prices: i.qty_prices }), qty }];
  }
  return [{
    code: cfg.product_code || 'beltv1',
    name: cfg.product_name || 'Slimming Belt',
    unitPrice: unitPriceFor(qty, lead, cfg),
    qty,
  }];
}

function buildOrderBody(lead, conv, cfg, { includeOrderId = false } = {}) {
  const source =
    (conv && (conv.ad_source || conv.ad_title)) ||
    lead.ad_source ||
    cfg.default_source ||
    'messenger';
  const body = {
    customerName: lead.customer_name || '',
    phone: lead.phone || '',
    address: lead.address || '',
    size: lead.size || '',
    color: lead.color || '',
    source: String(source || 'messenger'),
    channel: lead.channel || 'messenger',
    contactRef: lead.customer_id || '',
    note: lead.note || 'Inbox order',
    items: buildOrderItems(lead, conv, cfg),
  };
  if (includeOrderId && lead.order_id) body.orderId = lead.order_id;
  return body;
}

async function postOrder(cfg, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (cfg.store_id) headers['X-Store-Id'] = cfg.store_id;
  if (cfg.api_key) headers[cfg.auth_header || 'Authorization'] = cfg.api_key;

  const res = await fetch(cfg.api_url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  let data;
  try { data = await res.json(); } catch { data = {}; }
  if (!res.ok || data.error || data.ok === false) {
    const msg = (data && (data.error || data.message)) || `CRM ${res.status}`;
    const err = new Error(msg);
    err.detail = data;
    throw err;
  }
  return data;
}

// Push one lead to the CRM. Creates a new order, or updates it when order_id exists
// (or force a create regardless). Returns { ok, action, orderId, amount }.
const syncing = new Set(); // one push at a time per chat, so an order is never created twice
export async function syncLeadToCrm(convId, opts = {}) {
  if (syncing.has(convId)) return { ok: false, skipped: 'busy' };
  syncing.add(convId);
  try { return await pushLead(convId, opts); } finally { syncing.delete(convId); }
}

async function pushLead(convId, { force = false }) {
  const cfg = getCrmSettingsRaw();
  if (!cfg.enabled) return { ok: false, skipped: 'crm_disabled' };
  if (!cfg.api_url || !cfg.api_key) return { ok: false, skipped: 'crm_unconfigured' };

  const lead = getLeadByConversation(convId);
  if (!lead) return { ok: false, skipped: 'no_lead' };
  if (!lead.phone || !String(lead.phone).trim()) return { ok: false, skipped: 'no_phone' };

  const conv = getConversation(convId);
  if (conv && conv.is_test) return { ok: false, skipped: 'test_chat' };
  const isUpdate = !force && !!lead.order_id;
  const body = buildOrderBody(lead, conv, cfg, { includeOrderId: isUpdate });

  const data = await postOrder(cfg, body);
  const orderId = String(data.orderId || lead.order_id || '');
  setLeadCrmResult(convId, {
    order_id: orderId,
    crm_status: data.status || (isUpdate ? 'updated' : 'created'),
    crm_amount: data.amount != null ? Number(data.amount) : null,
  });
  return { ok: true, action: isUpdate ? 'updated' : 'created', orderId, amount: data.amount };
}

// Auto-rule: when enabled + auto_create is on and the lead has BOTH phone and
// address but no CRM order yet, create the order. Safe to call often; never throws.
export async function maybeAutoSyncLead(convId) {
  try {
    const cfg = getCrmSettingsRaw();
    if (!cfg.enabled || !cfg.auto_create) return;
    const lead = getLeadByConversation(convId);
    if (!lead) return;
    if (lead.order_id) return; // already captured
    if (getOpenOrder(convId)) return; // the agent is still taking this order
    const hasPhone = !!(lead.phone && String(lead.phone).trim());
    const hasAddress = !!(lead.address && String(lead.address).trim());
    if (!hasPhone || !hasAddress) return;
    const r = await syncLeadToCrm(convId, { force: true });
    if (r.ok) {
      console.log(`[crm] auto-created order ${r.orderId} for conversation ${convId}`);
    }
  } catch (e) {
    console.error(`[crm] auto-sync error for ${convId}:`, e.message);
  }
}

// ---- Post-purchase order-status follow-up (SafeCommerce → customer) ----
// Ports the n8n "Decide Follow-up" logic: maps a CRM event to a Bengali Messenger
// message. Returns { send, message, tag, orderId, psid, channel, consignmentId, event }.
export function decideFollowup(payload) {
  const b = (payload && (payload.body || payload)) || {};
  const event = b.event || '';
  const data = b.data || {};
  const order = b.order || {};
  const orderId = b.orderId || order.id || '';
  const psid = String(order.contactRef || '');
  const channel = String(order.channel || '').toLowerCase();
  const consignmentId = String(order.consignmentId || '');
  const trackingUrl = consignmentId
    ? ('https://merchant.pathao.com/public-tracking?consignment_id=' + consignmentId)
    : '';

  let send = false;
  let message = '';
  const tag = 'POST_PURCHASE_UPDATE';

  if (event === 'order.note_changed') {
    const to = String(data.to || '');
    if (to && /কল|ধরে না|বন্ধ|পরে|ব্যস্ত|call|busy|later/i.test(to)) {
      send = true;
      message = 'আসসালামু আলাইকুম 🙂 অর্ডারটা কনফার্ম করতে কল দিয়েছিলাম, কিন্তু আপনাকে পাইনি। একটু জানাবেন কখন কল দিলে সুবিধা হয়? আপনার অর্ডারটা রেডি আছে 🌸';
    }
  } else if (event === 'order.status_changed') {
    const to = String(data.to || '').toLowerCase();
    if (to === 'confirmed') {
      send = true;
      message = 'সুখবর 🎉 আপনার অর্ডারটা প্যাকিং হয়ে গেছে, খুব শীঘ্রই কুরিয়ারে পাঠিয়ে দেওয়া হবে। একটু অপেক্ষা করুন 🌸';
    }
  } else if (event === 'order.courier_updated') {
    const phase = String(data.phase || '').toLowerCase();
    const st = String(data.status || data.event || '').toLowerCase();
    if (phase === 'delivered' || (!phase && stageOf(st) === 'delivered')) {
      send = true;
      message = 'আপনার অর্ডারটি হাতে পেয়েছেন জেনে ভালো লাগল 🥰 আমাদের থেকে নেওয়ার জন্য ধন্যবাদ! ব্যবহার নিয়ে কোনো প্রশ্ন থাকলে নিশ্চিন্তে জানাবেন 💪';
    } else if (phase === 'shipped') {
      send = true;
      message = 'আপনার অর্ডারটা কুরিয়ারে পাঠিয়ে দিয়েছি 🚚 শীঘ্রই আপনার কাছে পৌঁছে যাবে ইনশাআল্লাহ।' + (trackingUrl ? (' ট্র্যাক করুন: ' + trackingUrl) : '');
    } else if (phase === 'assigned_for_delivery') {
      send = true;
      message = 'আপনার অর্ডারটা আজ ডেলিভারির জন্য বের হয়েছে 📦 দয়া করে ফোনটা একটু খোলা রাখবেন, ডেলিভারি ম্যান কল দিতে পারেন 🙂';
    }
  }

  // Only Messenger is handled here (WhatsApp order updates go elsewhere).
  if (send && channel && channel !== 'messenger') send = false;

  return { send, message, tag, orderId, psid, channel, consignmentId, event };
}

// The order stage an event reports ('' when it reports none, e.g. a note change).
function orderStage(payload) {
  const b = (payload && (payload.body || payload)) || {};
  const data = b.data || {};
  if (b.event === 'order.status_changed') return String(data.to || '');
  if (b.event === 'order.courier_updated') return String(data.phase || data.status || '');
  return '';
}

// Handle one SafeCommerce webhook event end-to-end: decide → find customer/page →
// send the tagged Messenger message → log it into the inbox thread. Never throws.
export async function handleSafeCommerceEvent(payload) {
  const d = decideFollowup(payload);

  // Keep the order's latest stage on the lead so the bot can answer "আমার অর্ডার কই?".
  const known = d.orderId ? getLeadByOrderId(d.orderId) : null;
  const stage = orderStage(payload);
  if (known && stage && known.order_id === d.orderId) {
    setLeadCrmResult(known.conversation_id, { crm_status: stage });
    broadcast('lead', { id: known.id });
  }
  if (!d.send) return { ok: true, matched: false, reason: 'no_rule', event: d.event };

  // Find the lead/conversation this order maps to (created in the inbox, Phase 1).
  const lead = known;
  const psid = d.psid || (lead && lead.customer_id) || '';
  const pageId = lead && lead.page_id ? lead.page_id : '';
  const convId = lead && lead.conversation_id ? lead.conversation_id : '';

  if (!psid || !pageId) {
    return { ok: true, matched: false, reason: 'no_customer_or_page', orderId: d.orderId };
  }
  const page = getPageById(pageId);
  if (!page || !page.token) {
    return { ok: true, matched: false, reason: 'no_page_token', orderId: d.orderId };
  }

  // Inside 24h a normal message works; after that Meta only accepts tagged/template ones.
  const lastAt = convId ? getLastCustomerAt(convId) : null;
  const inWindow = !!lastAt && Date.now() - new Date(lastAt).getTime() < 24 * 3600_000;
  let result;
  try {
    registerOwnSend(convId, d.message, 'bot');
    result = inWindow
      ? await sendTextMessage(page, psid, d.message)
      : await sendTaggedMessage(page, psid, d.message, d.tag);
  } catch (e) {
    // Leave a note in the thread so staff can tell the customer another way.
    if (convId) {
      const why = inWindow ? e.message : 'কাস্টমারের শেষ মেসেজের ২৪ ঘণ্টা পার হয়ে গেছে';
      const note = {
        mid: 'sc_fail_' + d.event + '_' + Date.now(),
        conversation_id: convId,
        page_id: pageId,
        from_page: 1,
        sender_type: 'system',
        text: `⚠️ অর্ডার আপডেট কাস্টমারের কাছে যায়নি (${why})। যা পাঠানোর কথা ছিল: ${d.message}`,
        attachments: null,
        created_time: new Date().toISOString(),
      };
      insertMessageIfNew(note);
      broadcast('message', { conversation_id: convId, page_id: pageId, channel: 'messenger', messages: [note], incoming_count: 0 });
    }
    throw e;
  }

  // Log the outgoing update into the conversation so it shows in the inbox.
  if (convId) {
    const created_time = new Date().toISOString();
    const mid = (result && result.message_id) || 'sc_' + d.event + '_' + Date.now();
    const msg = {
      mid,
      conversation_id: convId,
      page_id: pageId,
      from_page: 1,
      sender_type: 'bot',
      text: d.message,
      attachments: null,
      created_time,
    };
    insertMessageIfNew(msg);
    touchConversationOnSend(convId, d.message, created_time);
    broadcast('message', { conversation_id: convId, page_id: pageId, channel: 'messenger', messages: [msg], incoming_count: 0 });
  }

  console.log(`[crm] sent ${d.event} follow-up for order ${d.orderId} → psid ${psid}`);
  return { ok: true, matched: true, sent: true, event: d.event, orderId: d.orderId };
}
