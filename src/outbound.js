// Everything the bot sends goes out through here: it picks the channel, remembers the
// message as our own, stores it in the thread and shows it live in the inbox.
import fs from 'node:fs';
import path from 'node:path';
import { getPageById, getShopSettings, incrementLocalUnread, insertMessageIfNew, touchConversationOnSend } from './db.js';
import { sendCardsMessage, sendLinkButton, sendMediaMessage, sendSenderAction, sendTextMessage } from './graph.js';
import { broadcast } from './events.js';
import { noteSent } from './usage.js';
import { registerOwnSend } from './ownSends.js';
import { DETAILS_TITLE, WANT_TITLE, availableSizes, bn, priceText } from './catalog.js';

export const PRODUCT_DIR = path.join(path.dirname(path.resolve(process.env.DB_PATH || './data/inbox.db')), 'uploads', 'products');
export const UPLOAD_DIR = path.dirname(PRODUCT_DIR);
fs.mkdirSync(PRODUCT_DIR, { recursive: true });

const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4' };
export const mimeOfFile = (file) => MIME[file.split('.').pop()] || 'application/octet-stream';
export const productFileUrl = (file) => '/pub/products/' + file;

// Channels other than Messenger register how they send, { text, media, typing }, when they
// load; importing them here would go round in a circle.
const channels = new Map();
export const registerChannel = (name, senders) => channels.set(name, senders);
export const registerWaSenders = (senders) => registerChannel('whatsapp', senders);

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
    sender_type: conv.sent_by || 'bot', // staff can send cards too
    ...(conv.staff && { staff: conv.staff }),
    text,
    attachments,
    created_time: new Date().toISOString(),
  };
  insertMessageIfNew({ ...msg, attachments: attachments && JSON.stringify(attachments) });
  noteSent(msg.mid);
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
async function deliver(conv, { text = '', direct, messenger }) {
  if (conv.channel === 'practice') return { message_id: localId('practice') };
  registerOwnSend(conv.id, text, conv.sent_by || 'bot');
  if (hasButtons(conv)) return messenger(pageOf(conv));
  const via = channels.get(conv.channel);
  if (!via) throw new Error(`${conv.channel} sender not registered`);
  return direct(via);
}

// Only Messenger (and the practice chat) has buttons. Elsewhere choices go out as a numbered
// list, through the sender that channel registered.
export const hasButtons = (conv) => ['messenger', 'practice'].includes(conv.channel || 'messenger');
const MAX_QUICK_REPLIES = 13;

// Text, with optional tap-to-answer options: { title, payload } (see flow.js).
export async function sendText(conv, text, options = []) {
  const list = options.map((o, i) => `${bn(i + 1)}. ${o.title}`).join('\n');
  const written = options.length && (!hasButtons(conv) || options.length > MAX_QUICK_REPLIES);
  const full = written ? `${text}\n\n${list}` : text;
  const result = await deliver(conv, {
    text: full,
    direct: (via) => via.text(conv.page_id, conv.customer_id, full),
    messenger: (page) => sendTextMessage(page, conv.customer_id, full, options),
  });
  record(conv, result, { text: full, attachments: options.length ? [{ type: 'options', ...stored(options) }] : null });
}
const stored = (options) => ({ options: options.map((o) => o.title), payloads: options.map((o) => o.payload || '') });

// The order form's address for this chat, '' while the shop has no public address.
export function orderUrl(conv, order) {
  if (conv.channel === 'practice') return '/o/' + order.form_code;
  const base = getShopSettings().public_url;
  return base ? `${base}/o/${order.form_code}` : '';
}
const FORM_TITLE = '📝 ঠিকানা দিন';

// Asks for the delivery details: a button that opens the form inside Messenger, or a link.
// Without a public address the text alone still works, the customer simply writes back.
export async function sendForm(conv, text, order) {
  const url = orderUrl(conv, order);
  if (!url) return sendText(conv, text);
  const full = hasButtons(conv) ? text : `${text}\n${url}`;
  const result = await deliver(conv, {
    text: full,
    direct: (via) => via.text(conv.page_id, conv.customer_id, full),
    messenger: (page) => sendLinkButton(page, conv.customer_id, { text, title: FORM_TITLE, url }),
  });
  record(conv, result, { text: full, attachments: [{ type: 'order_form', title: FORM_TITLE, url }] });
}

export async function sendFile(conv, file, { caption = '', product } = {}) {
  const mimeType = mimeOfFile(file);
  // TikTok takes pictures only: a video goes out as a link.
  if (conv.channel === 'tiktok' && mimeType.startsWith('video/')) {
    const base = getShopSettings().public_url;
    return base ? sendText(conv, '🎬 ' + base + productFileUrl(file)) : null;
  }
  const buffer = fs.readFileSync(path.join(PRODUCT_DIR, path.basename(file)));
  const result = await deliver(conv, {
    text: hasButtons(conv) ? '' : caption,
    direct: (via) => via.media(conv.page_id, conv.customer_id, { buffer, filename: file, mimeType, caption }),
    messenger: (page) => sendMediaMessage(page, conv.customer_id, { buffer, filename: file, mimeType }),
  });
  const url = productFileUrl(file);
  const isVideo = mimeType.startsWith('video/');
  record(conv, result, {
    text: hasButtons(conv) ? '' : caption,
    attachments: [{ mime_type: mimeType, name: file, file_url: url, ...(product ? { product: { ref: product.id, title: product.name } } : {}), ...(isVideo ? { video_data: { url } } : { image_data: { url } }) }],
    preview: isVideo ? '[ভিডিও]' : '[ছবি]',
  });
}

const firstPhoto = (p) => p.files.find((f) => !f.endsWith('.mp4'));

export const priceList = (products) => products.map((p, i) => `${bn(i + 1)}. ${p.name} — ${priceText(p)}`).join('\n');

export const cardsOf = (products) => products.map((p) => ({
  ref: p.id,
  title: p.name,
  subtitle: priceText(p) + (p.sizes.length ? ` · সাইজ ${availableSizes(p).join(', ')}` : ''),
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
  // Without cards: one photo per product with the details as its caption, then a list to
  // choose from.
  if (!hasButtons(conv)) {
    for (const p of products) {
      const caption = `*${p.name}*\n${priceText(p)}`;
      if (firstPhoto(p)) await sendFile(conv, firstPhoto(p), { caption, product: p });
      else await sendText(conv, caption);
    }
    const want = products.map((p) => ({ title: p.name, payload: 'AI_WANT:' + p.id }));
    return sendText(conv, 'কোনটা নিতে চান? নম্বরটা লিখলেই হবে।', want);
  }
  return sendCards(conv, cardsOf(products), { fallback: priceList(products) });
}

// The pictures of one product as slides.
export async function sendSlides(conv, product) {
  const photos = product.files.filter((f) => !f.endsWith('.mp4')).slice(0, 10);
  if (!hasButtons(conv)) {
    for (const f of photos.slice(0, 4)) await sendFile(conv, f, { product });
    return;
  }
  const [card] = cardsOf([product]);
  const cards = photos.map((f) => ({
    ...card, title: [product.name, product.photo_colors[f]].filter(Boolean).join(' — '), image: productFileUrl(f), buttons: [card.buttons[0]],
  }));
  return sendCards(conv, cards, { fallback: '' });
}

// A question whose answers have pictures (colours): one card per answer. Falls back to
// ordinary options when a picture is missing or there are more than fit side by side.
export async function sendChoices(conv, text, options, product) {
  const pictures = options.length > 1 && options.length <= 10 && options.every((o) => o.file)
    && hasButtons(conv) && (conv.channel === 'practice' || getShopSettings().public_url);
  if (!pictures) return sendText(conv, text, options);
  const cards = options.map((o) => ({
    ref: product.id, title: o.title, subtitle: text, image: productFileUrl(o.file),
    buttons: [{ title: 'এই রংটা নেব', payload: o.payload }],
  }));
  return sendCards(conv, cards, { fallback: text, options });
}

// `fallback` and `options` are what goes out as plain text if Facebook refuses the cards.
async function sendCards(conv, cards, { fallback, options = [] }) {
  let result;
  try {
    result = await deliver(conv, {
      messenger: (page) => sendCardsMessage(page, conv.customer_id, publicCards(cards)),
    });
  } catch (e) {
    // Facebook refused the cards: the customer still gets every name and price.
    console.error(`[ai:${conv.id}] product cards failed, sending text:`, e.message);
    return fallback ? sendText(conv, fallback, options) : null;
  }
  record(conv, result, { attachments: [{ type: 'product_cards', cards, ...(options.length ? stored(options) : {}) }], preview: '[প্রোডাক্ট কার্ড]' });
}

// "Seen", then the typing dots. Cosmetic, so a failure never stops the reply.
export async function showTyping(conv) {
  try {
    if (conv.channel === 'practice') return;
    if (!hasButtons(conv)) {
      const { typing } = channels.get(conv.channel) || {};
      if (typing) await typing(conv.page_id, conv.customer_id);
      return;
    }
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
