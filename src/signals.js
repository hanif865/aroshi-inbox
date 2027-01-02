// Pure text rules the bot relies on: Facebook system notices, new-vs-returning
// customer detection, and price checks. No DB / network here, so it is easy to test.

// Bengali "য়/ড়/ঢ়" can arrive as one code point or two; NFC makes both spellings equal.
const norm = (s) => String(s || '').normalize('NFC').toLowerCase();
const rx = (src) => new RegExp(src.normalize('NFC'), 'iu');

// ---- Facebook system notices ----
const SYSTEM_NOTICE_RE = /\breplied to (an|your) ad\b|\bfollowed your Page\b|would like to send you messages|564030381383143|Auto-label added|Lead stage set to/i;

export function isSystemNotice(text) {
  return SYSTEM_NOTICE_RE.test(text || '');
}

// Rows stored before sender_type existed are recognised by their text.
export function isSystemMessage(m) {
  return !!m && (m.sender_type === 'system' || (!!m.from_page && isSystemNotice(m.text)));
}

// ---- attachments ----
const LIKES = ['369239263222822', '369239343222814', '369239383222810']; // Messenger's 👍 in its three sizes
const stickerId = (att) => String((att && att.image_data && att.image_data.sticker_id) || (/^sticker-(\d+)/.exec((att && att.name) || '') || [])[1] || '');
const isSticker = (att) => !!stickerId(att) || !!(att && att.image_data && att.image_data.render_as_sticker);

// A sticker is something the customer said, not a picture of a product.
export function stickersAsText(m) {
  const all = Array.isArray(m.attachments) ? m.attachments : [];
  const stickers = all.filter(isSticker);
  if (!stickers.length) return m;
  const rest = all.filter((a) => !isSticker(a));
  const said = stickers.map((a) => (LIKES.includes(stickerId(a)) ? '👍' : '[স্টিকার]'));
  return { ...m, text: [m.text, ...said].filter(Boolean).join('\n'), attachments: rest.length ? rest : null };
}

// Facebook sends voice clips as mp4, sometimes labelled as video.
export function mediaKind(att) {
  if (isSticker(att)) return null; // Facebook sends stickers as images
  const mime = String((att && att.mime_type) || '').toLowerCase();
  if (mime.startsWith('audio') || /^audioclip/i.test((att && att.name) || '')) return 'voice';
  if (mime.startsWith('image') || (att && att.image_data)) return 'image';
  return null;
}

// Trivial acknowledgements that need no reply (used for de-prioritised tiers).
export function isTrivialMessage(text) {
  let t = (text || '').toLowerCase().trim();
  if (!t) return true;
  t = t.replace(/[\p{Extended_Pictographic}\u2600-\u27bf\u2190-\u21ff\u2b00-\u2bff]/gu, ' ');
  t = t.replace(/[.,!?।\-_/\\|~`'"()[\]{}:;]+/g, ' ');
  const trivial = [
    'okay', 'okk', 'okey', 'ok apu', 'ok', 'k', 'hmmm', 'hmm', 'achha', 'acha',
    'thik ache', 'thik', 'thanks', 'thank you', 'thnx', 'thx', 'tnx', 'ji', 'jee',
    'স্টিকার', 'হুমম', 'হুম', 'আচ্ছা আপু', 'আচ্ছা', 'ঠিক আছে', 'ঠিক', 'ধন্যবাদ', 'জি আপু', 'জি', 'আপু', 'ভাই', 'ওকে',
  ];
  let s = ' ' + t.replace(/\s+/g, ' ').trim() + ' ';
  for (const w of trivial) s = s.split(' ' + w + ' ').join(' ');
  s = s.replace(/\s+/g, '');
  return s.length < 2;
}

// ---- short forms ----
// "Pp" is how many customers ask the price. Left to guess, the model asks back or takes it for a size.
const PRICE_SHORT_RE = /(?<![\p{L}\p{M}\d@./])(?:p\.?p+|পিপি)(?![\p{L}\p{M}\d@/]|\.[a-z])/giu;
export const spellOut = (text) => String(text || '').replace(PRICE_SHORT_RE, '$& (মানে: দাম কত?)');

// ---- doctors ----
// "Ask your doctor first" under every ache loses the sale; the team calls instead. It may be said
// to someone who brought a doctor up, or who sounds unwell right now.
const DOCTOR_RE = rx('ডাক্তার|ডাক্টার|ডক্টর|চিকিৎসক|doctor|dakt[ae]r|dactar');
const UNWELL_RE = rx('শ্বাস\\s*(কষ্ট|নিতে)|বুকে\\s*(ব্যথা|ব্যাথা|বেথা)|রক্ত\\s*(পড়|যাচ্ছে|বের)|অজ্ঞান|চুলকা|ফোসকা|s[hw]+ash\\s*ko|buke\\s*(betha|batha)|chulka');
export const sendsToDoctor = (text) => DOCTOR_RE.test(norm(text));
export const mayNameDoctor = (text) => DOCTOR_RE.test(norm(text)) || UNWELL_RE.test(norm(text));

// ---- customer classification ----
// The customer says they ALREADY ordered or received something. Deliberately excludes
// pre-sale questions such as "ডেলিভারি চার্জ কত", "কবে পাবো", "হাতে পেয়ে টাকা দিব?".
const ALREADY_ORDERED_RE = rx([
  'পেয়ে\\s*গে(ছি|লাম)', 'হাতে\\s*(পেয়েছি|পেলাম|পাইছি|পাইলাম|পাইসি)', 'পেয়েছি', 'পাইছি', 'পাইসি', 'পাইলাম',
  '(peyechi|peyesi|paichi|paisi|pailam|peye\\s*ge(chi|si|lam))',
  'অর্ডার\\s*(টা\\s*)?(করেছি|করেছিলাম|করছিলাম|করসিলাম|দিয়েছি|দিয়েছিলাম|দিছি|দিছিলাম)',
  'order\\s*(ta\\s*)?(korechi|korechilam|korsilam|korchilam|diyechi|diyechilam|disi|disilam|dichi|dichilam)',
  'আমার\\s*(অর্ডার|পার্সেল|ডেলিভারি)', 'amar\\s*(order|parcel|delivery)',
  '(পার্সেল|parcel)\\s*(টা|টি|ta)?\\s*(কই|কোথায়|koi|kothay)',
  '(এখনো|এখনও|ekhono|akhono).{0,20}(পাই\\s*নি|পাই\\s*নাই|আসে\\s*নি|আসে\\s*নাই|pai\\s*ni|pai\\s*nai|ase\\s*ni|ase\\s*nai)',
].join('|'));

// Complaint / cancel / refund / defective wording.
// Words of doubt that lose the sale. Only the first group is ever needed: for someone who asks
// outright for a guarantee.
const NO_PROMISE_RE = rx('একেক\\s*(জন|রকম)|এক\\s+এক\\s*(জন|রকম)|সবার\\s+(ক্ষেত্রে\\s+)?(এক\\s*রকম|সমান)|(নিশ্চিত|নিশ্চয়তা)\\s*(ভাবে|করে)?\\s*(বলা|বলতে|নই|নয়|না|নেই)|ekek\\s*(jon|rokom)|nis+h?[ch]*it\\s*(na|noy|noi|bola)');
const DOUBT_RE = rx('নিশ্চিত\\s*(কোনো\\s*)?তথ্য\\s*নেই|নিশ্চিত\\s*(বলতে\\s*পার|নই)|জানা\\s*নেই|জেনে\\s*(নিয়ে\\s*)?জানা|আমাদের\\s+\\S+(ের|র)\\s+মতো(?!ই)|jene\\s*jana');
const ASKS_PROMISE_RE = rx('গ্যারান্টি|গেরান্টি|গ্যারান্টী|guarant|garant|geranti|ওয়ারেন্টি|warrant|(100|১০০)\\s*%|নিশ্চিত|শিওর|shure|sure\\b|কত\\s*(টুকু|টা|ইঞ্চি|কেজি)\\s*কম');
export const asksForPromise = (text) => ASKS_PROMISE_RE.test(String(text || '').normalize('NFC'));
export const soundsUnsure = (text, { promiseAsked = false } = {}) => {
  const t = String(text || '').normalize('NFC');
  return DOUBT_RE.test(t) || (!promiseAsked && NO_PROMISE_RE.test(t));
};

const COMPLAINT_RE = rx('(চেঞ্জ|change\\b|পরিবর্তন|রিটার্ন|return\\b|ফেরত|বাতিল|cancel|ক্যান্সেল|নষ্ট|কাজ\\s*কর(ে|ছে)?\\s*না|কাজ\\s*হয়\\s*নি|কাজ\\s*হচ্ছে\\s*না|অভিযোগ|ভাঙ্গা|ভাঙা|টাকা\\s*(বেশি|কেটে|নিল|নিয়ে|ফেরত)|বেশি\\s*টাকা|প্রতারণা|ঠকা|refund|নকল\\s*(দিয়|পাঠা|মাল|পণ্য))');

// ---- harm from using the product ----
// Many customers buy because something hurts, so the pain alone says nothing: it has to
// come from wearing or using what they bought, and not be about it getting better.
const PAIN = '(ব্য?াথা|ব্যথা|বেথা|পেইন|\\bb(e|a|ya)tha|\\bpain\\b|চুলকা|chulka|জ্বালা|জ্বল(ে|ছে|তে)|\\bjal[ao]|এলার্জি|অ্যালার্জি|\\b[ae]l+[ae]rg[iy]|ফোসকা|ফুসকুড়ি|র.?্যাশ|\\brash|লাল\\s*(দাগ|হয়)|শ্বাস|shash|দম\\s*(বন্ধ|আটক)|dom\\s*bond|বমি|\\bbomi|অসুস্থ|osust?ho|ফুলে\\s*(গে|যা))';
const PAIN_RE = rx(PAIN);
const WEAR_RE = rx('(পরলে|পড়লে|পরে\\s|পরি\\s|পরার|পরছি|পড়ছি|পরেছি|পরতেছি|ব্যবহার|\\bpor(l[ae]|ar|e|i)\\b|\\bpor(ci|si|chi|echi|esi|tesi)|\\buse\\b)');
const WORE_RE = rx('(পরার\\s*পর|পরছি|পড়ছি|পরেছি|পরতেছি|ব্যবহার\\s*কর(ছি|েছি|ার\\s*পর|তেছি)|\\bpor(ci|si|chi|echi|esi|tesi)|\\bporar\\s*por|\\buse\\s*k(orchi|orsi|orci|orar\\s*por|oresi|orechi))');
const HURTS_NOW_RE = rx(PAIN + '.{0,14}(কর|হয়|হচ্ছে|হইছে|হইতে|গেছে|\\bkor|\\bhoy|\\bhoi|\\bhocc?he)');
const BETTER_RE = rx('(কম(বে|ে|ছে|েছে|ানো|াতে|ায়)|ভালো\\s*(হ|লাগ)|সার(বে|ে)|দূর\\s*হ|\\bkom(be|e|se|che|ate|ano)|\\bv?b?h?alo\\s*ho|' + PAIN + '(র|য়|r)?\\s*(জন্য|jonno))');
const BUYING_RE = rx('(নিব|নেব|নিতে\\s*চাই|\\bnib|\\bnite\\s*chai)');
const ASKING_RE = rx('([?？]|(^|\\s)(কি|ki)(\\s|$))');

function harmed(text, owns, gavePhone) {
  if (!PAIN_RE.test(text) || BETTER_RE.test(text)) return false;
  if (WORE_RE.test(text)) return true;
  if (owns) return WEAR_RE.test(text) || (HURTS_NOW_RE.test(text) && !BUYING_RE.test(text));
  return gavePhone && WEAR_RE.test(text) && HURTS_NOW_RE.test(text) && !ASKING_RE.test(text);
}

// "…করা যাবে?", "…না হলে?" — asking about a rule, not reporting a problem.
const POLICY_QUESTION_RE = rx('(যাবে|যায়|যাবো|পারব|পারবো|হলে|করলে|নিয়ম|পলিসি|policy|jabe|jay\\b|parbo|hole|korle|[?？])');

const RECORD_STATUSES = ['done', 'cancelled', 'confirmed', 'contacted'];

// Customer messages after our last outgoing one (all of them if we never replied).
export function unansweredCustomerMessages(history) {
  let idx = -1;
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].from_page) { idx = i; break; }
  }
  return history.slice(idx + 1).filter((m) => !m.from_page);
}

// What the customer is saying right now: everything still unanswered, else the last message.
function currentCustomerText(history) {
  const pending = unansweredCustomerMessages(history).map((m) => m.text || '').join('\n').trim();
  if (pending) return norm(pending);
  for (let i = history.length - 1; i >= 0; i--) {
    if (!history[i].from_page) return norm(history[i].text);
  }
  return '';
}

// Tier: 'complaint' (hand to staff), 'low' (de-prioritised), 'high' (new lead).
export function classifyConversation(conv, lead, history) {
  const text = currentCustomerText(history);
  const status = lead && lead.status ? String(lead.status).toLowerCase() : '';
  const isWhatsApp = !!conv && conv.channel === 'whatsapp';
  const hasPhone = !!(lead && lead.phone && String(lead.phone).trim());
  // On WhatsApp we always know the number, so it says nothing about having ordered.
  const gavePhone = hasPhone && !isWhatsApp;
  const hasRecord = RECORD_STATUSES.includes(status) || !!(lead && ((lead.order_id && !lead.crm_early) || lead.crm_status));
  const saysOrdered = ALREADY_ORDERED_RE.test(text);
  const health = harmed(text, hasRecord || saysOrdered, gavePhone);
  const complaint = health || (COMPLAINT_RE.test(text)
    && (hasRecord || saysOrdered || (gavePhone && !POLICY_QUESTION_RE.test(text))));
  const returning = hasRecord || gavePhone || saysOrdered;
  return {
    tier: complaint ? 'complaint' : returning ? 'low' : 'high',
    hasPhone, gavePhone, hasRecord, saysOrdered, complaint, health,
  };
}

// ---- phone numbers ----
const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
function normalizeDigits(s) {
  return (s || '').replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));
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

// ---- prices ----
export function asciiDigits(s) {
  return norm(s)
    .replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)))
    .replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
}

const PIECE = '(?:পিস|পিছ|পিচ|টা|টি|বক্স|pcs?|pieces?|box|ta)';
const CURRENCY = '(?:৳|টাকা|taka|tk|bdt|/-)';

// Drops URLs, long ids/phones and "never say 700/1200" style exclusions.
function cleanNote(note) {
  return asciiDigits(note)
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\d{7,}/g, ' ')
    .replace(new RegExp('কখনো[^।\\n]*?নয়'.normalize('NFC'), 'gu'), ' ')
    .replace(new RegExp(`[\\d/,\\s]+${CURRENCY}?\\s*নয়`.normalize('NFC'), 'gu'), ' ');
}

// Every number written in the shop note counts as a price the bot may quote.
export function allowedPrices(note, extra = []) {
  const out = new Set();
  for (const m of cleanNote(note).matchAll(/(?<!\d)\d{2,6}(?!\d)/g)) out.add(Number(m[0]));
  for (const n of extra) if (n != null && n !== '' && Number(n)) out.add(Number(n));
  return out;
}

// Prices a reply actually quotes (a bare number like a house number is not a price).
export function quotedPrices(reply) {
  const t = asciiDigits(reply).replace(/https?:\/\/\S+/g, ' ');
  const n = '(?<!\\d)(\\d{2,6})(?!\\d)';
  const notUnit = `(?!\\s*(?:${PIECE}|দিন|মাস|ঘণ্টা|ঘন্টা|মিনিট|কেজি|ইঞ্চি|%))`;
  const res = [
    `${n}\\s*${CURRENCY}`,
    `৳\\s*${n}`,
    `(?:দাম|মোট|price|total)[^\\d\\n।]{0,15}${n}${notUnit}`,
    `\\d\\s*${PIECE}\\s*(?:এর\\s*দাম|মাত্র|=|-|–|:)?\\s*${n}${notUnit}`,
  ];
  const out = new Set();
  for (const src of res) {
    for (const m of t.matchAll(new RegExp(src.normalize('NFC'), 'gu'))) out.add(Number(m[1]));
  }
  return [...out];
}

// price -> quantities it is listed for in the note, e.g. "২ পিস ৬০০৳" => 600: {2}
function listedQuantities(note) {
  const map = new Map();
  const re = new RegExp(`(?<!\\d)(\\d{1,2})\\s*${PIECE}[^\\d\\n]{0,12}(\\d{2,6})(?!\\d)`.normalize('NFC'), 'gu');
  for (const m of cleanNote(note).matchAll(re)) {
    const price = Number(m[2]);
    if (!map.has(price)) map.set(price, new Set());
    map.get(price).add(Number(m[1]));
  }
  return map;
}

const QTY_WORDS = { 2: '(?:দুই|দুটো|দুটি|দুটা|dui|duita)', 3: '(?:তিন|tin|tinta)', 4: '(?:চার|char|charta)' };
function mentionsQty(text, qty) {
  const word = QTY_WORDS[qty] ? `|${QTY_WORDS[qty]}` : '';
  return new RegExp(`(?<!\\d)${qty}\\s*${PIECE}${word}`.normalize('NFC'), 'u').test(asciiDigits(text));
}

// 'bad-price' (not in the shop note), 'qty-price' (a multi-piece price quoted without
// saying how many pieces) or null.
export function priceViolation(reply, { note = '', customerText = '', extraPrices = [] } = {}) {
  const prices = quotedPrices(reply);
  if (!prices.length) return null;
  const allowed = allowedPrices(note, extraPrices);
  if (prices.some((p) => !allowed.has(p))) return 'bad-price';
  const extra = new Set(extraPrices.map(Number));
  const listed = listedQuantities(note);
  for (const p of prices) {
    const qtys = listed.get(p);
    if (!qtys || qtys.has(1) || extra.has(p)) continue;
    if (![...qtys].some((q) => mentionsQty(reply, q) || mentionsQty(customerText, q))) return 'qty-price';
  }
  return null;
}
