// The only place that talks to the AI providers (Gemini and OpenAI).
// A message's content is plain text, or a list of parts: { text } | { image } | { audio },
// where image/audio is { mime, data: Buffer }.
import { GoogleGenAI } from '@google/genai';
import { noteUse, payFor } from './usage.js';

const partsOf = (content) => (Array.isArray(content) ? content : [{ text: content }]);

async function callGemini({ apiKey, model, systemPrompt, messages, temperature = 0.6, schema }) {
  const ai = new GoogleGenAI({ apiKey });
  // @google/genai contents: roles are 'user' / 'model'
  const contents = messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: partsOf(m.content).map((p) => {
      const media = p.image || p.audio;
      return media ? { inlineData: { mimeType: media.mime, data: media.data.toString('base64') } } : { text: p.text };
    }),
  }));
  const used = model || 'gemini-2.5-flash';
  const resp = await ai.models.generateContent({
    model: used,
    contents,
    config: {
      systemInstruction: systemPrompt,
      temperature,
      maxOutputTokens: schema ? 4000 : 450,
      ...(schema ? { responseMimeType: 'application/json', responseJsonSchema: schema } : {}),
    },
  });
  const u = (resp && resp.usageMetadata) || {};
  noteUse(used, { input: u.promptTokenCount, cached: u.cachedContentTokenCount, output: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0), thinking: u.thoughtsTokenCount });
  const text = (resp && typeof resp.text === 'string' ? resp.text : (resp && resp.text ? String(resp.text) : '')).trim();
  if (!text) throw new Error('Gemini থেকে খালি উত্তর এসেছে');
  return text;
}

async function openAiJson(res) {
  let data;
  try { data = await res.json(); } catch { data = {}; }
  if (!res.ok || data.error) {
    throw new Error((data.error && data.error.message) || `OpenAI HTTP ${res.status}`);
  }
  return data;
}

async function callOpenAI({ apiKey, model, systemPrompt, messages, temperature = 0.6, schema }) {
  const payload = {
    model: model || 'gpt-4o-mini',
    messages: [
      { role: 'system', content: systemPrompt },
      ...messages.map((m) => ({
        role: m.role,
        content: Array.isArray(m.content)
          ? m.content.map((p) => (p.image
            ? { type: 'image_url', image_url: { url: `data:${p.image.mime};base64,${p.image.data.toString('base64')}`, detail: p.image.detail || 'auto' } }
            : { type: 'text', text: p.text }))
          : m.content,
      })),
    ],
    temperature,
    max_tokens: schema ? 1500 : 450,
    ...(schema ? { response_format: { type: 'json_schema', json_schema: { name: 'agent_reply', strict: true, schema } } } : {}),
  };
  const send = async (body) => openAiJson(await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  }));
  let data;
  try {
    data = await send(payload);
  } catch (e) {
    // Newer models renamed the length limit and may not take a temperature.
    if (!/max_tokens|temperature/.test(e.message)) throw e;
    const { max_tokens, temperature: _t, ...rest } = payload;
    data = await send({ ...rest, max_completion_tokens: schema ? 4000 : 1500 });
  }
  const u = data.usage || {};
  const read = u.prompt_tokens_details || {};
  noteUse(payload.model, {
    input: u.prompt_tokens, cached: read.cached_tokens, written: read.cache_write_tokens,
    output: u.completion_tokens, thinking: (u.completion_tokens_details || {}).reasoning_tokens,
  });
  const text = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content || '').trim();
  if (!text) throw new Error('OpenAI থেকে খালি উত্তর এসেছে');
  return text;
}

export async function generateAiText({ provider, ...args }) {
  return provider === 'openai' ? callOpenAI(args) : callGemini(args);
}

const HEAR_PROMPT = 'এটা বাংলাদেশের একটা অনলাইন দোকানে কাস্টমারের পাঠানো ভয়েস মেসেজ। যা বলেছে হুবহু লিখে দাও, যে ভাষায় বলেছে সেই ভাষায়। কিছু যোগ, সারাংশ বা অনুবাদ করবে না। কথা না থাকলে বা বোঝা না গেলে text খালি রাখো।';

// Speech to text. Returns '' when nothing could be made out.
export const transcribe = (args) => payFor('voice', null, () => hear(args));
async function hear({ provider, apiKey, model, audio, words = [] }) {
  if (provider !== 'openai') {
    const raw = await callGemini({
      apiKey, model, temperature: 0, systemPrompt: HEAR_PROMPT,
      messages: [{ role: 'user', content: [{ audio }, { text: `দোকানের পণ্যের নাম: ${words.join(', ')}` }] }],
      schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
    });
    return String(JSON.parse(raw).text || '').trim();
  }
  const form = new FormData();
  const hearing = process.env.OPENAI_TRANSCRIBE_MODEL || 'gpt-transcribe';
  form.append('model', hearing);
  form.append('prompt', 'Voice message from a customer to an online shop in Bangladesh.');
  form.append('languages[]', 'bn');
  form.append('languages[]', 'en');
  // One bad character makes the API refuse the whole request.
  for (const w of words.slice(0, 50)) form.append('keywords[]', w.replace(/[<>\r\n]/g, ' ').slice(0, 80));
  form.append('file', new Blob([audio.data], { type: audio.mime }), 'voice.' + audio.ext);
  const data = await openAiJson(await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST', headers: { Authorization: `Bearer ${apiKey}` }, body: form,
  }));
  const u = data.usage || {};
  noteUse(hearing, { seconds: u.seconds, input: u.input_tokens, output: u.output_tokens });
  return String(data.text || '').trim();
}
