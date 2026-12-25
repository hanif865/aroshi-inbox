// Dual-provider AI Auto-Reply Engine (Google Gemini via @google/genai + OpenAI ChatGPT).
import { GoogleGenAI } from '@google/genai';
import {
  closeOpenOrder,
  confirmOpenOrder,
  getAiSettingsRaw,
  getChannelAiConfig,
  getConversation,
  getCrmSettingsRaw,
  getLastConfirmedOrder,
  getLeadByConversation,
  getMessages,
  getOpenOrder,
  getRecoverableConversations,
  getShopSettings,
  pauseConversationAiUntil,
  productsForPage,
  saveOpenOrder,
  setAiStatus,
  setConversationCallAs,
} from './db.js';
import { broadcast } from './events.js';
import { classifyConversation, extractPhone, isSystemMessage, priceViolation, unansweredCustomerMessages } from './signals.js';
import { AGENT_SCHEMA, leadNote, planReply, teamNoteText } from './agent.js';
import { CHANGE_TITLE, CONFIRM_TITLE, isConfirmText, mergeOrder, missingFields, orderNumber, orderTotals, receiptText, summaryHash, summaryText } from './catalog.js';
import { noteForTeam, registerWaSenders, sendFile, sendProductCards, sendText, showTyping } from './outbound.js';
import { syncLeadToCrm } from './crm.js';

const pendingTimers = new Map(); // convId -> Timeout
const inFlight = new Set();      // convId currently generating/sending
const rerun = new Set();         // convId whose timer fired while a reply was in flight
const answered = new Map();      // convId -> mids the bot had read when it last replied
const errorTries = new Map();    // convId -> consecutive failed attempts

// Registered by whatsapp.js at startup to avoid circular imports
export function registerAiWaSender(text, extra = {}) {
  registerWaSenders({ text, ...extra });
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
    // A complaint hand-off pauses for much longer; a staff reply must not shorten it.
    const conv = getConversation(convId);
    if (conv && conv.ai_paused_until && new Date(conv.ai_paused_until) > new Date(until)) return;
    pauseConversationAiUntil(convId, until);
    recordAiStatus(convId, 'handover_active', { ai_paused_until: until });
  }
}

function shouldAiReply(conv) {
  if (!conv || !conv.customer_id) return { ok: false, reason: 'no_conv' };
  const settings = getAiSettingsRaw();
  const practice = conv.channel === 'practice'; // works even while the bot is off
  if (!settings.enabled && !practice) return { ok: false, reason: 'global_off' };

  const chCfg = practice ? {} : getChannelAiConfig(conv.page_id);
  if (!chCfg || (!chCfg.enabled && !practice)) return { ok: false, reason: 'channel_off' };

  if (conv.ai_paused) return { ok: false, reason: 'conv_paused' };
  if (conv.ai_paused_until && new Date(conv.ai_paused_until).getTime() > Date.now()) {
    return { ok: false, reason: conv.ai_status === 'complaint_handoff' ? 'complaint_handoff' : 'handover_active' };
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
- ডেলিভারি চার্জ/সময়, ক্যাশ অন ডেলিভারি — কেনার আগের সাধারণ প্রশ্ন; [শপের তথ্য] থেকে সরাসরি উত্তর দাও।
- কেনার আগে রিটার্ন/চেঞ্জের নিয়ম জানতে চাইলে [শপের তথ্য]-এ থাকলে সেটাই বলো; না থাকলে নিয়ম বানাবে না, বলো প্রতিনিধি নিশ্চিত করে জানাবে।

# ফোন পাওয়ার পর
- ফোন পেলে একবার আন্তরিকভাবে আশ্বস্ত করো (প্রতিবার নিজের ভাষায়): প্রতিনিধি একটু পরে কল দিয়ে কনফার্ম করবে। এরপর আর নতুন করে বিক্রি বা একই লাইন বারবার নয়; ছোট প্রশ্নে এক লাইনে উত্তর।

# সীমা
- রোগ নিরাময়/নিশ্চিত ফলের দাবি নয়। শরীরের ছবি নিয়ে মন্তব্য নয়।`;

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

// Oldest-first history without Facebook's own notices ("… replied to an ad" etc.),
// which are neither the customer's words nor a reply from us.
function realHistory(convId, limit) {
  return getMessages(convId, limit).filter((m) => !isSystemMessage(m));
}

function onlyTrivialPending(history) {
  const pending = unansweredCustomerMessages(history);
  return pending.length > 0 && pending.every((m) => !m.attachments && isTrivialMessage(m.text));
}

function delayMsForTier(tier, settings) {
  if (tier === 'low') return Math.max(5, Number(settings.reply_delay_low ?? 75)) * 1000;
  return Math.max(1, Number(settings.reply_delay_new ?? 12)) * 1000; // high + complaint
}

// Fixed reply for an ordered customer's complaint — bot does not argue, hands off, then goes silent.
const COMPLAINT_HANDOFF = 'এই ব্যাপারটা আমি ঠিক বলতে পারব না আপু 🙂 আমাদের একজন প্রতিনিধি — যিনি ফোনে আপনার অর্ডারটা কনফার্ম করেছিলেন — তাকে আপনার নম্বরটা দিয়ে দিচ্ছি, উনি একটু পরেই আপনাকে কল করবেন।';

// ---- Post-processor guardrails ----
const BANNED_RE = /(\ba\.?i\b|\bbot\b|\bsystem\b|\bserver\b|এআই|এ\.?আই|\bবট\b|সিস্টেম|সার্ভার)/i;
// Sent when the model keeps quoting a price that is not in the shop note.
const PRICE_UNSURE = 'দামটা একটু নিশ্চিত হয়ে জানাচ্ছি আপু 🙂 একটু সময় দিন।';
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
function guardViolation(reply, { priorPageReplies = [], hasPriorPageMsg = false, prices = {} } = {}) {
  const r = (reply || '').trim();
  if (!r) return 'empty';
  if (BANNED_RE.test(r)) return 'banned-word';
  const priceIssue = priceViolation(r, prices);
  if (priceIssue) return priceIssue;
  if ((r.match(/[?？]/g) || []).length > 1) return 'multi-question';
  if (hasPriorPageMsg && SALAM_RE.test(r)) return 'repeat-salam';
  for (const prev of priorPageReplies) {
    if (prev && similarity(r, prev) >= 0.7) return 'too-similar';
  }
  return null;
}

function priorPageReplies(history, n = 2) {
  const out = [];
  for (let i = history.length - 1; i >= 0 && out.length < n; i--) {
    if (history[i].from_page && history[i].text) out.push(history[i].text);
  }
  return out;
}

// Generate, then re-generate at higher temperature if a guardrail is tripped. A price
// that is not in the shop note never reaches the customer.
async function generateReplyWithGuards({ provider, apiKey, model, systemPrompt, messages, guards }) {
  const temps = [0.6, 0.85, 0.95];
  let usable = '';
  for (const temperature of temps) {
    const text = await generateAiText({ provider, apiKey, model, systemPrompt, messages, temperature });
    const issue = guardViolation(text, guards);
    if (!issue) return { text, priceUnsure: false };
    if (issue !== 'bad-price') usable = text;
  }
  return usable ? { text: usable, priceUnsure: false } : { text: PRICE_UNSURE, priceUnsure: true };
}

// Maps a CRM order status to a short Bengali phrase the bot can speak from.
function crmStatusText(raw) {
  const s = String(raw || '').toLowerCase();
  if (!s) return '';
  if (/(cancel|return|refund|ফেরত|বাতিল)/.test(s)) return 'অর্ডার বাতিল/ফেরত হয়েছে।';
  if (/(assigned_for_delivery|out_for_delivery|out-for)/.test(s)) return 'অর্ডার আজ ডেলিভারির জন্য বের হয়েছে।';
  if (/(deliver|done|complete)/.test(s)) return 'অর্ডার ডেলিভার হয়ে গেছে।';
  if (/(ship|transit|courier|dispatch)/.test(s)) return 'অর্ডার কুরিয়ারে পাঠানো হয়েছে, পথে আছে।';
  if (/(confirm|pack)/.test(s)) return 'অর্ডার কনফার্ম হয়েছে, প্যাকিং/প্রসেসিং চলছে।';
  if (/(created|updated|processing|pending)/.test(s)) return 'অর্ডার সিস্টেমে নেওয়া হয়েছে, প্রসেসিং চলছে।';
  return 'অর্ডার স্ট্যাটাস: ' + raw;
}

// Decides sales vs support mode from the lead/order record + the latest customer message.
function buildOrderContext(conv, lead, history) {
  const status = (lead && lead.status ? String(lead.status).toLowerCase() : '');
  const { hasPhone, gavePhone, saysOrdered } = classifyConversation(conv, lead, history);
  const hasAddress = !!(lead && lead.address && String(lead.address).trim());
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
  else if (gavePhone) { stageText = 'এই কাস্টমার আগেই ফোন নম্বর দিয়েছে, অর্ডার প্রসেসে আছে।'; support = true; }
  else if (saysOrdered) { stageText = 'কাস্টমারের মেসেজ অনুযায়ী সে আগে থেকেই অর্ডার/ডেলিভারি সংক্রান্ত কথা বলছে (পুরাতন কাস্টমার হতে পারে)।'; support = true; }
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
  if (hasPhone && !gavePhone) lines.push('- WhatsApp নম্বর জানা আছে — আলাদা করে ফোন চাইবে না; নিতে রাজি হলে নাম, পূর্ণ ঠিকানা আর কয় পিস জেনে নাও।');
  else if (hasPhone) lines.push('- ফোন অলরেডি নেওয়া আছে — আর ফোন চাইবে না।');
  if (hasAddress) lines.push('- ঠিকানাও নেওয়া আছে।');
  if (saysOrdered) lines.push('- ⚠️ কাস্টমারের শেষ মেসেজ পোস্ট-পারচেজ/সাপোর্ট সংক্রান্ত — বিক্রির কথা তুলবে না।');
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

async function callGemini({ apiKey, model, systemPrompt, messages, temperature = 0.6, schema }) {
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
      maxOutputTokens: schema ? 4000 : 450,
      ...(schema ? { responseMimeType: 'application/json', responseJsonSchema: schema } : {}),
    },
  });
  const text = (resp && typeof resp.text === 'string' ? resp.text : (resp && resp.text ? String(resp.text) : '')).trim();
  if (!text) throw new Error('Gemini থেকে খালি উত্তর এসেছে');
  return text;
}

async function callOpenAI({ apiKey, model, systemPrompt, messages, temperature = 0.6, schema }) {
  const payload = {
    model: model || 'gpt-4o-mini',
    messages: [
      { role: 'system', content: systemPrompt },
      ...messages,
    ],
    temperature,
    max_tokens: schema ? 1500 : 450,
    ...(schema ? { response_format: { type: 'json_schema', json_schema: { name: 'agent_reply', strict: true, schema } } } : {}),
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

export async function generateAiText({ provider, apiKey, model, systemPrompt, messages, temperature, schema }) {
  if (provider === 'openai') {
    return callOpenAI({ apiKey, model, systemPrompt, messages, temperature, schema });
  }
  return callGemini({ apiKey, model, systemPrompt, messages, temperature, schema });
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
  const recent = realHistory(convId, 20);
  const delayMs = conv.channel === 'practice' ? 1500 : delayMsForTier(replyTier(conv, lead, recent), check.settings);
  const timer = setTimeout(() => {
    pendingTimers.delete(convId);
    runAiReplyForConversation(convId).catch((e) => {
      console.error(`[ai:${convId}] reply error:`, e.message);
    });
  }, delayMs);
  pendingTimers.set(convId, timer);
  recordAiStatus(convId, 'waiting');
}

// History to answer from. A customer message can carry an earlier timestamp than our
// last reply yet have arrived after the bot had already read the thread. Those are moved
// to the end so they count as unanswered instead of being silently skipped.
function historyToAnswer(convId) {
  const history = realHistory(convId, 40);
  const latest = history[history.length - 1];
  const read = answered.get(convId);
  if (!latest || !latest.from_page || latest.sender_type !== 'bot' || !read) return history;
  const since = Date.now() - 30 * 60_000;
  const missed = history.filter((m) => !m.from_page && !read.has(m.mid) && new Date(m.created_time).getTime() > since);
  if (!missed.length) return history;
  return [...history.filter((m) => !missed.includes(m)), ...missed];
}

// ---- smart agent ----
// 'live' answers everyone, 'practice' only chats marked as test. A channel without any
// product in the catalogue stays with the classic bot.
function usesAgent(conv) {
  const mode = getShopSettings().agent_mode;
  const on = conv.channel === 'practice' || mode === 'live' || (mode === 'practice' && !!conv.is_test);
  return on && productsForPage(conv.page_id).length > 0;
}

function replyTier(conv, lead, history) {
  const { tier, hasRecord, saysOrdered } = classifyConversation(conv, lead, history);
  if (!usesAgent(conv)) return tier;
  // Mid-order even "জি" matters, and "সাইজ চেঞ্জ করেন" is an edit, not a complaint.
  if (getOpenOrder(conv.id)) return 'high';
  const ordered = !!getLastConfirmedOrder(conv.id);
  if (tier === 'complaint' && ordered) return 'low';
  // Someone who just sent a phone number is about to buy, not a returning customer.
  if (tier === 'low' && !hasRecord && !saysOrdered && !ordered) return 'high';
  return tier;
}

const TYPING_MS_PER_CHAR = Number(process.env.TYPING_MS_PER_CHAR ?? 25);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Returns the status to record for this run.
async function runAgent({ conv, check, lead, history, repliedMeanwhile }) {
  const convId = conv.id;
  const shop = getShopSettings();
  const products = productsForPage(conv.page_id);
  const draft = getOpenOrder(convId);
  const customerTexts = history.filter((m) => !m.from_page).map((m) => m.text || '');
  const ctx = {
    conv, lead, shop, products, draft, history,
    note: check.systemPrompt,
    confirmed: getLastConfirmedOrder(convId),
    crmStage: crmStatusText(lead && lead.crm_status),
    knownPhones: [...customerTexts, lead && lead.phone, draft && draft.phone, conv.channel === 'whatsapp' ? conv.customer_id : '']
      .map((t) => extractPhone(t || '')).filter(Boolean),
  };

  recordAiStatus(convId, 'generating');
  showTyping(conv);
  const startedAt = Date.now();

  // The confirm button needs no model: it means exactly the summary that was shown.
  let plan = null;
  const pending = unansweredCustomerMessages(history);
  if (draft && pending.length && pending.every((m) => isConfirmText(m.text))) {
    const { order, problems } = mergeOrder(draft, { items: [] }, { products });
    if (!problems.length && !missingFields(order, shop, products).length && summaryHash(order, shop) === draft.summary_hash) {
      plan = { text: '', cards: [], media: null, options: [], order, effect: 'confirm' };
    }
  }
  plan ||= await planReply(ctx, {
    generate: (systemPrompt, messages, temperature) => generateAiText({
      provider: check.provider, apiKey: check.apiKey, model: check.model, systemPrompt, messages, temperature, schema: AGENT_SCHEMA,
    }),
    checkText: (reply, prices) => guardViolation(reply, {
      priorPageReplies: priorPageReplies(history, 2),
      hasPriorPageMsg: history.some((m) => m.from_page),
      prices,
    }),
  });

  if (conv.channel !== 'practice') {
    const typing = Math.min(4000, (plan ? plan.text.length : 40) * TYPING_MS_PER_CHAR);
    await sleep(Math.max(0, typing - (Date.now() - startedAt)));
  }

  // Staff may have stepped in, or the customer written again, while we were thinking.
  const freshConv = getConversation(convId);
  if (!freshConv) return 'idle';
  const recheck = shouldAiReply(freshConv);
  if (!recheck.ok) return recheck.reason;
  if (repliedMeanwhile()) return 'idle';
  if (pendingTimers.has(convId) || rerun.has(convId)) return 'waiting';

  if (!plan) {
    const call = freshConv.call_as || shop.default_call;
    await sendText(freshConv, `এটা একটু নিশ্চিত হয়ে জানাচ্ছি ${call} 🙂 একটু সময় দিন।`.replace(/\s+/g, ' '));
    noteForTeam(freshConv, teamNoteText('question', 'শেষ মেসেজটা একবার দেখুন'));
    return 'agent_unsure';
  }
  return carryOut(freshConv, plan, shop, products);
}

async function carryOut(conv, plan, shop, products) {
  const convId = conv.id;
  if (plan.callAs && plan.callAs !== conv.call_as) setConversationCallAs(convId, plan.callAs);
  if (plan.effect === 'confirm') return finishOrder(conv, plan.order, shop, products);
  if (plan.effect === 'cancel') closeOpenOrder(convId);
  else if (plan.order) saveOpenOrder(convId, plan.order);

  const summary = plan.effect === 'summary';
  const text = [plan.text, summary && summaryText(plan.order, shop)].filter(Boolean).join('\n\n');
  const options = summary ? [CONFIRM_TITLE, CHANGE_TITLE] : plan.options;
  const extras = async () => {
    try {
      if (plan.media) await sendProductMedia(conv, plan.media);
      if (plan.cards.length) await sendProductCards(conv, plan.cards);
    } catch (e) {
      console.error(`[ai:${convId}] photo/card send failed:`, e.message);
      noteForTeam(conv, `⚠️ ছবি বা কার্ড পাঠানো যায়নি (${e.message})`);
    }
  };
  // Tap-to-answer options disappear once anything follows them, so they go last.
  if (options.length) { await extras(); await sendText(conv, text, options); }
  else { await sendText(conv, text); await extras(); }
  if (summary) saveOpenOrder(convId, plan.order, { summary_hash: summaryHash(plan.order, shop) });
  broadcast('lead', { conversation_id: convId });

  if (['question', 'order_change', 'complaint'].includes(plan.effect)) noteForTeam(conv, teamNoteText(plan.effect, plan.teamNote));
  if (plan.effect === 'complaint') {
    pauseConversationAiUntil(convId, new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString());
    return 'complaint_handoff';
  }
  return 'replied';
}

async function sendProductMedia(conv, { type, product }) {
  if (type === 'guide') await sendText(conv, product.guide);
  if (type === 'photos') {
    for (const f of product.files.filter((x) => !x.endsWith('.mp4')).slice(0, 4)) await sendFile(conv, f);
    return;
  }
  const video = product.files.find((f) => f.endsWith('.mp4'));
  if (video) await sendFile(conv, video);
  else if (product.video_url) await sendText(conv, '🎬 ' + product.video_url);
}

async function finishOrder(conv, order, shop, products) {
  const { delivery, total } = orderTotals(order, shop);
  saveOpenOrder(conv.id, order);
  const done = confirmOpenOrder(conv.id, { delivery, total, lead_note: leadNote(order, shop) });
  if (!done) return 'idle';
  broadcast('lead', { conversation_id: conv.id });

  // Straight to the CRM (when it is on), before anything else could push the same lead.
  const crm = getCrmSettingsRaw();
  const pushed = crm.enabled && crm.auto_create && !conv.is_test
    ? syncLeadToCrm(conv.id, { force: true }).then((r) => (r.ok || r.skipped === 'busy' ? '' : r.skipped), (e) => e.message)
    : '';

  try {
    const product = products.find((p) => p.id === done.items[0].product_id);
    const photo = product && product.files.find((f) => !f.endsWith('.mp4'));
    if (photo) await sendFile(conv, photo).catch((e) => console.error(`[ai:${conv.id}] receipt photo failed:`, e.message));
    await sendText(conv, receiptText(done, shop));
  } catch (e) {
    noteForTeam(conv, `⚠️ অর্ডার নেওয়া হয়েছে, কিন্তু কাস্টমারের কাছে বিল যায়নি (${e.message})`);
  }
  noteForTeam(conv, `🛒 নতুন অর্ডার ${orderNumber(done)} — ${leadNote(done, shop)}`);
  const problem = await pushed;
  if (problem) noteForTeam(conv, `⚠️ অর্ডার ${orderNumber(done)} CRM-এ যায়নি (${problem})। অর্ডার ট্যাব থেকে আবার পাঠান।`);
  broadcast('lead', { conversation_id: conv.id });
  return 'replied';
}

async function runAiReplyForConversation(convId) {
  if (inFlight.has(convId)) { rerun.add(convId); return; }
  inFlight.add(convId);
  try {
    const conv = getConversation(convId);
    const check = shouldAiReply(conv);
    if (!check.ok) { recordAiStatus(convId, check.reason); return; }

    const history = historyToAnswer(convId);
    if (!history.length) return;
    // Safety guard: never reply if the very latest message is already from the page/shop
    if (history[history.length - 1].from_page) { recordAiStatus(convId, 'idle'); return; }
    const read = new Set(history.map((m) => m.mid));
    const repliedMeanwhile = () => realHistory(convId, 10).some((m) => m.from_page && !read.has(m.mid));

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
    const tier = replyTier(conv, lead, history);

    // Complaint from an ordered customer: do NOT let the model argue. Send a fixed
    // handoff line once, then pause AI on this conversation so a human takes over.
    if (tier === 'complaint') {
      await sendText(conv, COMPLAINT_HANDOFF);
      const until = new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString();
      pauseConversationAiUntil(convId, until);
      recordAiStatus(convId, 'complaint_handoff', { ai_paused_until: until });
      console.log(`[ai:${convId}] complaint -> handoff line sent, AI paused`);
      return;
    }

    // De-prioritised tier (phone given / returning customer): ignore trivial
    // acknowledgements; only spend a reply on a real question.
    if (tier === 'low' && onlyTrivialPending(history)) {
      console.log(`[ai:${convId}] low-tier trivial-only messages -> skipped`);
      recordAiStatus(convId, 'skipped_trivial');
      return;
    }

    if (usesAgent(conv)) {
      const status = await runAgent({ conv, check, lead, history, repliedMeanwhile });
      if (['replied', 'agent_unsure', 'complaint_handoff'].includes(status)) {
        answered.set(convId, read);
        errorTries.delete(convId);
      }
      const { ai_paused_until } = getConversation(convId);
      recordAiStatus(convId, status, status === 'complaint_handoff' ? { ai_paused_until } : {});
      console.log(`[ai:${convId}] agent: ${status} (${check.provider}/${check.model}, tier=${tier})`);
      return;
    }

    showTyping(conv);
    const orderCtx = buildOrderContext(conv, lead, history);
    const systemPrompt = buildSystemInstruction(check.systemPrompt, conv, orderCtx);

    const guards = {
      priorPageReplies: priorPageReplies(history, 2),
      hasPriorPageMsg: history.some((m) => m.from_page),
      prices: {
        note: check.systemPrompt,
        customerText: history.filter((m) => !m.from_page).map((m) => m.text || '').join('\n'),
        extraPrices: lead && lead.crm_amount != null ? [lead.crm_amount] : [],
      },
    };
    recordAiStatus(convId, 'generating');
    const { text: replyText, priceUnsure } = await generateReplyWithGuards({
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
    if (repliedMeanwhile()) { recordAiStatus(convId, 'idle'); return; }
    // The customer wrote again while we were generating: drop this draft, the next run
    // answers everything together.
    if (pendingTimers.has(convId) || rerun.has(convId)) { recordAiStatus(convId, 'waiting'); return; }

    await sendText(freshConv, replyText);
    answered.set(convId, read);
    errorTries.delete(convId);
    recordAiStatus(convId, priceUnsure ? 'price_unsure' : 'replied');
    console.log(`[ai:${convId}] replied via ${check.provider}/${check.model} (tier=${tier}${priceUnsure ? ', price unsure' : ''})`);
  } catch (e) {
    errorTries.set(convId, (errorTries.get(convId) || 0) + 1);
    recordAiStatus(convId, 'error');
    throw e;
  } finally {
    inFlight.delete(convId);
    if (rerun.delete(convId) && !pendingTimers.has(convId)) scheduleAiReply(convId);
  }
}

// ---- Recovery: customers left without an answer ----
// Timers live in memory and a staff hand-over only ends by the clock, so nothing would
// otherwise come back to a message that arrived during a restart, a hand-over or an error.
const MAX_ERROR_TRIES = 3;

export function recoverUnanswered() {
  const handoverMin = Number(getAiSettingsRaw().handover_minutes || 0);
  const maxAgeMs = Math.min(23 * 60, handoverMin + 180) * 60_000;
  const now = Date.now();
  let count = 0;
  for (const c of getRecoverableConversations(new Date(now - maxAgeMs).toISOString())) {
    if (pendingTimers.has(c.id) || inFlight.has(c.id)) continue;
    if (c.ai_status === 'error') {
      if ((errorTries.get(c.id) || 0) >= MAX_ERROR_TRIES) continue;
      if (now - new Date(c.ai_status_at).getTime() < 2 * 60_000) continue;
    }
    const history = realHistory(c.id, 40);
    const latest = history[history.length - 1];
    if (!latest || latest.from_page || now - new Date(latest.created_time).getTime() > maxAgeMs) continue;
    if (onlyTrivialPending(history) && !(getOpenOrder(c.id) && usesAgent(getConversation(c.id)))) { recordAiStatus(c.id, 'skipped_trivial'); continue; }
    scheduleAiReply(c.id);
    count++;
  }
  if (count) console.log(`[ai] recovery: ${count} unanswered conversation(s) re-queued`);
  return count;
}

export function startAiRecovery() {
  const run = () => {
    try { recoverUnanswered(); } catch (e) { console.error('[ai] recovery error:', e.message); }
  };
  setTimeout(run, 20_000);
  setInterval(run, 60_000);
}
