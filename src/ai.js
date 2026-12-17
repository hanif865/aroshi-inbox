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

// Called whenever human staff replies from the inbox (or owner replies from WhatsApp phone)
export function markHumanReplied(convId) {
  cancelPendingAi(convId);
  const settings = getAiSettingsRaw();
  const mins = Number(settings.handover_minutes || 0);
  if (mins > 0) {
    const until = new Date(Date.now() + mins * 60_000).toISOString();
    pauseConversationAiUntil(convId, until);
    broadcast('ai_state', { conversation_id: convId, ai_paused_until: until });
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

// Decides sales vs support mode from the lead/order record + the latest customer message.
function buildOrderContext(conv, lead, history) {
  const status = (lead && lead.status ? String(lead.status).toLowerCase() : '');
  const hasPhone = !!(lead && lead.phone && String(lead.phone).trim());
  const hasAddress = !!(lead && lead.address && String(lead.address).trim());
  const postPurchaseMsg = POST_PURCHASE_RE.test(latestCustomerText(history));

  let stageText;
  let support = false;
  if (status === 'done') { stageText = 'এই কাস্টমারের অর্ডার সম্পন্ন/ডেলিভারড — পুরাতন কাস্টমার।'; support = true; }
  else if (status === 'cancelled') { stageText = 'এই কাস্টমারের আগের অর্ডার বাতিল হয়েছিল।'; support = true; }
  else if (status === 'confirmed') { stageText = 'এই কাস্টমারের অর্ডার আগেই কনফার্ম করা আছে।'; support = true; }
  else if (status === 'contacted') { stageText = 'এই কাস্টমারকে আগে কল করা হয়েছে, অর্ডার প্রসেসে আছে।'; support = true; }
  else if (hasPhone) { stageText = 'এই কাস্টমার আগেই ফোন নম্বর দিয়েছে, অর্ডার প্রসেসে আছে।'; support = true; }
  else if (postPurchaseMsg) { stageText = 'কাস্টমারের মেসেজ অনুযায়ী সে আগে থেকেই অর্ডার/ডেলিভারি সংক্রান্ত কথা বলছে (পুরাতন কাস্টমার হতে পারে)।'; support = true; }
  else { stageText = 'এই কাস্টমার নতুন — এখনো ফোন/অর্ডার নেওয়া হয়নি।'; support = false; }

  const lines = ['[অর্ডার কনটেক্সট]', '- অবস্থা: ' + stageText];
  lines.push('- মোড: ' + (support
    ? 'সাপোর্ট (নতুন করে বিক্রি বা ফোন/অর্ডার চাইবে না — শুধু সাহায্য/হ্যান্ডওভার)'
    : 'নতুন বিক্রি (নরমভাবে দরকার বুঝে ফোন নম্বর নেওয়ার চেষ্টা)'));
  if (hasPhone) lines.push('- ফোন অলরেডি নেওয়া আছে — আর ফোন চাইবে না।');
  if (hasAddress) lines.push('- ঠিকানাও নেওয়া আছে।');
  if (postPurchaseMsg) lines.push('- ⚠️ কাস্টমারের শেষ মেসেজ পোস্ট-পারচেজ/সাপোর্ট সংক্রান্ত — বিক্রির কথা তুলবে না।');
  return lines.join('\n');
}

function buildSystemInstruction(basePrompt, conv, orderCtxText) {
  const lines = [BEHAVIOUR_FRAMEWORK];

  const note = (basePrompt || '').trim();
  if (note) lines.push('\n' + (note.startsWith('[') ? note : '[শপের তথ্য]\n' + note));

  if (conv) {
    const ctx = [];
    if (conv.customer_name && conv.customer_name !== 'Unknown') ctx.push(`নাম: ${conv.customer_name}`);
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

async function callGemini({ apiKey, model, systemPrompt, messages }) {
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
      temperature: 0.6,
      maxOutputTokens: 450,
    },
  });
  const text = (resp && typeof resp.text === 'string' ? resp.text : (resp && resp.text ? String(resp.text) : '')).trim();
  if (!text) throw new Error('Gemini থেকে খালি উত্তর এসেছে');
  return text;
}

async function callOpenAI({ apiKey, model, systemPrompt, messages }) {
  const payload = {
    model: model || 'gpt-4o-mini',
    messages: [
      { role: 'system', content: systemPrompt },
      ...messages,
    ],
    temperature: 0.6,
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

export async function generateAiText({ provider, apiKey, model, systemPrompt, messages }) {
  if (provider === 'openai') {
    return callOpenAI({ apiKey, model, systemPrompt, messages });
  }
  return callGemini({ apiKey, model, systemPrompt, messages });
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
  if (!check.ok) return;

  cancelPendingAi(convId);
  const delayMs = Math.max(1, Number(check.settings.debounce_seconds || 4)) * 1000;
  const timer = setTimeout(() => {
    pendingTimers.delete(convId);
    runAiReplyForConversation(convId).catch((e) => {
      console.error(`[ai:${convId}] reply error:`, e.message);
    });
  }, delayMs);
  pendingTimers.set(convId, timer);
}

async function runAiReplyForConversation(convId) {
  if (inFlight.has(convId)) return;
  inFlight.add(convId);
  try {
    const conv = getConversation(convId);
    const check = shouldAiReply(conv);
    if (!check.ok) return;

    const history = getMessages(convId, 30);
    if (!history.length) return;
    // Safety guard: never reply if the very latest message is already from the page/shop
    const latest = history[history.length - 1];
    if (latest.from_page) return;

    const chatMessages = history
      .map((m) => {
        const txt = (m.text || '').trim() || (m.attachments ? '[অ্যাটাচমেন্ট পাঠিয়েছে]' : '');
        if (!txt) return null;
        return { role: m.from_page ? 'assistant' : 'user', content: txt };
      })
      .filter(Boolean)
      .slice(-20);

    if (!chatMessages.length) return;

    // New-vs-old order awareness: feed the customer's lead/order record into the prompt
    const lead = getLeadByConversation(convId);
    const orderCtx = buildOrderContext(conv, lead, history);
    const systemPrompt = buildSystemInstruction(check.systemPrompt, conv, orderCtx);
    const replyText = await generateAiText({
      provider: check.provider,
      apiKey: check.apiKey,
      model: check.model,
      systemPrompt,
      messages: chatMessages,
    });

    // Re-check all switches right before sending in case staff paused AI or replied while AI was generating
    const freshConv = getConversation(convId);
    const recheck = shouldAiReply(freshConv);
    if (!recheck.ok) return;
    const freshHistory = getMessages(convId, 2);
    if (freshHistory.length && freshHistory[freshHistory.length - 1].from_page) return;

    let result;
    if (freshConv.channel === 'whatsapp') {
      if (!waSender) throw new Error('WhatsApp sender not registered');
      result = await waSender(freshConv.page_id, freshConv.customer_id, replyText);
    } else {
      const page = getPageById(freshConv.page_id);
      if (!page) throw new Error('Page token missing');
      result = await sendTextMessage(page, freshConv.customer_id, replyText);
    }

    const mid = (result && result.message_id) || 'ai_' + Date.now();
    const created_time = new Date().toISOString();
    const msg = {
      mid,
      conversation_id: convId,
      page_id: freshConv.page_id,
      from_page: 1,
      text: replyText,
      attachments: null,
      created_time,
    };
    insertMessageIfNew(msg);
    touchConversationOnSend(convId, replyText, created_time);
    broadcast('message', {
      conversation_id: convId,
      page_id: freshConv.page_id,
      channel: freshConv.channel || 'messenger',
      messages: [msg],
      incoming_count: 0,
      from_ai: true,
    });
    console.log(`[ai:${convId}] replied via ${check.provider}/${check.model}`);
  } finally {
    inFlight.delete(convId);
  }
}
