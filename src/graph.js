// Thin wrapper around the Facebook Graph API (Messenger), per page.
import { GRAPH_VERSION } from './config.js';
import { OWN_TAG } from './ownSends.js';
import { fetchTrusted } from './security.js';

const V = GRAPH_VERSION;
const BASE = 'https://graph.facebook.com';
const MSG_FIELDS =
  'id,message,from,created_time,attachments{mime_type,name,file_url,image_data,video_data},shares{id,link,name,description}';

async function graphGet(url) {
  const res = await fetch(url);
  let data;
  try { data = await res.json(); } catch { data = {}; }
  if (!res.ok || data.error) {
    const msg = (data.error && data.error.message) || res.statusText || 'Graph error';
    const err = new Error(msg);
    err.detail = data.error || data;
    throw err;
  }
  return data;
}

// Recent conversations with their recent messages (one poll pass) for one page.
export async function fetchConversations(page, limit = 50, msgLimit = 25) {
  const fields = `participants,updated_time,unread_count,messages.limit(${msgLimit}){${MSG_FIELDS}}`;
  const url =
    `${BASE}/${V}/${page.id}/conversations` +
    `?platform=messenger&fields=${encodeURIComponent(fields)}` +
    `&limit=${limit}&access_token=${encodeURIComponent(page.token)}`;
  const data = await graphGet(url);
  return data.data || [];
}

// The single conversation (thread) a page has with one customer PSID, with its
// recent messages — used by the webhook to resolve+sync one thread in real time.
// Returns the conversation object (participants + messages) or null.
export async function fetchConversationByUser(page, psid, msgLimit = 25) {
  const fields = `participants,updated_time,unread_count,messages.limit(${msgLimit}){${MSG_FIELDS}}`;
  const url =
    `${BASE}/${V}/${page.id}/conversations` +
    `?platform=messenger&user_id=${encodeURIComponent(psid)}` +
    `&fields=${encodeURIComponent(fields)}` +
    `&access_token=${encodeURIComponent(page.token)}`;
  const data = await graphGet(url);
  return (data.data && data.data[0]) || null;
}

// Which webhook fields each app subscribed to this page receives (read-only check).
export async function fetchSubscribedApps(page) {
  const url = `${BASE}/${V}/${page.id}/subscribed_apps` +
    `?fields=name,subscribed_fields&access_token=${encodeURIComponent(page.token)}`;
  const data = await graphGet(url);
  return data.data || [];
}

// Older messages for one conversation (on-demand backfill).
export async function fetchConversationMessages(page, convId, limit = 100) {
  const url =
    `${BASE}/${V}/${encodeURIComponent(convId)}/messages` +
    `?fields=${encodeURIComponent(MSG_FIELDS)}` +
    `&limit=${limit}&access_token=${encodeURIComponent(page.token)}`;
  const data = await graphGet(url);
  return data.data || [];
}

// Follow paging.next until the list is exhausted (full history). Returns all rows.
async function graphGetAll(firstUrl, { cap = 200000, maxPages = 5000 } = {}) {
  let url = firstUrl;
  const out = [];
  let pages = 0;
  while (url && out.length < cap && pages < maxPages) {
    pages++;
    const data = await graphGet(url);
    if (Array.isArray(data.data)) out.push(...data.data);
    url = (data.paging && data.paging.next) ? data.paging.next : null;
  }
  return out;
}

// EVERY conversation (metadata only) for a page — paginated to the very first one.
export async function fetchAllConversations(page, pageSize = 100) {
  const fields = 'participants,updated_time,unread_count,message_count';
  const url =
    `${BASE}/${V}/${page.id}/conversations` +
    `?platform=messenger&fields=${encodeURIComponent(fields)}` +
    `&limit=${pageSize}&access_token=${encodeURIComponent(page.token)}`;
  return graphGetAll(url);
}

// EVERY message for one conversation — paginated to the very first message.
export async function fetchAllConversationMessages(page, convId, pageSize = 100) {
  const url =
    `${BASE}/${V}/${encodeURIComponent(convId)}/messages` +
    `?fields=${encodeURIComponent(MSG_FIELDS)}` +
    `&limit=${pageSize}&access_token=${encodeURIComponent(page.token)}`;
  return graphGetAll(url);
}

// Send a plain-text message to a customer PSID from a specific page.
// `options` ({ title, payload, image_url? }) become tappable quick replies under it (Messenger allows 13 of 20 characters).
export async function sendTextMessage(page, psid, text, options = []) {
  const message = { text };
  if (options.length) {
    message.quick_replies = options.slice(0, 13).map((o) => ({
      content_type: 'text', title: o.title.slice(0, 20), payload: o.payload || 'AI_OPTION', ...(o.image_url ? { image_url: o.image_url } : {}),
    }));
  }
  return postMessage(page, psid, { messaging_type: 'RESPONSE', message });
}

// Text with one button that opens a page inside Messenger.
export async function sendLinkButton(page, psid, { text, title, url }) {
  const button = { type: 'web_url', title: title.slice(0, 20), url, webview_height_ratio: 'tall' };
  return postMessage(page, psid, {
    messaging_type: 'RESPONSE',
    message: { attachment: { type: 'template', payload: { template_type: 'button', text: text.slice(0, 640), buttons: [button] } } },
  });
}

// Product cards side by side. Each: { title, subtitle, image_url?, buttons: [{ title, payload }] }
export async function sendCardsMessage(page, psid, cards) {
  return postMessage(page, psid, { messaging_type: 'RESPONSE', message: cardsPayload(cards) });
}

function cardsPayload(cards) {
  const elements = cards.slice(0, 10).map((c) => ({
    title: c.title.slice(0, 80),
    ...(c.subtitle ? { subtitle: c.subtitle.slice(0, 80) } : {}),
    ...(c.image_url ? { image_url: c.image_url } : {}),
    ...(c.buttons.length ? { buttons: c.buttons.map((b) => ({ type: 'postback', title: b.title.slice(0, 20), payload: b.payload })) } : {}),
  }));
  return { attachment: { type: 'template', payload: { template_type: 'generic', elements } } };
}

// ---- posts and comments ----
export async function fetchPost(page, postId) {
  return graphGet(`${BASE}/${V}/${encodeURIComponent(postId)}?fields=message,permalink_url,full_picture&access_token=${encodeURIComponent(page.token)}`);
}

export async function replyToComment(page, commentId, message) {
  return postJson(`${BASE}/${V}/${encodeURIComponent(commentId)}/comments?access_token=${encodeURIComponent(page.token)}`, { message });
}

// The single private message Facebook allows per comment. Returns { recipient_id, message_id }.
export async function sendPrivateReply(page, commentId, { text, cards }) {
  return postJson(`${BASE}/${V}/${page.id}/messages?access_token=${encodeURIComponent(page.token)}`, {
    recipient: { comment_id: commentId },
    message: { ...(cards ? cardsPayload(cards) : { text }), metadata: OWN_TAG },
  });
}

// 'mark_seen' | 'typing_on' | 'typing_off'
export async function sendSenderAction(page, psid, action) {
  return postMessage(page, psid, { sender_action: action });
}

async function postMessage(page, psid, payload) {
  if (!psid) throw new Error('কাস্টমার আইডি পাওয়া যায়নি।');
  return postJson(`${BASE}/${V}/${page.id}/messages?access_token=${encodeURIComponent(page.token)}`, { recipient: { id: psid }, ...payload });
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let data;
  try { data = await res.json(); } catch { data = {}; }
  if (!res.ok || data.error) {
    throw new Error((data.error && data.error.message) || 'মেসেজ পাঠানো যায়নি।');
  }
  return data;
}

// Send a message with a Messenger message tag (e.g. POST_PURCHASE_UPDATE) outside the
// 24-hour window. Meta retired this tag in April 2026 (error code 100), so callers must
// expect a failure; utility message templates are the replacement.
export async function sendTaggedMessage(page, psid, text, tag = 'POST_PURCHASE_UPDATE') {
  if (!psid) throw new Error('কাস্টমার আইডি পাওয়া যায়নি।');
  const url = `${BASE}/${V}/${page.id}/messages?access_token=${encodeURIComponent(page.token)}`;
  const body = {
    recipient: { id: psid },
    messaging_type: 'MESSAGE_TAG',
    tag,
    message: { text },
  };
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let data;
  try { data = await res.json(); } catch { data = {}; }
  if (!res.ok || data.error) {
    throw new Error((data.error && data.error.message) || 'মেসেজ পাঠানো যায়নি।');
  }
  return data;
}

// Send an image / audio / video / file directly via multipart/form-data to Graph Send API.
export async function sendMediaMessage(page, psid, { buffer, filename, mimeType }) {
  if (!psid) throw new Error('কাস্টমার আইডি পাওয়া যায়নি।');
  const mime = (mimeType || 'application/octet-stream').toLowerCase();
  let attType = 'file';
  if (mime.startsWith('image/')) attType = 'image';
  else if (mime.startsWith('video/')) attType = 'video';
  else if (mime.startsWith('audio/')) attType = 'audio';

  const form = new FormData();
  form.append('recipient', JSON.stringify({ id: psid }));
  form.append('messaging_type', 'RESPONSE');
  form.append('message', JSON.stringify({
    attachment: { type: attType, payload: { is_reusable: true } },
  }));
  form.append('filedata', new Blob([buffer], { type: mime }), filename || 'upload');

  const url = `${BASE}/${V}/${page.id}/messages?access_token=${encodeURIComponent(page.token)}`;
  const res = await fetch(url, { method: 'POST', body: form });
  let data;
  try { data = await res.json(); } catch { data = {}; }
  if (!res.ok || data.error) {
    throw new Error((data.error && data.error.message) || 'ফাইল পাঠানো যায়নি।');
  }
  return { ...data, attType };
}

// Stream a remote media URL through our server (avoids CORS / referrer issues).
export async function fetchMedia(u) {
  const res = await fetchTrusted(u);
  const buf = Buffer.from(await res.arrayBuffer());
  return { buffer: buf, contentType: res.headers.get('content-type') || 'application/octet-stream' };
}
