// Re-engage sales nudge scheduler — sends ONE gentle follow-up to customers who
// inquired, got a reply, then went quiet without ordering.
// Replaces the n8n "Dizara — Re-engage Follow-up" workflow.
import {
  getNudgeSettingsRaw,
  getNudgeCandidates,
  markNudged,
  getPageById,
  getConversation,
  getOpenOrder,
  productsForPage,
  saveOpenOrder,
  shopForPage,
  insertMessageIfNew,
  touchConversationOnSend,
} from './db.js';
import { sendTextMessage } from './graph.js';
import { isStopping, whileBusy } from './busy.js';
import { broadcast } from './events.js';
import { registerOwnSend } from './ownSends.js';
import { deliveryCharge, itemsText, mergeOrder, money, orderTotals } from './catalog.js';
import { sendForm } from './outbound.js';
import { firstName } from './persona.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// {g} is the customer's name. Without one it goes, with the comma that followed it.
export function nudgeText(template, name) {
  const first = firstName(name);
  return first ? template.replaceAll('{g}', first)
    : template.replace(/\{g\}\s*[,،]?/g, '').replace(/\s+/g, ' ').trim();
}

function pickTemplate(templatesText) {
  const list = String(templatesText || '')
    .split('\n')
    .map((t) => t.trim())
    .filter(Boolean);
  if (!list.length) return 'হ্যালো {g} 🙂 আমাদের প্রোডাক্টটা নিয়ে কিছু জানতে চান?';
  return list[Math.floor(Math.random() * list.length)];
}

// The unfinished order at today's price and stock, or null when that is no longer possible.
function currentOrder(c) {
  const draft = getOpenOrder(c.id);
  if (!draft || !draft.items.length) return null;
  const { order, problems, details } = mergeOrder(draft, { items: [] }, { products: productsForPage(c.page_id) });
  return problems.length || details.length || !order.items.length ? null : order;
}

// Half an order is worth more than a general hello: say what is in it and give the form.
async function remindOrder(c, order, shop) {
  const { total } = orderTotals(order, shop);
  const known = deliveryCharge(shop, order.zone) != null; // the area decides the delivery charge
  const first = firstName(c.customer_name);
  const text = `${first ? first + ', ' : ''}আপনার অর্ডারটা এখনো শেষ হয়নি: ${itemsText(order)}${known ? `, ডেলিভারিসহ মোট ${money(total)}` : ''}। নিতে চাইলে বাকিটুকু দিয়ে দিন 🙂`;
  await sendForm({ ...getConversation(c.id), sent_by: 'nudge' }, text, saveOpenOrder(c.id, order)); // saving gives an old order its form
}

const OPEN = 8; const CLOSE = 23; // nobody is woken at night
const CLOSED_HOURS = 24 - CLOSE + OPEN;
const hourInDhaka = () => Number(new Date().toLocaleString('en-GB', { timeZone: 'Asia/Dhaka', hour: '2-digit', hour12: false }));

export async function runNudgeCycle(s, { hour = hourInDhaka() } = {}) {
  if (hour >= CLOSE || hour < OPEN) return 0;
  const now = Date.now();
  const minIso = new Date(now - Number(s.min_minutes || 12) * 60000).toISOString();
  // The closed night does not use up the limit: who stopped at 23:30 is reminded at 8.
  const limitHours = Number(s.max_hours || 6);
  const maxHours = limitHours > hour - OPEN ? limitHours + CLOSED_HOURS : limitHours;
  const maxIso = new Date(now - maxHours * 3600000).toISOString();
  const candidates = getNudgeCandidates({ minIso, maxIso, limit: Number(s.batch_limit || 25) });
  if (!candidates.length) return 0;

  let sent = 0;
  for (const c of candidates) {
    if (isStopping()) break;
    // The batch takes a while: skip whoever wrote or was answered since it was read.
    const fresh = getConversation(c.id);
    if (!fresh || !fresh.last_from_page || fresh.last_message_at !== c.last_message_at) continue;
    markNudged(c.id); // before sending, so a crash or an error can never make it two
    const page = getPageById(c.page_id);
    if (!page || !page.token) continue;
    const order = currentOrder(c);
    const text = nudgeText(pickTemplate(s.templates), c.customer_name);
    try {
      if (order) {
        await whileBusy(() => remindOrder(c, order, shopForPage(c.page_id)));
        sent++;
        continue;
      }
      registerOwnSend(c.id, text, 'nudge');
      const result = await whileBusy(() => sendTextMessage(page, c.customer_id, text));
      const created_time = new Date().toISOString();
      // Facebook's own id, so the echo / next poll is recognised as this same message.
      const mid = (result && result.message_id) || 'nudge_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
      const msg = { mid, conversation_id: c.id, page_id: c.page_id, from_page: 1, sender_type: 'nudge', text, attachments: null, created_time };
      insertMessageIfNew(msg);
      touchConversationOnSend(c.id, text, created_time);
      broadcast('message', { conversation_id: c.id, page_id: c.page_id, channel: 'messenger', messages: [msg], incoming_count: 0 });
      sent++;
    } catch (e) {
      console.error(`[nudge] send failed for ${c.id}:`, e.message);
    } finally {
      await sleep(400); // gentle pacing to avoid Graph API bursts
    }
  }
  if (sent) console.log(`[nudge] sent ${sent} re-engage message(s)`);
  return sent;
}

let lastRunMs = 0;
let ticking = false;

export function startNudger() {
  // Fixed 60s tick; each run honours the configured interval and enabled flag.
  setInterval(async () => {
    if (ticking) return;
    ticking = true;
    try {
      const s = getNudgeSettingsRaw();
      if (!s.enabled) return;
      const intervalMs = Math.max(1, Number(s.interval_minutes || 5)) * 60000;
      if (Date.now() - lastRunMs < intervalMs) return;
      lastRunMs = Date.now();
      await runNudgeCycle(s);
    } catch (e) {
      console.error('[nudge] cycle error:', e.message);
    } finally {
      ticking = false;
    }
  }, 60000);
  console.log('[nudge] re-engage scheduler started (checks every 60s)');
}
