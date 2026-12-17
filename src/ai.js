// Dual-provider AI Auto-Reply Engine (Google Gemini via @google/genai + OpenAI ChatGPT).
import { GoogleGenAI } from '@google/genai';
import {
  getAiSettingsRaw,
  getChannelAiConfig,
  getConversation,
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

function buildSystemInstruction(basePrompt, conv) {
  const lines = [basePrompt || 'তুমি একজন ভদ্র ও সহায়ক কাস্টমার সাপোর্ট অ্যাসিস্ট্যান্ট। সংক্ষিপ্ত ও স্বাভাবিক বাংলায় উত্তর দাও।'];
  if (conv) {
    const ctx = [];
    if (conv.customer_name && conv.customer_name !== 'Unknown') ctx.push(`কাস্টমারের নাম: ${conv.customer_name}`);
    if (conv.channel) ctx.push(`চ্যানেল: ${conv.channel === 'whatsapp' ? 'WhatsApp' : 'Facebook Messenger'}`);
    if (conv.ad_title || conv.ad_id) {
      ctx.push(`কাস্টমার এই অ্যাড দেখে নক করেছে: ${conv.ad_title || ''}${conv.ad_id ? ` (Ad ID: ${conv.ad_id})` : ''}`);
    }
    if (ctx.length) {
      lines.push('\n[কাস্টমার কনটেক্সট]\n' + ctx.join('\n'));
    }
  }
  lines.push('\n[নির্দেশনা]\nশুধু চ্যাটে পাঠানোর মতো সরাসরি উত্তর লিখো। কোনো Markdown কোড ব্লক বা অতিরিক্ত ব্যাখ্যা দিও না।');
  return lines.join('\n');
}

async function callGemini({ apiKey, model, systemPrompt, messages }) {
  const ai = new GoogleGenAI({ apiKey });
  const transcript = messages
    .map((m) => `${m.role === 'assistant' ? 'শপ প্রতিনিধি' : 'কাস্টমার'}: ${m.content}`)
    .join('\n');
  const input = transcript
    ? `নিচের কথোপকথন পড়ে কাস্টমারের সর্বশেষ মেসেজের সংক্ষিপ্ত ও যথাযথ উত্তর দাও:\n\n${transcript}\n\nশপ প্রতিনিধি:`
    : 'হ্যালো';

  const interaction = await ai.interactions.create({
    model: model || 'gemini-4-hydrogen',
    system_instruction: systemPrompt,
    input,
    store: false,
    generation_config: {
      temperature: 0.6,
      max_output_tokens: 450,
    },
  });

  const text = (interaction && interaction.output_text ? String(interaction.output_text) : '').trim();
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

    const history = getMessages(convId, 16);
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
      .slice(-14);

    if (!chatMessages.length) return;

    const systemPrompt = buildSystemInstruction(check.systemPrompt, conv);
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
