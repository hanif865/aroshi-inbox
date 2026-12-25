// Periodically pulls new messages from every configured page and stores them.
import { fetchConversations, fetchConversationByUser } from './graph.js';
import { broadcast } from './events.js';
import { scheduleAiReply } from './ai.js';
import { maybeAutoSyncLead } from './crm.js';
import { matchOwnSend } from './ownSends.js';
import { isSystemNotice } from './signals.js';
import {
  listPages,
  getConversation,
  countConversations,
  upsertConversation,
  incrementLocalUnread,
  insertMessageIfNew,
  upsertLead,
  setLeadPhoneIfEmpty,
  setConversationAdInfo,
} from './db.js';

const INTERVAL = (Number(process.env.POLL_INTERVAL_SECONDS) || 12) * 1000;
const CONV_LIMIT = Number(process.env.POLL_CONVERSATIONS) || 50;
const MSG_LIMIT = Number(process.env.POLL_MESSAGES_PER_CONVERSATION) || 25;

const BN = '০১২৩৪৫৬৭৮৯';
function normalizeDigits(s) {
  return (s || '').replace(/[০-৯]/g, (d) => String(BN.indexOf(d)));
}

// Extract a Bangladeshi mobile number (01XXXXXXXXX) from free text.
export function extractPhone(text) {
  const norm = normalizeDigits(text);
  const tokens = norm.replace(/[^\d]/g, ' ').split(/\s+/).filter(Boolean);
  for (let d of tokens) {
    if (/^88\d{11}$/.test(d)) d = d.slice(2);
    if (/^880\d{10}$/.test(d)) d = '0' + d.slice(3);
    if (/^1[3-9]\d{8}$/.test(d)) d = '0' + d;
    if (/^01[3-9]\d{8}$/.test(d)) return d;
  }
  const all = norm.replace(/\D/g, '');
  const m = all.match(/01[3-9]\d{8}/);
  return m ? m[0] : null;
}

function previewOf(m) {
  if (m && m.message) return m.message;
  if (m && m.attachments && (m.attachments.data || []).length) return '[অ্যাটাচমেন্ট]';
  return '';
}

export function storeMessages(pageId, convId, msgs, opts = {}) {
  const { trackUnread = false, lastReadAt = null, isNewConv = false, emitEvents = false } = opts;
  const sorted = msgs.slice().sort((a, b) => new Date(a.created_time) - new Date(b.created_time));
  let newIncoming = 0;
  let newFromPage = 0;
  const insertedMsgs = [];
  for (const m of sorted) {
    const fromPage = m.from && m.from.id === pageId ? 1 : 0;
    const atts = m.attachments && m.attachments.data ? m.attachments.data : null;
    const text = m.message || '';
    // A page-side message newly seen here is a human agent reply (the bot's own
    // sends are already stored under their mid, so they dedupe). Facebook's
    // ad-click story ("… replied to an ad") is a system marker, not an agent reply.
    let senderType = fromPage ? 'admin' : 'customer';
    // Facebook system notices + leftover automation notes arrive page-side but are NOT
    // human agent replies — mark them 'system' (shown as a centered note, not "admin").
    if (fromPage && isSystemNotice(text)) senderType = 'system';
    // An echo of our own send that beat the send call's response is still the bot's.
    else if (fromPage) senderType = matchOwnSend(convId, text) || 'admin';
    const inserted = insertMessageIfNew({
      mid: m.id,
      conversation_id: convId,
      page_id: pageId,
      from_page: fromPage,
      sender_type: senderType,
      text,
      attachments: atts ? JSON.stringify(atts) : null,
      created_time: m.created_time,
    });
    if (inserted) {
      if (senderType === 'admin') newFromPage++;
      insertedMsgs.push({
        mid: m.id,
        conversation_id: convId,
        page_id: pageId,
        from_page: fromPage,
        sender_type: senderType,
        text,
        attachments: atts,
        created_time: m.created_time,
      });
    }
    if (inserted && !fromPage) {
      const phone = extractPhone(m.message || '');
      if (phone) { setLeadPhoneIfEmpty(convId, phone); maybeAutoSyncLead(convId); }
      // Detect shared ad post / product card from Messenger polling if present
      const share = m.shares && Array.isArray(m.shares.data) && m.shares.data[0];
      if (share && (share.name || share.link || share.id)) {
        setConversationAdInfo(convId, {
          ad_id: share.id || '',
          ad_title: share.name || share.description || 'Facebook Ad / Post',
          ad_url: share.link || '',
          ad_source: 'fb_share',
        });
      }
      if (trackUnread) {
        if (isNewConv) {
          newIncoming++;
        } else if (!lastReadAt || new Date(m.created_time) > new Date(lastReadAt)) {
          newIncoming++;
        }
      }
    }
  }
  if (trackUnread && newIncoming > 0) {
    incrementLocalUnread(convId, newIncoming);
  }
  if (emitEvents && insertedMsgs.length > 0) {
    broadcast('message', {
      conversation_id: convId,
      page_id: pageId,
      messages: insertedMsgs,
      incoming_count: newIncoming,
    });
    if (newIncoming > 0) {
      scheduleAiReply(convId);
    }
  }
  return { newIncoming, newFromPage };
}

// Real-time path for the webhook: resolve + sync ONE conversation (the thread
// this page has with `psid`) via the same storage pipeline polling uses. Returns
// { convId, newIncoming, newFromPage, customerName } or null if the thread isn't found.
export async function syncOneConversation(page, psid, msgLimit = 25) {
  const c = await fetchConversationByUser(page, psid, msgLimit);
  if (!c) return null;
  const existing = getConversation(c.id);
  const parts = (c.participants && c.participants.data) || [];
  const cust = parts.find((p) => p.id !== page.id) || {};
  const msgs = (c.messages && c.messages.data) || [];
  const sorted = msgs.slice().sort((a, b) => new Date(a.created_time) - new Date(b.created_time));
  const last = sorted[sorted.length - 1];

  upsertConversation({
    id: c.id,
    page_id: page.id,
    customer_id: cust.id || psid,
    customer_name: cust.name || cust.id || 'Unknown',
    last_message_at: c.updated_time,
    last_message_text: previewOf(last),
    last_from_page: last && last.from && last.from.id === page.id ? 1 : 0,
    unread: c.unread_count || 0,
  });
  upsertLead({ conversation_id: c.id, page_id: page.id, customer_id: cust.id || psid, customer_name: cust.name || '' });
  const { newIncoming, newFromPage } = storeMessages(page.id, c.id, msgs, {
    trackUnread: true,
    lastReadAt: existing ? existing.last_read_at : null,
    isNewConv: !existing,
    emitEvents: true,
  });
  return { convId: c.id, newIncoming, newFromPage, customerName: cust.name || '' };
}

async function pollPage(page, hadExistingConvs) {
  const convs = await fetchConversations(page, CONV_LIMIT, MSG_LIMIT);
  for (const c of convs) {
    const existing = getConversation(c.id);
    const parts = (c.participants && c.participants.data) || [];
    const cust = parts.find((p) => p.id !== page.id) || {};
    const msgs = (c.messages && c.messages.data) || [];
    const sorted = msgs.slice().sort((a, b) => new Date(a.created_time) - new Date(b.created_time));
    const last = sorted[sorted.length - 1];

    upsertConversation({
      id: c.id,
      page_id: page.id,
      customer_id: cust.id || '',
      customer_name: cust.name || cust.id || 'Unknown',
      last_message_at: c.updated_time,
      last_message_text: previewOf(last),
      last_from_page: last && last.from && last.from.id === page.id ? 1 : 0,
      unread: c.unread_count || 0,
    });
    upsertLead({ conversation_id: c.id, page_id: page.id, customer_id: cust.id || '', customer_name: cust.name || '' });
    // Only count local unread when updating an already-known conversation or when a brand-new conversation arrives after initial sync.
    const shouldTrackUnread = !!existing || hadExistingConvs;
    storeMessages(page.id, c.id, msgs, {
      trackUnread: shouldTrackUnread,
      lastReadAt: existing ? existing.last_read_at : null,
      isNewConv: !existing,
      emitEvents: hadExistingConvs || !!existing,
    });
  }
  return convs.length;
}

let running = false;
async function pollOnce() {
  const pages = listPages(); // read fresh each cycle — pages added in the UI are picked up automatically
  const hadExistingConvs = countConversations() > 0;
  let total = 0;
  for (const page of pages) {
    try {
      total += await pollPage(page, hadExistingConvs);
      pollStatus.last_at = new Date().toISOString();
      pollStatus.last_error = '';
    } catch (e) {
      pollStatus.last_error = `${page.name}: ${e.message}`;
      console.error(`[poll] ${page.name} (${page.id}): ${e.message}`);
    }
  }
  return { pages: pages.length, convs: total };
}

const pollStatus = { enabled: true, last_at: null, last_error: '' };
export function getPollStatus() {
  return { ...pollStatus };
}

export function startPoller() {
  if (String(process.env.POLLER_ENABLED || '').toLowerCase() === 'false') {
    pollStatus.enabled = false;
    console.log('[poll] ব্যাকআপ পোলার বন্ধ (webhook-only মোড) — চালু করতে POLLER_ENABLED=true দিন।');
    return;
  }
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const { pages, convs } = await pollOnce();
      if (pages === 0) console.log('[poll] কোনো পেজ যোগ করা হয়নি — UI থেকে পেজ যোগ করুন।');
      else console.log(`[poll] ${new Date().toISOString()} — ${pages} page(s), ${convs} conversations synced`);
    } catch (e) {
      console.error('[poll] error:', e.message);
    } finally {
      running = false;
    }
  };
  run();
  setInterval(run, INTERVAL);
}
