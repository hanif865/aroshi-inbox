// Remembers what this app is sending right now. Facebook/WhatsApp can echo a message
// back before the send call returns its id; without this the echo would look like a
// staff reply and wrongly pause the bot.
const TTL_MS = 2 * 60_000;
const recent = new Map(); // convId -> [{ text, type, at }]

const clean = (s) => String(s || '').normalize('NFC').replace(/\s+/g, ' ').trim();

export function registerOwnSend(convId, text, type) {
  if (!convId) return;
  const now = Date.now();
  for (const [id, items] of recent) {
    const live = items.filter((x) => now - x.at < TTL_MS);
    if (live.length) recent.set(id, live);
    else recent.delete(id);
  }
  recent.set(convId, [...(recent.get(convId) || []), { text: clean(text), type, at: now }]);
}

// Returns the sender type ('bot' | 'nudge') if this text is one of our own recent sends.
export function matchOwnSend(convId, text) {
  const t = clean(text);
  if (!t) return null;
  const hit = (recent.get(convId) || []).find((x) => x.text === t && Date.now() - x.at < TTL_MS);
  return hit ? hit.type : null;
}
