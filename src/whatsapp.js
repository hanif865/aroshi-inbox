// Multi-account WhatsApp integration powered by @whiskeysockets/baileys (v7, pure ESM, no Chromium).
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import fs from 'node:fs';
import path from 'node:path';

import {
  listWaAccounts,
  listActiveWaAccounts,
  getWaAccount,
  setWaAccountPhone,
  upsertConversation,
  upsertLead,
  setLeadPhoneIfEmpty,
  insertMessageIfNew,
  incrementLocalUnread,
  getConversation,
  setConversationAdInfo,
  setMessageReplyTo,
  quotePreview,
} from './db.js';
import { extractPhone } from './poller.js';
import { broadcast } from './events.js';
import { markHumanReplied, registerAiWaSender, scheduleAiReply } from './ai.js';
import { phoneGiven } from './crm.js';
import { detailsSaid } from './details.js';
import { matchOwnSend } from './ownSends.js';

const DB_PATH = process.env.DB_PATH || './data/inbox.db';
const DATA_DIR = path.dirname(path.resolve(DB_PATH));
const WA_AUTH_ROOT = path.join(DATA_DIR, 'wa_auth');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(WA_AUTH_ROOT, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const silentLogger = pino({ level: 'silent' });
const sessions = new Map(); // accountId -> runtime session state

function authDirFor(accountId) {
  const safe = String(accountId).replace(/[^a-zA-Z0-9_-]/g, '_');
  return path.join(WA_AUTH_ROOT, safe);
}

function getOrCreateSession(accountId) {
  let s = sessions.get(accountId);
  if (!s) {
    s = {
      sock: null,
      status: 'disconnected', // disconnected | connecting | qr | connected | logged_out
      qrDataUrl: null,
      phone: '',
      lastError: '',
      reconnectTimer: null,
      retries: 0,
      stopping: false,
    };
    sessions.set(accountId, s);
  }
  return s;
}

function emitWaStatus(accountId) {
  const row = getWaAccount(accountId);
  const s = sessions.get(accountId);
  broadcast('wa_status', {
    id: accountId,
    name: row ? row.name : accountId,
    active: row ? !!row.active : false,
    phone: (s && s.phone) || (row && row.phone) || '',
    status: s ? s.status : 'disconnected',
    qrDataUrl: s ? s.qrDataUrl : null,
    lastError: s ? s.lastError : '',
  });
}

export function listWaAccountsWithStatus() {
  return listWaAccounts().map((row) => {
    const s = sessions.get(row.id);
    return {
      id: row.id,
      name: row.name,
      active: !!row.active,
      phone: (s && s.phone) || row.phone || '',
      status: s ? s.status : 'disconnected',
      qrDataUrl: s ? s.qrDataUrl : null,
      lastError: s ? s.lastError : '',
    };
  });
}

// ---------- JID & message helpers ----------
function isDirectChatJid(jid) {
  if (!jid || typeof jid !== 'string') return false;
  if (jid === 'status@broadcast') return false;
  if (jid.endsWith('@g.us') || jid.endsWith('@broadcast') || jid.endsWith('@newsletter')) return false;
  return jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid');
}

function phoneFromJid(jid) {
  if (!jid || !jid.endsWith('@s.whatsapp.net')) return '';
  let digits = jid.split('@')[0].split(':')[0].replace(/\D/g, '');
  if (/^8801[3-9]\d{8}$/.test(digits)) return '0' + digits.slice(3);
  if (/^88\d{11}$/.test(digits)) return digits.slice(2);
  return digits;
}

function unwrapMessageContent(rawMsg) {
  let content = rawMsg;
  for (let i = 0; i < 4 && content; i++) {
    if (content.ephemeralMessage?.message) content = content.ephemeralMessage.message;
    else if (content.viewOnceMessage?.message) content = content.viewOnceMessage.message;
    else if (content.viewOnceMessageV2?.message) content = content.viewOnceMessageV2.message;
    else if (content.viewOnceMessageV2Extension?.message) content = content.viewOnceMessageV2Extension.message;
    else if (content.documentWithCaptionMessage?.message) content = content.documentWithCaptionMessage.message;
    else break;
  }
  return content;
}

function extractTextFromContent(content) {
  if (!content) return '';
  return (
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    content.documentMessage?.caption ||
    content.buttonsResponseMessage?.selectedDisplayText ||
    content.listResponseMessage?.title ||
    content.templateButtonReplyMessage?.selectedDisplayText ||
    ''
  );
}

function detectMediaMeta(content) {
  if (!content) return null;
  if (content.imageMessage) {
    return { kind: 'image', mime: content.imageMessage.mimetype || 'image/jpeg', name: 'image.jpg' };
  }
  if (content.stickerMessage) {
    return { kind: 'image', mime: content.stickerMessage.mimetype || 'image/webp', name: 'sticker.webp' };
  }
  if (content.videoMessage) {
    return { kind: 'video', mime: content.videoMessage.mimetype || 'video/mp4', name: 'video.mp4' };
  }
  if (content.audioMessage) {
    return { kind: 'audio', mime: content.audioMessage.mimetype || 'audio/ogg', name: 'voice.ogg' };
  }
  if (content.documentMessage) {
    return {
      kind: 'file',
      mime: content.documentMessage.mimetype || 'application/octet-stream',
      name: content.documentMessage.fileName || 'document',
    };
  }
  return null;
}

function extFromMime(mime, fallbackName) {
  const fromName = path.extname(fallbackName || '').replace(/[^a-zA-Z0-9.]/g, '').slice(0, 10);
  if (fromName) return fromName;
  const m = (mime || '').toLowerCase();
  if (m.includes('jpeg') || m.includes('jpg')) return '.jpg';
  if (m.includes('png')) return '.png';
  if (m.includes('webp')) return '.webp';
  if (m.includes('gif')) return '.gif';
  if (m.includes('mp4')) return '.mp4';
  if (m.includes('ogg')) return '.ogg';
  if (m.includes('mpeg') || m.includes('mp3')) return '.mp3';
  if (m.includes('pdf')) return '.pdf';
  return '.bin';
}

function toIsoTimestamp(rawTs) {
  if (!rawTs) return new Date().toISOString();
  const num = typeof rawTs === 'object' && typeof rawTs.toNumber === 'function' ? rawTs.toNumber() : Number(rawTs);
  if (!num || isNaN(num)) return new Date().toISOString();
  const ms = num > 1e12 ? num : num * 1000;
  return new Date(ms).toISOString();
}

function extractWaAdReply(content) {
  if (!content) return null;
  const ctx =
    content.extendedTextMessage?.contextInfo ||
    content.imageMessage?.contextInfo ||
    content.videoMessage?.contextInfo ||
    content.documentMessage?.contextInfo ||
    content.audioMessage?.contextInfo;
  const ad = ctx && ctx.externalAdReply;
  if (!ad) return null;
  if (!ad.title && !ad.body && !ad.sourceId && !ad.sourceUrl) return null;
  return {
    ad_id: ad.sourceId || '',
    ad_title: ad.title || ad.body || 'WhatsApp Ad',
    ad_url: ad.sourceUrl || '',
    ad_photo: ad.thumbnailUrl || '',
    ad_source: 'ctwa',
  };
}

// The message this one was written in reply to, if any.
function quotedMid(accountId, content) {
  const kind = ['extendedTextMessage', 'imageMessage', 'videoMessage', 'audioMessage', 'documentMessage'].find((k) => content[k]);
  const id = kind && content[kind].contextInfo && content[kind].contextInfo.stanzaId;
  return id ? `wa_${accountId}_${id}` : '';
}

async function handleIncomingWaMessage(accountId, sock, m, { isLive = true } = {}) {
  try {
    if (!m || !m.key || !m.message) return;
    const remoteJid = m.key.remoteJid;
    const remoteJidAlt = m.key.remoteJidAlt;
    if (!isDirectChatJid(remoteJid)) return;

    const content = unwrapMessageContent(m.message);
    if (!content) return;
    // Skip protocol / reaction / receipt non-chat messages
    if (content.protocolMessage || content.senderKeyDistributionMessage || content.reactionMessage) return;

    const text = extractTextFromContent(content);
    const mediaMeta = detectMediaMeta(content);
    if (!text && !mediaMeta) return;

    const fromPage = m.key.fromMe ? 1 : 0;
    const createdTime = toIsoTimestamp(m.messageTimestamp);
    const mid = `wa_${accountId}_${m.key.id}`;

    // Resolve phone JID vs LID (Baileys v7 provides remoteJidAlt when remoteJid is @lid)
    const phoneJid = remoteJid.endsWith('@s.whatsapp.net')
      ? remoteJid
      : (remoteJidAlt && remoteJidAlt.endsWith('@s.whatsapp.net') ? remoteJidAlt : '');
    const canonicalJid = phoneJid || remoteJid;
    const convId = `wa:${accountId}:${canonicalJid}`;

    const existingConv = getConversation(convId);
    const jidPhone = phoneFromJid(phoneJid);
    // Only trust pushName from customer messages (not fromMe, which holds our own WA profile name)
    const customerName = (!fromPage && m.pushName && m.pushName.trim())
      ? m.pushName.trim()
      : (existingConv && existingConv.customer_name && existingConv.customer_name !== 'Unknown')
        ? existingConv.customer_name
        : (jidPhone || canonicalJid.split('@')[0]);

    let attachments = null;
    if (mediaMeta && isLive) {
      try {
        const buf = await downloadMediaMessage(
          m,
          'buffer',
          {},
          { logger: silentLogger, reuploadRequest: sock.updateMediaMessage }
        );
        if (buf && buf.length) {
          const ext = extFromMime(mediaMeta.mime, mediaMeta.name);
          const fname = `wa_${Date.now()}_${Math.random().toString(36).slice(2, 7)}${ext}`;
          fs.writeFileSync(path.join(UPLOAD_DIR, fname), buf);
          const localUrl = '/api/uploads/' + encodeURIComponent(fname);
          attachments = [{
            mime_type: mediaMeta.mime,
            name: mediaMeta.name,
            local_url: localUrl,
            ...(mediaMeta.kind === 'image' ? { image_data: { url: localUrl } } : {}),
            ...(mediaMeta.kind === 'video' ? { video_data: { url: localUrl } } : {}),
            file_url: localUrl,
          }];
        }
      } catch (e) {
        console.error(`[wa:${accountId}] media download failed:`, e.message);
      }
    }

    const previewText = text || (
      mediaMeta
        ? (mediaMeta.kind === 'image' ? '[ছবি]' : mediaMeta.kind === 'video' ? '[ভিডিও]' : mediaMeta.kind === 'audio' ? '[ভয়েস]' : '[ফাইল]')
        : ''
    );

    upsertConversation({
      id: convId,
      page_id: accountId,
      channel: 'whatsapp',
      customer_id: remoteJid, // Always reply to the exact incoming JID
      customer_name: customerName,
      last_message_at: createdTime,
      last_message_text: previewText,
      last_from_page: fromPage,
      unread: 0,
    });

    upsertLead({
      conversation_id: convId,
      page_id: accountId,
      channel: 'whatsapp',
      customer_id: remoteJid,
      customer_name: customerName,
    });

    // Every WhatsApp chat comes with a number; only one the customer writes counts as given.
    if (jidPhone) setLeadPhoneIfEmpty(convId, jidPhone);
    const typed = !fromPage && extractPhone(text);
    if (typed) phoneGiven(convId, { phone: typed, text, at: createdTime });

    // Capture Click-to-WhatsApp Ad referral info directly from Baileys message contextInfo
    if (!fromPage) {
      const adInfo = extractWaAdReply(content);
      if (adInfo) setConversationAdInfo(convId, adInfo);
    }

    const ownType = fromPage ? matchOwnSend(convId, text) : null;
    const senderType = fromPage ? (ownType || 'admin') : 'customer';
    const inserted = insertMessageIfNew({
      mid,
      conversation_id: convId,
      page_id: accountId,
      from_page: fromPage,
      sender_type: senderType,
      text,
      attachments: attachments ? JSON.stringify(attachments) : null,
      created_time: createdTime,
    });

    const replyTo = inserted ? quotedMid(accountId, content) : '';
    if (replyTo) setMessageReplyTo(mid, replyTo);

    if (inserted) {
      if (!fromPage) detailsSaid(convId, { text, at: createdTime });
      if (isLive && !fromPage) {
        incrementLocalUnread(convId, 1);
      }
      if (isLive) {
        broadcast('message', {
          conversation_id: convId,
          page_id: accountId,
          channel: 'whatsapp',
          messages: [{
            mid,
            conversation_id: convId,
            page_id: accountId,
            from_page: fromPage,
            sender_type: senderType,
            text,
            attachments,
            quoted: quotePreview(replyTo),
            created_time: createdTime,
          }],
          incoming_count: fromPage ? 0 : 1,
        });
        if (!fromPage) {
          scheduleAiReply(convId);
        } else if (!ownType) {
          // Reply was sent directly from the owner's phone (not an echo of the bot's own send)
          markHumanReplied(convId);
        }
      }
    }
  } catch (e) {
    console.error(`[wa:${accountId}] message handler error:`, e.message);
  }
}

// ---------- connection lifecycle ----------
export async function connectWaAccount(accountId) {
  const row = getWaAccount(accountId);
  if (!row) throw new Error('WhatsApp অ্যাকাউন্ট পাওয়া যায়নি');

  const s = getOrCreateSession(accountId);
  clearTimeout(s.reconnectTimer);
  s.reconnectTimer = null;
  s.stopping = false;
  s.lastError = '';

  // Close previous socket cleanly if any
  if (s.sock) {
    try { s.sock.ev.removeAllListeners(); s.sock.end(undefined); } catch {}
    s.sock = null;
  }

  s.status = 'connecting';
  s.qrDataUrl = null;
  emitWaStatus(accountId);

  const authDir = authDirFor(accountId);
  fs.mkdirSync(authDir, { recursive: true });

  const { state, saveCreds } = await useMultiFileAuthState(authDir);
  let version;
  try {
    const latest = await fetchLatestBaileysVersion();
    version = latest.version;
  } catch {}

  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: state,
    logger: silentLogger,
    browser: Browsers.ubuntu('Aroshi Inbox'),
    syncFullHistory: false,
    markOnlineOnConnect: false,
  });

  s.sock = sock;

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (update) => {
    if (s.sock !== sock) return; // stale socket guard

    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      try {
        s.qrDataUrl = await QRCode.toDataURL(qr, { width: 256, margin: 2 });
        s.status = 'qr';
        s.lastError = '';
        emitWaStatus(accountId);
      } catch (e) {
        s.lastError = e.message;
        emitWaStatus(accountId);
      }
    }

    if (connection === 'open') {
      s.status = 'connected';
      s.qrDataUrl = null;
      s.retries = 0;
      s.lastError = '';
      const rawUserId = sock.user && sock.user.id ? sock.user.id : '';
      const ph = phoneFromJid(rawUserId.replace(/:\d+@/, '@')) || rawUserId.split(':')[0] || '';
      if (ph) {
        s.phone = ph;
        setWaAccountPhone(accountId, ph);
      }
      console.log(`[wa:${accountId}] connected (${s.phone || 'ok'})`);
      emitWaStatus(accountId);
    }

    if (connection === 'close') {
      const err = lastDisconnect && lastDisconnect.error;
      const statusCode = err && err.output && err.output.statusCode;
      const loggedOut = statusCode === DisconnectReason.loggedOut;

      s.sock = null;
      s.qrDataUrl = null;

      if (s.stopping) {
        s.status = 'disconnected';
        emitWaStatus(accountId);
        return;
      }

      if (loggedOut) {
        s.status = 'logged_out';
        s.lastError = 'ফোন থেকে লগআউট করা হয়েছে — পুনরায় QR স্ক্যান করুন।';
        try { fs.rmSync(authDir, { recursive: true, force: true }); } catch {}
        console.log(`[wa:${accountId}] logged out — cleared auth state`);
        emitWaStatus(accountId);
        return;
      }

      // Transient close (including 515 restart required right after QR scan) -> auto-reconnect
      s.status = 'connecting';
      s.lastError = statusCode === 515 ? '' : (err && err.message ? err.message : 'পুনঃসংযোগ হচ্ছে...');
      emitWaStatus(accountId);
      const delay = statusCode === 515 ? 1000 : Math.min(30000, 3000 * Math.pow(1.6, s.retries++));
      console.log(`[wa:${accountId}] closed (code=${statusCode || 'unknown'}), reconnecting in ${Math.round(delay)}ms`);
      s.reconnectTimer = setTimeout(() => {
        if (!s.stopping && getWaAccount(accountId)?.active) {
          connectWaAccount(accountId).catch((e) => {
            s.lastError = e.message;
            s.status = 'disconnected';
            emitWaStatus(accountId);
          });
        }
      }, delay);
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (!Array.isArray(messages)) return;
    const isLive = type === 'notify';
    for (const m of messages) {
      await handleIncomingWaMessage(accountId, sock, m, { isLive });
    }
  });

  sock.ev.on('messaging-history.set', async ({ messages }) => {
    if (!Array.isArray(messages) || !messages.length) return;
    // Ingest recent history text messages cleanly without downloading heavy old media
    const recent = messages.slice(-150);
    for (const m of recent) {
      await handleIncomingWaMessage(accountId, sock, m, { isLive: false });
    }
    broadcast('read', { channel: 'whatsapp', page_id: accountId });
  });

  return s;
}

export async function disconnectWaAccount(accountId, { logout = false } = {}) {
  const s = sessions.get(accountId);
  if (s) {
    s.stopping = true;
    clearTimeout(s.reconnectTimer);
    s.reconnectTimer = null;
    if (s.sock) {
      try {
        if (logout) await s.sock.logout();
      } catch {}
      try {
        s.sock.ev.removeAllListeners();
        s.sock.end(undefined);
      } catch {}
      s.sock = null;
    }
    s.qrDataUrl = null;
    s.status = logout ? 'logged_out' : 'disconnected';
    s.lastError = '';
  }
  if (logout) {
    try { fs.rmSync(authDirFor(accountId), { recursive: true, force: true }); } catch {}
  }
  emitWaStatus(accountId);
}

export async function removeWaAccount(accountId) {
  await disconnectWaAccount(accountId, { logout: true });
  sessions.delete(accountId);
}

// ---------- outbound sending ----------
function requireConnectedSocket(accountId) {
  const s = sessions.get(accountId);
  if (!s || !s.sock || s.status !== 'connected') {
    throw new Error('WhatsApp সংযুক্ত নয় — ⚙️ চ্যানেল ট্যাব থেকে QR স্ক্যান করে কানেক্ট করুন।');
  }
  return s.sock;
}

export async function sendWaText(accountId, jid, text) {
  const sock = requireConnectedSocket(accountId);
  const res = await sock.sendMessage(jid, { text });
  const rawId = res && res.key && res.key.id ? res.key.id : String(Date.now());
  return { message_id: `wa_${accountId}_${rawId}`, raw: res };
}

export async function sendWaMedia(accountId, jid, { buffer, filename, mimeType, caption }) {
  const sock = requireConnectedSocket(accountId);
  const mime = (mimeType || 'application/octet-stream').toLowerCase();
  let attType = 'file';
  let payload;
  if (mime.startsWith('image/')) {
    attType = 'image';
    payload = { image: buffer, mimetype: mime, ...(caption ? { caption } : {}) };
  } else if (mime.startsWith('video/')) {
    attType = 'video';
    payload = { video: buffer, mimetype: mime, ...(caption ? { caption } : {}) };
  } else if (mime.startsWith('audio/')) {
    attType = 'audio';
    payload = { audio: buffer, mimetype: mime, ptt: false };
  } else {
    attType = 'file';
    payload = { document: buffer, mimetype: mime, fileName: filename || 'file', ...(caption ? { caption } : {}) };
  }
  const res = await sock.sendMessage(jid, payload);
  const rawId = res && res.key && res.key.id ? res.key.id : String(Date.now());
  return { message_id: `wa_${accountId}_${rawId}`, attType, raw: res };
}

export async function sendWaTyping(accountId, jid) {
  await requireConnectedSocket(accountId).sendPresenceUpdate('composing', jid);
}

export function startWhatsApp() {
  registerAiWaSender(sendWaText, { media: sendWaMedia, typing: sendWaTyping });
  const active = listActiveWaAccounts();
  for (const acc of active) {
    // Auto-connect accounts that already have saved credentials (or start QR session)
    connectWaAccount(acc.id).catch((e) => {
      console.error(`[wa:${acc.id}] startup connect error:`, e.message);
    });
  }
  if (active.length) {
    console.log(`[wa] starting ${active.length} active WhatsApp account(s)`);
  }
}
