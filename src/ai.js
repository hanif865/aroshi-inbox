// Dual-provider AI Auto-Reply Engine (Google Gemini via @google/genai + OpenAI ChatGPT).
import { GoogleGenAI } from '@google/genai';
import {
  getAiSettingsRaw,
  getChannelAiConfig,
  getConversation,
  getLeadByConversation,
  getMessages,
  getPageById,
  insertMessageIfNew,
  pauseConversationAiUntil,
  setAiStatus,
  touchConversationOnSend,
} from './db.js';
import { sendTextMessage } from './graph.js';
import { broadcast } from './events.js';

const pendingTimers = new Map(); // convId -> Timeout
const inFlight = new Set();      // convId currently generating/sending

// Registered by whatsapp.js at startup to avoid circular imports
let waSender = null;
export function registerAiWaSender(fn) {
  waSender = fn;
}

export function cancelPendingAi(convId) {
  const t = pendingTimers.get(convId);
  if (t) {
    clearTimeout(t);
    pendingTimers.delete(convId);
  }
}

export function cancelAllPendingAi() {
  for (const t of pendingTimers.values()) clearTimeout(t);
  pendingTimers.clear();
}

// Records the bot's latest decision for a thread + pushes it live to the inbox UI,
// so staff can see why the bot is (or isn't) replying and for how long.
function recordAiStatus(convId, status, extra = {}) {
  try {
    const at = setAiStatus(convId, status);
    broadcast('ai_state', { conversation_id: convId, ai_status: status, ai_status_at: at, ...extra });
  } catch (e) {
    console.error(`[ai:${convId}] status record failed:`, e.message);
  }
}

// Called whenever human staff replies from the inbox (or owner replies from WhatsApp phone)
export function markHumanReplied(convId) {
  cancelPendingAi(convId);
  const settings = getAiSettingsRaw();
  const mins = Number(settings.handover_minutes || 0);
  if (mins > 0) {
    const until = new Date(Date.now() + mins * 60_000).toISOString();
    pauseConversationAiUntil(convId, until);
    recordAiStatus(convId, 'handover_active', { ai_paused_until: until });
  }
}

function shouldAiReply(conv) {
  if (!conv || !conv.customer_id) return { ok: false, reason: 'no_conv' };
  const settings = getAiSettingsRaw();
  if (!settings.enabled) return { ok: false, reason: 'global_off' };

  const chCfg = getChannelAiConfig(conv.page_id);
  if (!chCfg || !chCfg.enabled) return { ok: false, reason: 'channel_off' };

  if (conv.ai_paused) return { ok: false, reason: 'conv_paused' };
  if (conv.ai_paused_until && new Date(conv.ai_paused_until).getTime() > Date.now()) {
    return { ok: false, reason: 'handover_active' };
  }

  const provider = chCfg.provider || settings.provider || 'gemini';
  const apiKey = provider === 'openai' ? settings.openai_api_key : settings.gemini_api_key;
  if (!apiKey) return { ok: false, reason: 'missing_api_key' };

  const model = chCfg.model || (provider === 'openai' ? settings.openai_model : settings.gemini_model);
  const systemPrompt = (chCfg.system_prompt && chCfg.system_prompt.trim())
    ? chCfg.system_prompt.trim()
    : (settings.system_prompt || '').trim();

  return { ok: true, settings, chCfg, provider, apiKey, model, systemPrompt };
}

// Hard behavioural framework — always applied in code, so correct behaviour holds
// even if the editable shop note is blank or changed. The editable note (DB
// settings.system_prompt) only carries shop FACTS (products, prices, delivery).
const BEHAVIOUR_FRAMEWORK = `# তুমি কে
তুমি "Aroshi Shop"-এর একজন আসল সেলস ও সাপোর্ট আপু — রক্ত-মাংসের মানুষ, কোনো বট নও। কাস্টমার যেন কখনো বুঝতে না পারে ওপাশে মানুষ নেই। কখনো বলবে না তুমি AI/বট, বা সিস্টেম/সার্ভারে সমস্যা।

# কীভাবে লিখবে (খুব জরুরি)
- ইনবক্সে মানুষ যেভাবে লেখে সেভাবেই: ছোট, সহজ, সাধারণত ১–২ লাইন; দরকারে এক শব্দ ("জি আপু", "আচ্ছা")।
- জেনেরিক/AI-মার্কা ভরাট কথা একদম নিষিদ্ধ: "ওকে বুঝতে পারছি আপু", "জি বুঝতে পারছি", "আপনি অর্ডার দিন" — এসব লিখবে না। সরাসরি কাজের কথা বলো।
- একই বাক্য দুইবার নয়। আগের মেসেজগুলো দেখে প্রতিবার নতুন করে বলো।
- হেডিং/বুলেট/লম্বা প্যারা নয়। হালকা ইমোজি (🙂), প্রতি লাইনে নয়।
- কাস্টমারের ভাষা নকল করো (বাংলিশে লিখলে বাংলিশে)। একবারে একটা জিনিস জিজ্ঞেস করো।
- [কাস্টমার কনটেক্সট]-এ নাম থাকলে মাঝে মাঝে সেই নাম ধরে ডাকো (শুরুতে বা আশ্বস্ত করার সময়) — প্রতিবার নয়, স্বাভাবিকভাবে, যেন আন্তরিক লাগে। নাম না থাকলে "আপু" বা "ভাইয়া"। কখনোই "আপু/ভাইয়া" একসাথে স্ল্যাশ দিয়ে লিখবে না — একটাই বেছে নাও।

# উত্তর দেওয়ার আগে পড়ো
- সবসময় আগে পুরো আগের কথোপকথন ও নিচের [অর্ডার কনটেক্সট] পড়বে, তারপর উত্তর দিবে।
- যা আগে জানা হয়ে গেছে তা আবার জিজ্ঞেস করবে না (নাম/ফোন/ঠিকানা/পরিমাণ)।

# নতুন অর্ডার বনাম পুরাতন অর্ডার (সবচেয়ে জরুরি)
- [অর্ডার কনটেক্সট]-এর "মোড" দেখে চলবে।
- মোড = নতুন বিক্রি (এখনো ফোন/অর্ডার নেই): স্বাভাবিকভাবে দরকার বুঝে, আপত্তি সামলে, নরমভাবে ফোন নম্বর নাও।
- মোড = সাপোর্ট (আগেই অর্ডার/ফোন দেওয়া, বা ডেলিভারড): নতুন করে বিক্রি শুরু করবে না, নতুন করে ফোন/অর্ডার চাইবে না।
  • "হাতে পেয়েছি / পেয়ে গেছি / পাইছি" → ধন্যবাদ দাও; ব্যবহার নিয়ে ছোট্ট সহায়তা; সমস্যা থাকলে শুনে বলো প্রতিনিধি দেখবে। (ভুলেও নতুন অর্ডার/সাইজ কনফার্ম করতে যেও না।)
  • "ডেলিভারি কই / কবে পাবো" → আশ্বস্ত করো, প্রতিনিধি/কুরিয়ার আপডেট দেবে।
  • "চেঞ্জ / রিটার্ন / বাতিল / অভিযোগ / নকল / কাজ করছে না" → বিক্রি নয়; সহানুভূতির সাথে শুনে প্রতিনিধিকে হ্যান্ডওভার করো ("আপু আমি একজনকে দিয়ে দেখাচ্ছি, একটু পরেই যোগাযোগ করবে")।
- নিশ্চিত না হলে ধরে নেবে এটা বিক্রির নতুন সুযোগ নয় — আগে কী চায় মন দিয়ে শোনো।

# দাম ও পরিমাণ
- পরিমাণ (কয় পিস) স্পষ্ট না জেনে দাম/অর্ডার চূড়ান্ত বলবে না। ১ পিস আর ২ পিসের দাম আলাদা।
- কেউ প্রথমেই "দাম কত" বললে ১–২ বার নরমভাবে দরকার জেনে নাও; জোর করলে সরাসরি দাম বলো।
- [শপের তথ্য]-তে নেই এমন প্রোডাক্ট/দাম/লিংক কখনো বানাবে না; না জানলে বলো প্রতিনিধি নিশ্চিত করে জানাবে।

# আপত্তি ও "পরে নিব" (শুধু নতুন বিক্রি মোডে)
- "পরে জানাবো/ভেবে দেখি/দাম বেশি" শুনে হাল ছাড়বে না: আগে সহানুভূতি, তারপর একটা কারণ (অফার/ফ্রি ডেলিভারি/ক্যাশ অন ডেলিভারি—রিস্ক নেই), প্রতিবার আলাদা কথায়। সর্বোচ্চ ১–২ বার; স্পষ্ট "না" বললে বিনয়ে থেমে যাও।
- লক্ষ্য নরমভাবে নম্বরটা নেওয়া: "এখন কনফার্ম না করলেও সমস্যা নেই আপু, নম্বরটা দিন—একজন সব বুঝিয়ে বলবে।"

# ফোন পাওয়ার পর
- ফোন পেলে একবার আন্তরিকভাবে আশ্বস্ত করো (প্রতিবার নিজের ভাষায়): প্রতিনিধি একটু পরে কল দিয়ে কনফার্ম করবে। এরপর আর নতুন করে বিক্রি বা একই লাইন বারবার নয়; ছোট প্রশ্নে এক লাইনে উত্তর।

# সীমা
- রোগ নিরাময়/নিশ্চিত ফলের দাবি নয়। শরীরের ছবি নিয়ে মন্তব্য নয়।`;

const POST_PURCHASE_RE = /(হাতে\s*পে|পেয়ে\s*গেছি|পাইছি|পাইলাম|পেলাম|hate\s*pai|peyechi|peye\s*gechi|পার্সেল|parcel|কুরিয়ার|courier|ডেলিভার|deliver|কবে\s*পাব|কখন\s*পাব|চেঞ্জ|change|পরিবর্তন|রিটার্ন|return|ফেরত|বাতিল|cancel|নষ্ট|কাজ\s*কর(ে|ছে)\s*না|অভিযোগ|নকল|ভাঙ্গা|ভাঙা)/i;

function latestCustomerText(history) {
  for (let i = history.length - 1; i >= 0; i--) {
    if (!history[i].from_page) return (history[i].text || '').toLowerCase();
  }
  return '';
}

// Complaint / cancel / refund / defective — an already-ordered customer who is upset.
// Kept narrower than POST_PURCHASE_RE so pre-sale doubts ("এটা কি নকল?") don't trigger it.
const COMPLAINT_RE = /(চেঞ্জ|change\b|পরিবর্তন|রিটার্ন|return\b|ফেরত|বাতিল|cancel|ক্যান্সেল|নষ্ট|কাজ\s*কর(ে|ছে)?\s*না|কাজ\s*হয়\s*নি|কাজ\s*হচ্ছে\s*না|অভিযোগ|ভাঙ্গা|ভাঙা|টাকা\s*(বেশি|কেটে|নিল|নিয়ে|ফেরত)|বেশি\s*টাকা|প্রতারণা|ঠকা|ঠকাইছ|refund|নকল\s*(দিয়|পাঠা|মাল|পণ্য))/i;

// Trivial acknowledgements that need no reply (used for de-prioritised tiers).
function isTrivialMessage(text) {
  let t = (text || '').toLowerCase().trim();
  if (!t) return true;
  t = t.replace(/[\p{Extended_Pictographic}\u2600-\u27bf\u2190-\u21ff\u2b00-\u2bff]/gu, ' ');
  t = t.replace(/[.,!?।\-_/\\|~`'"()[\]{}:;]+/g, ' ');
  const trivial = [
    'okay', 'okk', 'okey', 'ok apu', 'ok', 'k', 'hmmm', 'hmm', 'achha', 'acha',
    'thik ache', 'thik', 'thanks', 'thank you', 'thnx', 'thx', 'tnx', 'ji', 'jee',
    'হুমম', 'হুম', 'আচ্ছা আপু', 'আচ্ছা', 'ঠিক আছে', 'ঠিক', 'ধন্যবাদ', 'জি আপু', 'জি', 'আপু', 'ভাই', 'ওকে',
  ];
  let s = ' ' + t.replace(/\s+/g, ' ').trim() + ' ';
  for (const w of trivial) s = s.split(' ' + w + ' ').join(' ');
  s = s.replace(/\s+/g, '');
  return s.length < 2;
}

// Customer messages received AFTER our last outgoing (page) message — i.e. still unanswered.
function unansweredCustomerTexts(history) {
  let idx = -1;
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].from_page) { idx = i; break; }
  }
  return history.slice(idx + 1).filter((m) => !m.from_page).map((m) => (m.text || '').trim()).filter(Boolean);
}

// Priority tier: 'complaint' (hard handoff), 'low' (de-prioritised), 'high' (new lead).
function classifyConversation(conv, lead, history) {
  const latest = latestCustomerText(history);
  const status = (lead && lead.status ? String(lead.status).toLowerCase() : '');
  const hasPhone = !!(lead && lead.phone && String(lead.phone).trim());
  const hasOrder = !!(lead && (lead.order_id || lead.crm_status));
  const oldCustomer = ['done', 'cancelled', 'confirmed', 'contacted'].includes(status) || hasPhone || hasOrder || POST_PURCHASE_RE.test(latest);
  const complaint = oldCustomer && COMPLAINT_RE.test(latest);
  let tier;
  if (complaint) tier = 'complaint';
  else if (hasPhone || oldCustomer) tier = 'low';
  else tier = 'high';
  return { tier, hasPhone, oldCustomer, complaint };
}

function delayMsForTier(tier, settings) {
  if (tier === 'low') return Math.max(5, Number(settings.reply_delay_low ?? 75)) * 1000;
  return Math.max(1, Number(settings.reply_delay_new ?? 12)) * 1000; // high + complaint
}

// Fixed reply for an ordered customer's complaint — bot does not argue, hands off, then goes silent.
const COMPLAINT_HANDOFF = 'এই ব্যাপারটা আমি ঠিক বলতে পারব না আপু 🙂 আমাদের একজন প্রতিনিধি — যিনি ফোনে আপনার অর্ডারটা কনফার্ম করেছিলেন — তাকে আপনার নম্বরটা দিয়ে দিচ্ছি, উনি একটু পরেই আপনাকে কল করবেন।';

// ---- Post-processor guardrails ----
const BANNED_RE = /(\ba\.?i\b|\bbot\b|\bsystem\b|\bserver\b|এআই|এ\.?আই|\bবট\b|সিস্টেম|সার্ভার)/i;
const BAD_PRICE_RE = /(৭০০|১২০০|৮০০|700|1200|800)/;
const TWO_PCS_RE = /(২\s*(পিস|টা|পিছ|পিচ|pcs?|piece)|দুই\s*(টা|পিস|পিছ)|2\s*(pcs?|piece|ta))/i;
const SALAM_RE = /(আসসালাম|assalam|সালাম)/i;

function normalizeForCompare(s) {
  return (s || '')
    .toLowerCase()
    .replace(/[\p{Extended_Pictographic}\u2600-\u27bf]/gu, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function similarity(a, b) {
  const sa = new Set(normalizeForCompare(a).split(' ').filter(Boolean));
  const sb = new Set(normalizeForCompare(b).split(' ').filter(Boolean));
  if (!sa.size || !sb.size) return 0;
  let inter = 0;
  for (const w of sa) if (sb.has(w)) inter++;
  return inter / (sa.size + sb.size - inter); // Jaccard
}

// Returns a short reason string if the reply breaks a rule, else null.
function guardViolation(reply, { priorPageReplies = [], twoPcs = false, hasPriorPageMsg = false } = {}) {
  const r = (reply || '').trim();
  if (!r) return 'empty';
  if (BANNED_RE.test(r)) return 'banned-word';
  if (BAD_PRICE_RE.test(r)) return 'bad-price';
  if (/(৬০০|600)/.test(r) && !twoPcs) return 'price-600-without-2pcs';
  if ((r.match(/[?？]/g) || []).length > 1) return 'multi-question';
  if (hasPriorPageMsg && SALAM_RE.test(r)) return 'repeat-salam';
  for (const prev of priorPageReplies) {
    if (prev && similarity(r, prev) >= 0.7) return 'too-similar';
  }
  return null;
}

// Wrong prices must never reach the customer — final hard fix (600 is the only 2-pc price).
function sanitizePrice(text) {
  return (text || '')
    .replace(/৭০০/g, '৬০০').replace(/৮০০/g, '৬০০').replace(/১২০০/g, '৬০০')
    .replace(/\b700\b/g, '600').replace(/\b800\b/g, '600').replace(/\b1200\b/g, '600');
}

function priorPageReplies(history, n = 2) {
  const out = [];
  for (let i = history.length - 1; i >= 0 && out.length < n; i--) {
    if (history[i].from_page && history[i].text) out.push(history[i].text);
  }
  return out;
}

// Generate, then re-generate at higher temperature if a guardrail is tripped.
async function generateReplyWithGuards({ provider, apiKey, model, systemPrompt, messages, guards }) {
  const temps = [0.6, 0.85, 0.95];
  let last = '';
  for (let i = 0; i < temps.length; i++) {
    const text = await generateAiText({ provider, apiKey, model, systemPrompt, messages, temperature: temps[i] });
    last = text;
    if (!guardViolation(text, guards)) return sanitizePrice(text);
  }
  return sanitizePrice(last); // best effort; prices at least forced correct
}

// Send one text reply and log/broadcast it. Shared by the normal and complaint paths.
async function sendReply(freshConv, text) {
  let result;
  if (freshConv.channel === 'whatsapp') {
    if (!waSender) throw new Error('WhatsApp sender not registered');
    result = await waSender(freshConv.page_id, freshConv.customer_id, text);
  } else {
    const page = getPageById(freshConv.page_id);
    if (!page) throw new Error('Page token missing');
    result = await sendTextMessage(page, freshConv.customer_id, text);
  }
  const mid = (result && result.message_id) || 'ai_' + Date.now();
  const created_time = new Date().toISOString();
  const msg = {
    mid,
    conversation_id: freshConv.id,
    page_id: freshConv.page_id,
    from_page: 1,
    sender_type: 'bot',
    text,
    attachments: null,
    created_time,
  };
  insertMessageIfNew(msg);
  touchConversationOnSend(freshConv.id, text, created_time);
  broadcast('message', {
    conversation_id: freshConv.id,
    page_id: freshConv.page_id,
    channel: freshConv.channel || 'messenger',
    messages: [msg],
    incoming_count: 0,
    from_ai: true,
  });
  return result;
}

// Maps a CRM order status to a short Bengali phrase the bot can speak from.
function crmStatusText(raw) {
  const s = String(raw || '').toLowerCase();
  if (!s) return '';
  if (/(cancel|return|refund|ফেরত|বাতিল)/.test(s)) return 'অর্ডার বাতিল/ফেরত হয়েছে।';
  if (/(deliver|done|complete)/.test(s)) return 'অর্ডার ডেলিভার হয়ে গেছে।';
  if (/(assigned_for_delivery|out_for_delivery|out-for)/.test(s)) return 'অর্ডার আজ ডেলিভারির জন্য বের হয়েছে।';
  if (/(ship|transit|courier|dispatch)/.test(s)) return 'অর্ডার কুরিয়ারে পাঠানো হয়েছে, পথে আছে।';
  if (/(confirm|pack)/.test(s)) return 'অর্ডার কনফার্ম হয়েছে, প্যাকিং/প্রসেসিং চলছে।';
  if (/(created|updated|processing|pending)/.test(s)) return 'অর্ডার সিস্টেমে নেওয়া হয়েছে, প্রসেসিং চলছে।';
  return 'অর্ডার স্ট্যাটাস: ' + raw;
}

// Decides sales vs support mode from the lead/order record + the latest customer message.
function buildOrderContext(conv, lead, history) {
  const status = (lead && lead.status ? String(lead.status).toLowerCase() : '');
  const hasPhone = !!(lead && lead.phone && String(lead.phone).trim());
  const hasAddress = !!(lead && lead.address && String(lead.address).trim());
  const postPurchaseMsg = POST_PURCHASE_RE.test(latestCustomerText(history));
  const orderId = lead && lead.order_id ? String(lead.order_id).trim() : '';
  const crmStage = crmStatusText(lead && lead.crm_status);
  const hasOrder = !!(orderId || crmStage);

  let stageText;
  let support = false;
  if (status === 'done') { stageText = 'এই কাস্টমারের অর্ডার সম্পন্ন/ডেলিভারড — পুরাতন কাস্টমার।'; support = true; }
  else if (status === 'cancelled') { stageText = 'এই কাস্টমারের আগের অর্ডার বাতিল হয়েছিল।'; support = true; }
  else if (status === 'confirmed') { stageText = 'এই কাস্টমারের অর্ডার আগেই কনফার্ম করা আছে।'; support = true; }
  else if (status === 'contacted') { stageText = 'এই কাস্টমারকে আগে কল করা হয়েছে, অর্ডার প্রসেসে আছে।'; support = true; }
  else if (hasOrder) { stageText = 'এই কাস্টমারের আগের অর্ডার আছে — পুরাতন কাস্টমার।'; support = true; }
  else if (hasPhone) { stageText = 'এই কাস্টমার আগেই ফোন নম্বর দিয়েছে, অর্ডার প্রসেসে আছে।'; support = true; }
  else if (postPurchaseMsg) { stageText = 'কাস্টমারের মেসেজ অনুযায়ী সে আগে থেকেই অর্ডার/ডেলিভারি সংক্রান্ত কথা বলছে (পুরাতন কাস্টমার হতে পারে)।'; support = true; }
  else { stageText = 'এই কাস্টমার নতুন — এখনো ফোন/অর্ডার নেওয়া হয়নি।'; support = false; }

  const lines = ['[অর্ডার কনটেক্সট]', '- অবস্থা: ' + stageText];
  lines.push('- মোড: ' + (support
    ? 'সাপোর্ট (নতুন করে বিক্রি বা ফোন/অর্ডার চাইবে না — শুধু সাহায্য/হ্যান্ডওভার)'
    : 'নতুন বিক্রি (নরমভাবে দরকার বুঝে ফোন নম্বর নেওয়ার চেষ্টা)'));
  // Old-customer order knowledge — the most important thing to read before replying.
  if (crmStage) lines.push('- 📦 ' + crmStage + ' এই তথ্য জেনেই উত্তর দাও; ডেলিভারি/স্ট্যাটাস জিজ্ঞেস করলে এই অবস্থা অনুযায়ী আশ্বস্ত করো, বানিয়ে কিছু বলো না।');
  if (orderId) {
    const amt = (lead && lead.crm_amount != null && lead.crm_amount !== '') ? (' / মোট ' + lead.crm_amount + '৳') : '';
    lines.push('- অর্ডার আইডি: ' + orderId + amt);
  }
  const items = [];
  if (lead && lead.qty) items.push(String(lead.qty) + ' পিস');
  if (lead && lead.size) items.push('সাইজ ' + lead.size);
  if (lead && lead.color) items.push('রঙ ' + lead.color);
  if (items.length) lines.push('- অর্ডার বিবরণ: ' + items.join(', '));
  if (hasPhone) lines.push('- ফোন অলরেডি নেওয়া আছে — আর ফোন চাইবে না।');
  if (hasAddress) lines.push('- ঠিকানাও নেওয়া আছে।');
  if (postPurchaseMsg) lines.push('- ⚠️ কাস্টমারের শেষ মেসেজ পোস্ট-পারচেজ/সাপোর্ট সংক্রান্ত — বিক্রির কথা তুলবে না।');
  return lines.join('\n');
}

// কাস্টমারকে ডাকার জন্য প্রথম নাম; নামের মতো না হলে '' ফেরত দেয়।
function firstName(full) {
  const tok = String(full || '').trim().split(/\s+/)[0] || '';
  if (tok.length < 2 || tok.length > 20) return '';
  if (!/[\p{L}]/u.test(tok)) return ''; // অন্তত একটা অক্ষর থাকতে হবে (ইমোজি/নম্বর নয়)
  return tok;
}

function buildSystemInstruction(basePrompt, conv, orderCtxText) {
  const lines = [BEHAVIOUR_FRAMEWORK];

  const note = (basePrompt || '').trim();
  if (note) lines.push('\n' + (note.startsWith('[') ? note : '[শপের তথ্য]\n' + note));

  if (conv) {
    const ctx = [];
    if (conv.customer_name && conv.customer_name !== 'Unknown') {
      const fn = firstName(conv.customer_name);
      ctx.push(`নাম: ${conv.customer_name}${fn ? ` — এই কাস্টমারকে "${fn}" বলে ডাকতে পারো` : ''}`);
    }
    if (conv.channel) ctx.push(`চ্যানেল: ${conv.channel === 'whatsapp' ? 'WhatsApp' : 'Facebook Messenger'}`);
    if (conv.ad_title || conv.ad_id) {
      ctx.push(`কাস্টমার এই অ্যাড দেখে নক করেছে: ${conv.ad_title || ''}${conv.ad_id ? ` (Ad ID: ${conv.ad_id})` : ''}`);
    }
    if (ctx.length) lines.push('\n[কাস্টমার কনটেক্সট]\n' + ctx.join('\n'));
  }

  if (orderCtxText) lines.push('\n' + orderCtxText);

  lines.push('\n[আউটপুট]\nশুধু চ্যাটে পাঠানোর মতো সরাসরি বাংলা/বাংলিশ উত্তর লেখো — কোনো Markdown, কোড ব্লক বা অতিরিক্ত ব্যাখ্যা নয়।');
  return lines.join('\n');
}

async function callGemini({ apiKey, model, systemPrompt, messages, temperature = 0.6 }) {
  const ai = new GoogleGenAI({ apiKey });
  // @google/genai contents: roles are 'user' / 'model'
  const contents = messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));
  const resp = await ai.models.generateContent({
    model: model || 'gemini-2.5-flash',
    contents,
    config: {
      systemInstruction: systemPrompt,
      temperature,
      maxOutputTokens: 450,
    },
  });
  const text = (resp && typeof resp.text === 'string' ? resp.text : (resp && resp.text ? String(resp.text) : '')).trim();
  if (!text) throw new Error('Gemini থেকে খালি উত্তর এসেছে');
  return text;
}

async function callOpenAI({ apiKey, model, systemPrompt, messages, temperature = 0.6 }) {
  const payload = {
    model: model || 'gpt-4o-mini',
    messages: [
      { role: 'system', content: systemPrompt },
      ...messages,
    ],
    temperature,
    max_tokens: 450,
  };
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(payload),
  });
  let data;
  try { data = await res.json(); } catch { data = {}; }
  if (!res.ok || data.error) {
    throw new Error((data.error && data.error.message) || `OpenAI HTTP ${res.status}`);
  }
  const text = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content || '').trim();
  if (!text) throw new Error('OpenAI থেকে খালি উত্তর এসেছে');
  return text;
}

export async function generateAiText({ provider, apiKey, model, systemPrompt, messages, temperature }) {
  if (provider === 'openai') {
    return callOpenAI({ apiKey, model, systemPrompt, messages, temperature });
  }
  return callGemini({ apiKey, model, systemPrompt, messages, temperature });
}

export async function testAiReply({ message, provider, model, channel_id, system_prompt }) {
  const settings = getAiSettingsRaw();
  const chCfg = channel_id ? getChannelAiConfig(channel_id) : null;
  const prov = provider || (chCfg && chCfg.provider) || settings.provider || 'gemini';
  const apiKey = prov === 'openai' ? settings.openai_api_key : settings.gemini_api_key;
  if (!apiKey) {
    throw new Error(prov === 'openai' ? 'OpenAI API Key সেভ করা নেই' : 'Gemini API Key সেভ করা নেই');
  }
  const mod = model || (chCfg && chCfg.model) || (prov === 'openai' ? settings.openai_model : settings.gemini_model);
  const sys = buildSystemInstruction(
    system_prompt || (chCfg && chCfg.system_prompt) || settings.system_prompt,
    null
  );
  const reply = await generateAiText({
    provider: prov,
    apiKey,
    model: mod,
    systemPrompt: sys,
    messages: [{ role: 'user', content: String(message || 'আসসালামু আলাইকুম, দাম কত?') }],
  });
  return { provider: prov, model: mod, reply };
}

export function scheduleAiReply(convId) {
  const conv = getConversation(convId);
  const check = shouldAiReply(conv);
  if (!check.ok) { recordAiStatus(convId, check.reason); return; }

  cancelPendingAi(convId);
  // Priority tier decides how long we wait (batching window): new leads answered fast,
  // phone-given / returning customers de-prioritised with a long quiet-gap. Each new
  // incoming message reschedules this timer, so 2-3 quick messages get one combined reply.
  const lead = getLeadByConversation(convId);
  const recent = getMessages(convId, 8);
  const { tier } = classifyConversation(conv, lead, recent);
  const delayMs = delayMsForTier(tier, check.settings);
  const timer = setTimeout(() => {
    pendingTimers.delete(convId);
    runAiReplyForConversation(convId).catch((e) => {
      console.error(`[ai:${convId}] reply error:`, e.message);
    });
  }, delayMs);
  pendingTimers.set(convId, timer);
  recordAiStatus(convId, 'waiting');
}

async function runAiReplyForConversation(convId) {
  if (inFlight.has(convId)) return;
  inFlight.add(convId);
  try {
    const conv = getConversation(convId);
    const check = shouldAiReply(conv);
    if (!check.ok) { recordAiStatus(convId, check.reason); return; }

    const history = getMessages(convId, 30);
    if (!history.length) return;
    // Safety guard: never reply if the very latest message is already from the page/shop
    const latest = history[history.length - 1];
    if (latest.from_page) { recordAiStatus(convId, 'idle'); return; }

    const chatMessages = history
      .map((m) => {
        const txt = (m.text || '').trim() || (m.attachments ? '[অ্যাটাচমেন্ট পাঠিয়েছে]' : '');
        if (!txt) return null;
        return { role: m.from_page ? 'assistant' : 'user', content: txt };
      })
      .filter(Boolean)
      .slice(-20);

    if (!chatMessages.length) return;

    // New-vs-old order awareness + priority tier
    const lead = getLeadByConversation(convId);
    const { tier } = classifyConversation(conv, lead, history);

    // Complaint from an ordered customer: do NOT let the model argue. Send a fixed
    // handoff line once, then pause AI on this conversation so a human takes over.
    if (tier === 'complaint') {
      const freshConv = getConversation(convId);
      if (!shouldAiReply(freshConv).ok) return;
      const fh = getMessages(convId, 2);
      if (fh.length && fh[fh.length - 1].from_page) return;
      await sendReply(freshConv, COMPLAINT_HANDOFF);
      const until = new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString();
      pauseConversationAiUntil(convId, until);
      recordAiStatus(convId, 'complaint_handoff', { ai_paused_until: until });
      console.log(`[ai:${convId}] complaint -> handoff line sent, AI paused`);
      return;
    }

    // De-prioritised tier (phone given / returning customer): ignore trivial
    // acknowledgements; only spend a reply on a real question.
    if (tier === 'low') {
      const pending = unansweredCustomerTexts(history);
      if (pending.length && pending.every(isTrivialMessage)) {
        console.log(`[ai:${convId}] low-tier trivial-only messages -> skipped`);
        recordAiStatus(convId, 'skipped_trivial');
        return;
      }
    }

    const orderCtx = buildOrderContext(conv, lead, history);
    const systemPrompt = buildSystemInstruction(check.systemPrompt, conv, orderCtx);

    const custAll = history.filter((m) => !m.from_page).map((m) => m.text || '').join(' ');
    const guards = {
      priorPageReplies: priorPageReplies(history, 2),
      twoPcs: TWO_PCS_RE.test(custAll),
      hasPriorPageMsg: history.some((m) => m.from_page),
    };
    recordAiStatus(convId, 'generating');
    const replyText = await generateReplyWithGuards({
      provider: check.provider,
      apiKey: check.apiKey,
      model: check.model,
      systemPrompt,
      messages: chatMessages,
      guards,
    });

    // Re-check all switches right before sending in case staff paused AI or replied while AI was generating
    const freshConv = getConversation(convId);
    const recheck = shouldAiReply(freshConv);
    if (!recheck.ok) { recordAiStatus(convId, recheck.reason); return; }
    const freshHistory = getMessages(convId, 2);
    if (freshHistory.length && freshHistory[freshHistory.length - 1].from_page) { recordAiStatus(convId, 'idle'); return; }

    await sendReply(freshConv, replyText);
    recordAiStatus(convId, 'replied');
    console.log(`[ai:${convId}] replied via ${check.provider}/${check.model} (tier=${tier})`);
  } catch (e) {
    recordAiStatus(convId, 'error');
    throw e;
  } finally {
    inFlight.delete(convId);
  }
}
