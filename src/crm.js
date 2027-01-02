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
  closeLeadOrder,
  getDueLeads,
  getLeadsInCrm,
  getLeadsWithOrder,
  noteCrmEvent,
  getOpenOrder,
  getPageById,
  setLeadCrmResult,
  setLeadCrmState,
  setLeadPhoneIfEmpty,
  insertMessageIfNew,
  touchConversationOnSend,
} from './db.js';
import { sendTaggedMessage, sendTextMessage } from './graph.js';
import { broadcast } from './events.js';
import { registerOwnSend } from './ownSends.js';
import { orderGroups } from './catalog.js';
import { isStopping, whileBusy } from './busy.js';
import { classifyConversation, extractPhone } from './signals.js';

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
  // Nothing confirmed yet: what the customer has picked so far is the best guess.
  const open = conv && !lead.order_id && getOpenOrder(conv.id);
  const order = open && open.items.length ? open : conv && getLastConfirmedOrder(conv.id);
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
    return [{ code: i.code || 'P' + i.product_id, name: i.name, unitPrice: unitPriceFor(order === open ? i.qty : qty, lead, { unit_price: i.price, qty_prices: i.qty_prices }), qty: order === open ? i.qty : qty }];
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
    note: lead.note || (lead.crm_early ? earlyNote(lead, conv) : 'Inbox order'),
    items: buildOrderItems(lead, conv, cfg),
  };
  // Without this the CRM cannot message the customer by itself: a number alone is not an order yet.
  if (lead.crm_early) delete body.contactRef;
  if (includeOrderId && lead.order_id) body.orderId = lead.order_id;
  return body;
}

// What the person calling should know about an entry that came from a number alone. It is written
// once and never changed, so it says nothing that a later message can make untrue.
// The customer's own words are only needed while nobody has read the address out of them.
function earlyNote(lead, conv) {
  const page = getPageById(lead.page_id);
  const said = String(lead.phone_said || '').replace(/\s+/g, ' ').trim();
  const { wish } = JSON.parse(lead.chat_details || '{}');
  return [
    `ইনবক্স থেকে নম্বর${page ? ` (${page.name})` : ''}`,
    conv && conv.ad_title ? `অ্যাড: ${conv.ad_title}` : '',
    wish ? `অনুরোধ: ${wish}` : '',
    !lead.address && hasWords(said) ? `কাস্টমার লিখেছেন: ${said.slice(0, 300)}` : '',
  ].filter(Boolean).join('। ');
}

async function postOrder(cfg, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (cfg.store_id) headers['X-Store-Id'] = cfg.store_id;
  if (cfg.api_key) headers[cfg.auth_header || 'Authorization'] = cfg.api_key;

  const res = await fetch(cfg.api_url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  let data;
  try { data = await res.json(); } catch { data = {}; }
  if (!res.ok || data.error || data.ok === false) {
    const msg = (data && (data.error || data.message)) || `CRM ${res.status}`;
    const err = new Error(msg);
    err.detail = data;
    err.status = res.status;
    throw err;
  }
  return data;
}

// The parts of a lead the CRM keeps. Compared with what it was last told, they show what changed.
const forCrm = (lead) => ({
  customerName: String(lead.customer_name || '').trim(),
  phone: String(lead.phone || '').trim(),
  address: String(lead.address || '').trim(),
  size: String(lead.size || '').trim(),
  color: String(lead.color || '').trim(),
  qty: Math.max(1, Number(lead.qty) || 1),
  unitPrice: Number(lead.unit_price) || 0,
});

const DAY = 24 * 3600_000;
// Still on its way, as far as anyone has told us. Silence for a month means it is over.
const isRunning = (lead) => !!lead.order_id && !['delivered', 'cancelled'].includes(stageOf(lead.crm_status))
  && !['done', 'cancelled'].includes(lead.status) && Date.now() - new Date(lead.crm_synced_at).getTime() < 30 * DAY;

const phoneOf = (lead) => extractPhone(lead.phone) || String(lead.phone || '').trim();
// Another chat of the same person whose order is still running.
function sameNumber(lead, { early = false } = {}) {
  const phone = phoneOf(lead);
  return getLeadsInCrm(new Date(Date.now() - 30 * DAY).toISOString())
    .find((l) => l.conversation_id !== lead.conversation_id && isRunning(l) && (!early || l.crm_early) && phoneOf(l) === phone);
}
const DETAILS = ['address', 'size', 'color'];

function changesFor(lead, conv, cfg) {
  if (!lead.crm_sent) return null; // pushed before this was kept: staff decide
  const told = JSON.parse(lead.crm_sent);
  const changed = Object.entries(forCrm(lead)).filter(([k, v]) => v && v !== told[k]);
  if (!changed.length) return null;
  const { qty, unitPrice, ...fields } = Object.fromEntries(changed);
  return { orderId: lead.order_id, ...fields, ...(qty || unitPrice ? { items: buildOrderItems(lead, conv, cfg) } : {}) };
}

// Push one lead to the CRM. Creates a new order, or updates it when order_id exists
// (or force a create regardless). Returns { ok, action, orderId, amount }.
//   auto:  no one pressed anything. An update carries only what changed, so work done in the CRM stays.
//   final: the customer confirmed this order in the chat.
const turns = new Map(); // one push at a time per chat and per number, so an order is never created twice
export function syncLeadToCrm(convId, opts = {}) {
  const lead = getLeadByConversation(convId);
  const keys = [convId, 'phone:' + ((lead && phoneOf(lead)) || convId)];
  const run = Promise.allSettled(keys.map((k) => turns.get(k))).then(() => whileBusy(() => pushLead(convId, opts)));
  for (const k of keys) turns.set(k, run);
  const done = () => { for (const k of keys) if (turns.get(k) === run) turns.delete(k); };
  run.then(done, done);
  return run;
}

async function pushLead(convId, { force = false, auto = false, final = false }) {
  const cfg = getCrmSettingsRaw();
  if (!cfg.enabled) return { ok: false, skipped: 'crm_disabled' };
  if (!cfg.api_url || !cfg.api_key) return { ok: false, skipped: 'crm_unconfigured' };

  let lead = getLeadByConversation(convId);
  if (!lead) return { ok: false, skipped: 'no_lead' };
  if (!lead.phone || !String(lead.phone).trim()) return { ok: false, skipped: 'no_phone' };

  const conv = getConversation(convId);
  if (conv && conv.is_test) return { ok: false, skipped: 'test_chat' };
  // The same number is already in the CRM from another chat: this chat joins that order.
  // An order the customer confirmed is theirs alone, so a second confirmed one never replaces it.
  const other = !force && !lead.order_id && (auto || final) && sameNumber(lead, { early: final });
  if (other) {
    const told = JSON.parse(other.crm_sent || '{}');
    setLeadCrmResult(convId, { order_id: other.order_id, crm_status: other.crm_status, crm_amount: other.crm_amount });
    // Only what this chat adds is news for the CRM; its name and quantity are not.
    setLeadCrmState(convId, {
      crm_early: other.crm_early, crm_event_at: other.crm_event_at,
      crm_sent: JSON.stringify({ ...forCrm(lead), ...Object.fromEntries(DETAILS.map((k) => [k, told[k] || ''])) }),
    });
    console.log(`[crm] conversation ${convId} joins order ${other.order_id} (same number)`);
    lead = getLeadByConversation(convId);
  }
  const isUpdate = !force && !!lead.order_id;
  if (final) for (const l of [lead, ...getLeadsWithOrder(lead.order_id)]) setLeadCrmState(l.conversation_id, { crm_early: 0 });
  else if (auto && !isUpdate) setLeadCrmState(convId, { crm_early: 1 });
  lead = getLeadByConversation(convId);

  const body = auto && isUpdate ? changesFor(lead, conv, cfg) : buildOrderBody(lead, conv, cfg, { includeOrderId: isUpdate });
  if (!body) {
    setLeadCrmState(convId, { crm_due: null, crm_tries: 0, crm_error: null });
    return other ? { ok: true, action: 'joined', orderId: lead.order_id } : { ok: false, skipped: 'unchanged' };
  }

  let data;
  let created = !isUpdate;
  try {
    data = await postOrder(cfg, body);
  } catch (e) {
    // The entry was already closed or deleted in the CRM, but the customer has just ordered.
    // An entry the CRM no longer has cannot be joined either.
    if (!isUpdate || !(final ? [404, 409] : other ? [404] : []).includes(e.status)) throw e;
    data = await postOrder(cfg, buildOrderBody(lead, conv, cfg));
    created = true;
    setLeadCrmState(convId, { prev_order_ids: (lead.prev_order_ids || ',') + lead.order_id + ',' });
  }
  const orderId = String(data.orderId || lead.order_id || '');
  setLeadCrmResult(convId, {
    order_id: orderId,
    // The bot speaks from this, and a number alone is not an order it may talk about.
    crm_status: lead.crm_early ? '' : data.status || (created ? 'created' : 'updated'),
    crm_amount: data.amount != null ? Number(data.amount) : null,
  });
  setLeadCrmState(convId, { crm_due: null, crm_tries: 0, crm_error: null, crm_sent: JSON.stringify(forCrm(lead)) });
  return { ok: true, action: created ? 'created' : 'updated', orderId, amount: data.amount };
}

const autoOn = () => { const c = getCrmSettingsRaw(); return !!(c.enabled && c.auto_create); };

const hasWords = (text) => /[\p{L}\p{M}]{2}/u.test(text || '');
let readFirst = async () => {};
export const onNumberWithWords = (fn) => { readFirst = fn; }; // details.js, which needs this file itself

// The customer typed a number: keep it, and have it in the CRM right away. When there is more in
// that message, the name and address are read first (seconds), so the order is complete from the start.
// Old messages that only now arrive (a page just connected) are not news.
export async function phoneGiven(convId, { phone, text, at }) {
  setLeadPhoneIfEmpty(convId, phone);
  const conv = getConversation(convId);
  const lead = getLeadByConversation(convId);
  if (!autoOn() || !lead || (conv && conv.is_test)) return;
  if (Date.now() - new Date(at).getTime() > DAY) return;
  if (lead.order_id) {
    if (isRunning(lead) || classifyConversation(conv, lead, [{ from_page: 0, text }]).complaint) return;
    closeLeadOrder(convId); // bought before, and is back
  }
  setLeadCrmState(convId, { crm_due: new Date().toISOString(), crm_tries: 0, phone_said: text || '' });
  if (hasWords(text)) await readFirst(convId, at);
  return maybeAutoSyncLead(convId);
}

const WAITS = [1, 2, 5, 15, 30, 60]; // minutes before the next try; then hourly for a week
const MAX_TRIES = 170;
const REFUSED = { 404: 'অর্ডারটা CRM-এ আর নেই', 409: 'CRM-এ এই অর্ডার আর বদলানো যায় না, সেখানে হাতে ঠিক করুন' };

// Sends what the CRM does not have yet: a number just typed, or a detail filled in later.
// Safe to call often; never throws.
export async function maybeAutoSyncLead(convId) {
  if (!autoOn()) return;
  const lead = getLeadByConversation(convId);
  if (!lead) return;
  const has = (v) => !!String(v || '').trim();
  const complete = has(lead.phone) && has(lead.address) && !getOpenOrder(convId); // staff filled it in
  if (!lead.order_id && !lead.crm_due && !complete) return;
  try {
    const r = await syncLeadToCrm(convId, { auto: true });
    if (r.ok) {
      console.log(`[crm] ${r.action} order ${r.orderId} for conversation ${convId}`);
      broadcast('lead', { conversation_id: convId });
    } else if (['no_phone', 'test_chat'].includes(r.skipped)) setLeadCrmState(convId, { crm_due: null });
  } catch (e) {
    const now = getLeadByConversation(convId);
    const tries = (now.crm_tries || 0) + 1;
    const passing = !e.status || e.status >= 500 || [401, 403, 408, 425, 429].includes(e.status);
    const wait = WAITS[Math.min(tries, WAITS.length) - 1] * 60_000;
    setLeadCrmState(convId, {
      crm_tries: tries,
      crm_due: passing && tries < MAX_TRIES ? new Date(Date.now() + wait).toISOString() : null,
      crm_error: (now.order_id && REFUSED[e.status]) || `CRM: ${e.message}`,
    });
    console.error(`[crm] auto-sync error for ${convId} (try ${tries}):`, e.message);
    broadcast('lead', { conversation_id: convId });
  }
}

let retrying = false;
export async function retryDueLeads() {
  if (retrying || isStopping()) return;
  retrying = true;
  try {
    for (const id of getDueLeads(new Date().toISOString())) {
      if (isStopping()) return;
      await maybeAutoSyncLead(id);
    }
  } finally { retrying = false; }
}
export function startCrmRetries() {
  const run = () => retryDueLeads().catch((e) => console.error('[crm] retry error:', e.message));
  setTimeout(run, 5000).unref();
  setInterval(run, 60_000).unref();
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

// What each step in the CRM means in our own orders tab.
const LEAD_STATUS = { placed: 'new', confirmed: 'confirmed', shipped: 'confirmed', delivered: 'done', cancelled: 'cancelled' };

// Keeps a chat's order as the CRM has it. News can come late or twice: older news is dropped.
function takeNews(lead, payload) {
  const b = payload.body || payload;
  const at = b.at ? new Date(b.at).toISOString() : new Date().toISOString();
  if (lead.crm_event_at && at < lead.crm_event_at) return;
  const next = { crm_event_at: at };
  const stage = orderStage(payload);
  if (stage) {
    next.crm_status = stage;
    const status = LEAD_STATUS[stageOf(stage)];
    // "Placed" says nothing about calls staff noted here; it only reopens an order that was further on.
    if (status && !(status === 'new' && lead.status === 'contacted')) next.status = status;
  }
  // An address staff wrote in the CRM, unless one written here is newer.
  const told = JSON.parse(lead.crm_sent || '{}');
  const address = String((b.order && b.order.address) || '').trim();
  if (address && lead.crm_sent && at > lead.crm_synced_at && String(lead.address || '').trim() === (told.address || '')) {
    Object.assign(next, { address, crm_sent: JSON.stringify({ ...told, address }) });
  }
  setLeadCrmState(lead.conversation_id, next);
  broadcast('lead', { id: lead.id });
}

// Handle one SafeCommerce webhook event end-to-end: decide → find customer/page →
// send the tagged Messenger message → log it into the inbox thread. Never throws.
export async function handleSafeCommerceEvent(payload) {
  const d = decideFollowup(payload);
  noteCrmEvent();

  // Keep the order's latest stage on the lead so the bot can answer "আমার অর্ডার কই?".
  const known = d.orderId ? getLeadByOrderId(d.orderId) : null;
  for (const lead of getLeadsWithOrder(d.orderId)) takeNews(lead, payload);
  if (!d.send) return { ok: true, matched: false, reason: 'no_rule', event: d.event };
  if (!getCrmSettingsRaw().notify_customer) return { ok: true, matched: false, reason: 'notify_off', orderId: d.orderId };
  if (known && known.crm_early && known.order_id === d.orderId) return { ok: true, matched: false, reason: 'number_only', orderId: d.orderId };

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
