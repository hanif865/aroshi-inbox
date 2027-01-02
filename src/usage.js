// What the AI costs. Every call to a model is written down with its tokens and its price, and
// belongs to the message that was sent because of it. Only the super admin sees the figures.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { addUsage, claimUsage, getUsage, getUsageMessages, getUsdRate } from './db.js';
import { dayOf, startOf } from './reports.js';

// Dollars per million tokens, from the providers' own price pages on 2 January 2027:
// https://developers.openai.com/api/docs/pricing and https://ai.google.dev/gemini-api/docs/pricing
// A model that is not here counts as unknown, never as free.
const PRICES = new Map(Object.entries({
  'gpt-6-luna': { input: 0.10, cached: 0.01, written: 0.125, output: 0.50 },
  'gpt-5.4-mini': { input: 0.75, cached: 0.075, output: 4.50 },
  'gpt-4o-mini': { input: 0.15, cached: 0.075, output: 0.60 },
  'gpt-4.1-mini': { input: 0.40, cached: 0.10, output: 1.60 },
  'gpt-4o': { input: 2.50, cached: 1.25, output: 10 },
  'gpt-4.1': { input: 2, cached: 0.50, output: 8 },
  'gemini-4-hydrogen': { input: 1.50, cached: 0.075, output: 7.50 },
  'gemini-3.5-flash-lite': { input: 0.30, cached: 0.03, output: 2.50 },
  'gemini-4-neon': { input: 3, cached: 0.15, output: 15 },
  'gpt-transcribe': { minute: 0.0045 },
}));

// In dollars, or null when the price is not known. `input` includes what was cached or written.
export function priceOf(model, { input = 0, cached = 0, written = 0, output = 0, seconds = 0 }) {
  const p = PRICES.get(String(model).replace(/-\d{4}-\d{2}-\d{2}$/, ''));
  if (!p) return null;
  if (p.minute) return seconds ? (seconds / 60) * p.minute : null;
  return ((input - cached - written) * p.input + cached * p.cached + written * (p.written || p.input) + output * p.output) / 1e6;
}

// ---- writing it down ----
const now = new AsyncLocalStorage();

// Calls made during `work` are one piece of work. Inside another piece they stay part of it,
// and whatever belongs to a trial stays a trial.
export function payFor(kind, conv, work) {
  const outer = now.getStore();
  const trial = (outer && outer.kind === 'test') || (conv && conv.channel === 'practice');
  return now.run({
    turn: outer ? outer.turn : randomUUID(),
    conversation_id: conv ? conv.id : outer ? outer.conversation_id : '',
    kind: trial ? 'test' : kind,
  }, work);
}

// Counting must never stop the bot from answering.
const quietly = (job) => { try { job(); } catch (e) { console.warn('[usage]', e.message); } };

export function noteUse(model, used) {
  quietly(() => {
    const at = now.getStore() || { turn: randomUUID(), conversation_id: '', kind: 'other' };
    const row = { input: 0, cached: 0, written: 0, output: 0, thinking: 0, seconds: 0 };
    for (const k of Object.keys(row)) row[k] = Number(used[k]) || 0;
    // A provider that sends no numbers leaves the price unknown.
    addUsage({ ...at, model, ...row, usd: row.input || row.output || row.seconds ? priceOf(model, row) : null });
  });
}

// The message that went out is what this piece of work was paid for.
export function noteSent(mid) {
  const at = now.getStore();
  if (at) quietly(() => claimUsage(at.turn, mid));
}

// ---- reading it back ----
const DAYS = [1, 7, 30];
const PER_PAGE = 50;
const CHAT_KINDS = ['reply', 'picture', 'voice', 'details'];
const sum = (rows) => rows.reduce((n, r) => n + (r.usd || 0), 0);

export function buildCost({ days: wanted, before } = {}) {
  const days = DAYS.includes(Number(wanted)) ? Number(wanted) : DAYS[0];
  const dates = Array.from({ length: days }, (_, i) => dayOf(Date.now() - (days - 1 - i) * 86_400_000));
  const since = startOf(dates[0]);
  const page = getUsageMessages(since, Number(before) || null, PER_PAGE + 1);
  const messages = page.slice(0, PER_PAGE);
  const { rows, first } = getUsage(since);

  const chat = rows.filter((r) => r.conversation_id && CHAT_KINDS.includes(r.kind));
  const replies = new Set(chat.map((r) => r.mid).filter(Boolean)).size;
  const customers = new Set(chat.map((r) => r.conversation_id)).size;
  const perDay = new Map(dates.map((date) => [date, { date, usd: 0, sent: new Set() }]));
  const kinds = new Map();
  for (const r of rows) {
    const day = perDay.get(dayOf(r.at));
    if (day) { day.usd += r.usd || 0; if (r.mid) day.sent.add(r.mid); }
    const k = kinds.get(r.kind) || { kind: r.kind, calls: 0, usd: 0 };
    k.calls++;
    k.usd += r.usd || 0;
    kinds.set(r.kind, k);
  }
  return {
    days, first, rate: getUsdRate(), usd: sum(rows), replies, customers,
    per_reply: replies ? sum(chat) / replies : null,
    per_customer: customers ? sum(chat) / customers : null,
    daily: [...perDay.values()].map(({ sent, ...d }) => ({ ...d, replies: sent.size })),
    kinds: [...kinds.values()].sort((a, b) => b.usd - a.usd),
    unpriced: [...new Set(rows.filter((r) => r.usd === null).map((r) => r.model))],
    messages, more: page.length > PER_PAGE,
  };
}
