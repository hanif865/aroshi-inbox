// TikTok direct messages (TikTok Business Messaging API): connecting accounts, sending and
// receiving. TikTok allows plain text and pictures only, so choices go out as numbered
// lists and the order form as a link (see hasButtons in outbound.js).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  getMessage, getTiktokAccount, getTiktokApp, incrementLocalUnread, insertMessageIfNew, saveTiktokAccount,
  setMessageContent, upsertConversation, upsertLead,
} from './db.js';
import { markHumanReplied, scheduleAiReply } from './ai.js';
import { phoneGiven } from './crm.js';
import { detailsSaid } from './details.js';
import { broadcast } from './events.js';
import { UPLOAD_DIR, registerChannel } from './outbound.js';
import { isOwnMid, matchOwnSend, registerOwnMid, registerOwnSend } from './ownSends.js';
import { sameSecret } from './security.js';
import { extractPhone } from './signals.js';

const API = 'https://business-api.tiktok.com/open_api/v1.3';
const SCOPES = 'user.info.basic,user.info.username,user.info.stats,user.info.profile,user.account.type,user.insights,message.list.read,message.list.send,message.list.manage';
const TIMEOUT_MS = 20_000;
const MAX_PICTURE = 3 * 1024 * 1024; // TikTok's own limit
const MAX_DOWNLOAD = 20 * 1024 * 1024;

async function call(pathname, { token, body, form, method = 'POST' } = {}) {
  const res = await fetch(API + pathname, {
    method,
    headers: { ...(token ? { 'Access-Token': token } : {}), ...(form ? {} : { 'Content-Type': 'application/json' }) },
    body: form || (body ? JSON.stringify(body) : undefined),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const out = await res.json().catch(() => ({}));
  if (out.code !== 0) throw Object.assign(new Error('TikTok: ' + (out.message || 'HTTP ' + res.status)), { code: out.code });
  return out.data || {};
}

// ---- connecting an account ----
export const authorizeUrl = (redirect_uri, state) => 'https://www.tiktok.com/v2/auth/authorize?' + new URLSearchParams({
  response_type: 'code', client_key: getTiktokApp().app_id, redirect_uri, scope: SCOPES, state,
});

const tokensOf = (d) => ({
  access_token: d.access_token, refresh_token: d.refresh_token,
  expires_at: new Date(Date.now() + Number(d.expires_in || 0) * 1000).toISOString(),
});

export async function connectAccount(code, base) {
  const { app_id, app_secret } = getTiktokApp();
  const d = await call('/tt_user/oauth2/token/', {
    body: { client_id: app_id, client_secret: app_secret, grant_type: 'authorization_code', auth_code: code, redirect_uri: base + '/api/tiktok/callback' },
  });
  if (!d.open_id || !d.access_token) throw new Error('TikTok অ্যাকাউন্টের অনুমতি পাওয়া যায়নি');
  const who = await call(`/business/get/?${new URLSearchParams({ business_id: d.open_id, fields: '["username","display_name"]' })}`, { token: d.access_token, method: 'GET' }).catch(() => ({}));
  saveTiktokAccount({ id: d.open_id, name: who.display_name || who.username || 'TikTok', username: who.username || '', problem: 'webhook', ...tokensOf(d) });
  await call('/business/webhook/update/', {
    body: { app_id, secret: app_secret, event_type: 'DIRECT_MESSAGE', callback_url: base + '/api/webhook/tiktok' },
  });
  saveTiktokAccount({ id: d.open_id, problem: '' });
}

// 4xxxx is a refusal; the rest is trouble on TikTok's side or the network, and 40100 is
// too many calls. Not confirmed with TikTok's own documents.
const refused = (code) => code >= 40000 && code < 41000 && code !== 40100;

// One renewal at a time per account: a refresh token works once.
const renewing = new Map();
function renew(account) {
  if (!renewing.has(account.id)) {
    const { app_id, app_secret } = getTiktokApp();
    renewing.set(account.id, call('/tt_user/oauth2/refresh_token/', {
      body: { client_id: app_id, client_secret: app_secret, grant_type: 'refresh_token', refresh_token: account.refresh_token },
    }).then((d) => saveTiktokAccount({ id: account.id, ...tokensOf(d), problem: account.problem === 'login' ? '' : account.problem }), (e) => {
      if (refused(e.code)) saveTiktokAccount({ id: account.id, problem: 'login' });
      throw e;
    }).finally(() => renewing.delete(account.id)));
  }
  return renewing.get(account.id);
}

const TOKEN_ERRORS = [40102, 40104, 40105]; // missing, expired, revoked
async function asAccount(accountId, run) {
  let account = getTiktokAccount(accountId);
  if (!account) throw new Error('এই TikTok অ্যাকাউন্ট যুক্ত নেই');
  if (new Date(account.expires_at).getTime() - Date.now() < 5 * 60_000) account = await renew(account);
  try { return await run(account.access_token); } catch (e) {
    if (!TOKEN_ERRORS.includes(e.code)) throw e;
    const now = getTiktokAccount(accountId); // another send may have renewed it meanwhile
    return run((now.access_token !== account.access_token ? now : await renew(now)).access_token);
  }
}

// ---- sending ----
const send = (accountId, conversation, content) => asAccount(accountId, (token) => call('/business/message/send/', {
  token, body: { business_id: accountId, recipient_type: 'CONVERSATION', recipient: conversation, ...content },
})).then((d) => ({ message_id: d.message && d.message.message_id ? 'tt_' + d.message.message_id : '' }));

export const sendTiktokText = (accountId, conversation, text) => send(accountId, conversation, { message_type: 'TEXT', text: { body: text } });

export async function sendTiktokMedia(accountId, conversation, { buffer, filename, mimeType, caption }) {
  if (!['image/jpeg', 'image/png'].includes(mimeType)) throw new Error('TikTok-এ শুধু JPG বা PNG ছবি পাঠানো যায়');
  if (buffer.length > MAX_PICTURE) throw new Error('TikTok-এ ছবি ৩ MB-র বেশি হলে যায় না');
  const convId = `tt_${accountId}_${conversation}`;
  registerOwnSend(convId, '', 'bot');
  const { media_id } = await asAccount(accountId, (token) => {
    const form = new FormData();
    form.append('business_id', accountId);
    form.append('media_type', 'IMAGE');
    form.append('file', new Blob([buffer], { type: mimeType }), filename);
    return call('/business/message/media/upload/', { token, form });
  });
  const result = await send(accountId, conversation, { message_type: 'IMAGE', image: { media_id } });
  if (caption) registerOwnMid((await sendTiktokText(accountId, conversation, caption)).message_id); // a picture has no caption of its own
  return { ...result, attType: 'image' };
}
registerChannel('tiktok', { text: sendTiktokText, media: sendTiktokMedia });

// ---- receiving ----
const MAX_AGE_S = 5 * 60;
export function validTiktokSignature(header, rawBody) {
  const { app_secret } = getTiktokApp();
  const [, t, s] = /^t=(\d+),\s*s=([0-9a-f]+)$/i.exec(String(header || '')) || [];
  if (!app_secret || !t || Math.abs(Date.now() / 1000 - Number(t)) > MAX_AGE_S) return false;
  return sameSecret(s.toLowerCase(), crypto.createHmac('sha256', app_secret).update(t + '.').update(rawBody || '').digest('hex'));
}

const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' };
async function keepPicture(accountId, m) {
  const { download_url } = await asAccount(accountId, (token) => call('/business/message/media/download/', {
    token, body: { business_id: accountId, conversation_id: m.conversation_id, message_id: m.message_id, media_id: m.image.media_id, media_type: 'IMAGE' },
  }));
  if (!/^https:\/\//.test(download_url || '')) throw new Error('no download address');
  const res = await fetch(download_url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  const type = String(res.headers.get('content-type')).split(';')[0];
  if (!res.ok || !EXT[type]) throw new Error(`download failed (${res.status} ${type})`);
  const parts = []; let size = 0;
  for await (const part of res.body) {
    size += part.length;
    if (size > MAX_DOWNLOAD) throw new Error('picture too large');
    parts.push(part);
  }
  const buffer = Buffer.concat(parts);
  const name = `tt_${crypto.randomUUID()}${EXT[type]}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, name), buffer);
  const url = '/api/uploads/' + name;
  return { mime_type: type, name, local_url: url, file_url: url, image_data: { url } };
}

export async function handleTiktokEvent(body) {
  const echo = body.event === 'im_send_msg';
  if (!echo && body.event !== 'im_receive_msg') return;
  const m = typeof body.content === 'string' ? JSON.parse(body.content) : body.content || {};
  const accountId = String(((echo ? m.from_user : m.to_user) || {}).id || '');
  if (!m.message_id || !m.conversation_id || !getTiktokAccount(accountId)) return;

  const convId = `tt_${accountId}_${m.conversation_id}`;
  const mid = 'tt_' + m.message_id;
  const hasPicture = !!(m.image && m.image.media_id);
  let text = (m.text && m.text.body) || '';
  // Our own message coming back. The sender stores it with its buttons and pictures as soon
  // as TikTok answers; only if that never happens is this copy kept.
  const own = echo ? matchOwnSend(convId, hasPicture ? '' : text) : null;
  if (own) {
    await new Promise((r) => setTimeout(r, ECHO_WAIT_MS));
    if (isOwnMid(mid) || getMessage(mid)) return;
  }
  if (hasPicture) text ||= NO_PICTURE; // until it is here
  else if (!text) text = m.share_post && m.share_post.embed_url ? '[ভিডিও শেয়ার] ' + m.share_post.embed_url : '[এই ধরনের মেসেজ TikTok অ্যাপে দেখুন]';

  const created_time = new Date(Number(m.timestamp) || Date.now()).toISOString();
  const message = {
    mid, conversation_id: convId, page_id: accountId, from_page: echo ? 1 : 0,
    sender_type: echo ? own || 'admin' : 'customer', text, attachments: null, created_time,
  };
  const who = { page_id: accountId, channel: 'tiktok', customer_id: String(m.conversation_id), customer_name: String((echo ? m.to : m.from) || 'Unknown') };
  upsertConversation({ id: convId, ...who, last_message_at: created_time, last_message_text: hasPicture ? '[ছবি]' : text, last_from_page: message.from_page, unread: 0 });
  upsertLead({ conversation_id: convId, ...who });
  if (!insertMessageIfNew(message)) return; // stored before the picture is fetched: a restart cannot lose it

  if (!echo) {
    incrementLocalUnread(convId, 1);
    const phone = extractPhone(text);
    if (phone) phoneGiven(convId, { phone, text, at: created_time });
    detailsSaid(convId, { text, at: created_time });
  } else if (!own) markHumanReplied(convId); // answered from the TikTok app itself
  if (hasPicture) {
    try {
      message.attachments = [await keepPicture(accountId, m)];
      if (message.text === NO_PICTURE) message.text = '';
      setMessageContent(mid, { text: message.text, attachments: message.attachments, sender_type: message.sender_type });
    } catch (e) { console.warn(`[tiktok] picture ${mid}: ${e.message}`); }
  }
  broadcast('message', { conversation_id: convId, page_id: accountId, channel: 'tiktok', messages: [message], incoming_count: echo ? 0 : 1 });
  if (!echo) scheduleAiReply(convId);
}
const NO_PICTURE = '[ছবি, নামানো যায়নি]';
const ECHO_WAIT_MS = Number(process.env.TIKTOK_ECHO_WAIT_MS ?? 5000);
