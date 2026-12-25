// Remembers what this app is sending right now. Facebook/WhatsApp can echo a message
// back before the send call returns its id; without this the echo would look like a
// staff reply and wrongly pause the bot.
const TTL_MS = 2 * 60_000;
const recent = new Map(); // convId -> [{ text, type, at }]

// Photos and product cards come back without text. They get a short window so that a
// photo a staff member sends a little later is still seen as the staff member's.
const MEDIA = '[media]';
const MEDIA_TTL_MS = 30_000;

// Messages known to be ours by their id. Private replies to comments carry OWN_TAG as
// metadata, which Facebook repeats in the echo.
export const OWN_TAG = 'aroshi_bot';
const ownMids = new Map(); // mid -> time
export function registerOwnMid(mid) {
  for (const [id, at] of ownMids) if (Date.now() - at > 3600_000) ownMids.delete(id);
  if (mid) ownMids.set(mid, Date.now());
}
export const isOwnMid = (mid) => ownMids.has(mid);

const clean = (s) => String(s || '').normalize('NFC').replace(/\s+/g, ' ').trim() || MEDIA;
const isLive = (x) => Date.now() - x.at < (x.text === MEDIA ? MEDIA_TTL_MS : TTL_MS);

export function registerOwnSend(convId, text, type) {
  if (!convId) return;
  const now = Date.now();
  for (const [id, items] of recent) {
    const live = items.filter(isLive);
    if (live.length) recent.set(id, live);
    else recent.delete(id);
  }
  recent.set(convId, [...(recent.get(convId) || []), { text: clean(text), type, at: now }]);
}

// Returns the sender type ('bot' | 'nudge') if this text is one of our own recent sends.
export function matchOwnSend(convId, text) {
  const t = clean(text);
  const hit = (recent.get(convId) || []).find((x) => x.text === t && isLive(x));
  return hit ? hit.type : null;
}
