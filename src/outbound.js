// Everything the bot sends goes out through here: it picks the channel, remembers the
// message as our own, stores it in the thread and shows it live in the inbox.
import fs from 'node:fs';
import path from 'node:path';
import { getPageById, getShopSettings, incrementLocalUnread, insertMessageIfNew, touchConversationOnSend } from './db.js';
import { sendCardsMessage, sendMediaMessage, sendSenderAction, sendTextMessage } from './graph.js';
import { broadcast } from './events.js';
import { registerOwnSend } from './ownSends.js';
import { DETAILS_TITLE, WANT_TITLE, bn, priceText } from './catalog.js';

export const PRODUCT_DIR = path.join(path.dirname(path.resolve(process.env.DB_PATH || './data/inbox.db')), 'uploads', 'products');
export const UPLOAD_DIR = path.dirname(PRODUCT_DIR);
fs.mkdirSync(PRODUCT_DIR, { recursive: true });

const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4' };
export const mimeOfFile = (file) => MIME[file.split('.').pop()] || 'application/octet-stream';
export const productFileUrl = (file) => '/pub/products/' + file;

// Registered by whatsapp.js at startup to avoid circular imports: { text, media, typing }
let wa = {};
export function registerWaSenders(senders) { wa = senders; }

let seq = 0;
const localId = (prefix) => `${prefix}_${Date.now()}_${++seq}`;

function pageOf(conv) {
  const page = getPageById(conv.page_id);
  if (!page) throw new Error('Page token missing');
  return page;
}

// Stores one outgoing message and pushes it to the open inbox windows.
function record(conv, result, { text = '', attachments = null, preview = text }) {
  const msg = {
    mid: (result && result.message_id) || localId('ai'),
    conversation_id: conv.id,
    page_id: conv.page_id,
    from_page: 1,
    sender_type: 'bot',
    text,
    attachments,
    created_time: new Date().toISOString(),
  };
  insertMessageIfNew({ ...msg, attachments: attachments && JSON.stringify(attachments) });
  touchConversationOnSend(conv.id, preview, msg.created_time);
  broadcast('message', {
    conversation_id: conv.id,
    page_id: conv.page_id,
    channel: conv.channel || 'messenger',
    messages: [msg],
    incoming_count: 0,
    from_ai: true,
  });
}

// Routes one send by channel. The practice chat has nobody on the other side.
async function deliver(conv, { text = '', whatsapp, messenger }) {
  if (conv.channel === 'practice') return { message_id: localId('practice') };
  registerOwnSend(conv.id, text, 'bot');
  if (conv.channel !== 'whatsapp') return messenger(pageOf(conv));
  if (!wa.text) throw new Error('WhatsApp sender not registered');
  return whatsapp();
}

// Text, with optional tap-to-answer options (written out on WhatsApp, which has none).
export async function sendText(conv, text, options = []) {
  const full = options.length && conv.channel === 'whatsapp' ? `${text}\n\n👉 ${options.join('  /  ')}` : text;
  const result = await deliver(conv, {
    text: full,
    whatsapp: () => wa.text(conv.page_id, conv.customer_id, full),
    messenger: (page) => sendTextMessage(page, conv.customer_id, full, options),
  });
  record(conv, result, { text: full, attachments: options.length ? [{ type: 'options', options }] : null });
}

export async function sendFile(conv, file, { caption = '', product } = {}) {
  const mimeType = mimeOfFile(file);
  const buffer = fs.readFileSync(path.join(PRODUCT_DIR, path.basename(file)));
  const result = await deliver(conv, {
    text: conv.channel === 'whatsapp' ? caption : '',
    whatsapp: () => wa.media(conv.page_id, conv.customer_id, { buffer, filename: file, mimeType, caption }),
    messenger: (page) => sendMediaMessage(page, conv.customer_id, { buffer, filename: file, mimeType }),
  });
  const url = productFileUrl(file);
  const isVideo = mimeType.startsWith('video/');
  record(conv, result, {
    text: conv.channel === 'whatsapp' ? caption : '',
    attachments: [{ mime_type: mimeType, name: file, file_url: url, ...(product ? { product: { ref: product.id, title: product.name } } : {}), ...(isVideo ? { video_data: { url } } : { image_data: { url } }) }],
    preview: isVideo ? '[ভিডিও]' : '[ছবি]',
  });
}

const firstPhoto = (p) => p.files.find((f) => !f.endsWith('.mp4'));

export const priceList = (products) => products.map((p, i) => `${bn(i + 1)}. ${p.name} — ${priceText(p)}`).join('\n');

export const cardsOf = (products) => products.map((p) => ({
  ref: p.id,
  title: p.name,
  subtitle: priceText(p) + (p.sizes.length ? ` · সাইজ ${p.sizes.join(', ')}` : ''),
  image: firstPhoto(p) ? productFileUrl(firstPhoto(p)) : '',
  buttons: [
    { title: WANT_TITLE, payload: 'AI_WANT:' + p.id },
    { title: DETAILS_TITLE, payload: 'AI_MORE:' + p.id },
  ],
}));
// Facebook has to fetch the pictures itself, so it needs full addresses.
export function publicCards(cards) {
  const base = getShopSettings().public_url;
  return cards.map((c) => ({ ...c, image_url: base && c.image ? base + c.image : '' }));
}

export async function sendProductCards(conv, products) {
  // WhatsApp has no cards: one photo per product with the details as its caption.
  if (conv.channel === 'whatsapp') {
    for (const p of products) {
      const caption = `*${p.name}*\n${priceText(p)}`;
      if (firstPhoto(p)) await sendFile(conv, firstPhoto(p), { caption, product: p });
      else await sendText(conv, caption);
    }
    return;
  }
  const cards = cardsOf(products);
  let result;
  try {
    result = await deliver(conv, {
      messenger: (page) => sendCardsMessage(page, conv.customer_id, publicCards(cards)),
    });
  } catch (e) {
    // Facebook refused the cards: the customer still gets every name and price.
    console.error(`[ai:${conv.id}] product cards failed, sending text:`, e.message);
    return sendText(conv, priceList(products));
  }
  record(conv, result, { attachments: [{ type: 'product_cards', cards }], preview: '[প্রোডাক্ট কার্ড]' });
}

// "Seen", then the typing dots. Cosmetic, so a failure never stops the reply.
export async function showTyping(conv) {
  try {
    if (conv.channel === 'practice') return;
    if (conv.channel === 'whatsapp') { if (wa.typing) await wa.typing(conv.page_id, conv.customer_id); return; }
    const page = pageOf(conv);
    await sendSenderAction(page, conv.customer_id, 'mark_seen');
    await sendSenderAction(page, conv.customer_id, 'typing_on');
  } catch (e) {
    console.warn(`[ai:${conv.id}] typing indicator failed:`, e.message);
  }
}

// A note only staff see. It also marks the chat unread, because a bot reply clears that.
export function noteForTeam(conv, text) {
  const note = {
    mid: localId('note'), conversation_id: conv.id, page_id: conv.page_id, from_page: 1,
    sender_type: 'system', text, attachments: null, created_time: new Date().toISOString(),
  };
  insertMessageIfNew(note);
  incrementLocalUnread(conv.id, 1);
  broadcast('message', { conversation_id: conv.id, page_id: conv.page_id, channel: conv.channel || 'messenger', messages: [note], incoming_count: 1 });
}
