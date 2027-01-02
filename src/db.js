// SQLite storage + helpers for the Aroshi inbox (multi-page + WhatsApp + AI + Ads).
import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { stockKey } from './catalog.js';
import { spokenName } from './persona.js';
import { quotedPrices } from './signals.js';

export const DB_PATH = process.env.DB_PATH || './data/inbox.db';
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS pages (
  id         TEXT PRIMARY KEY,
  name       TEXT,
  token      TEXT,
  active     INTEGER DEFAULT 1,
  created_at TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS conversations (
  id                TEXT PRIMARY KEY,
  page_id           TEXT,
  customer_id       TEXT,
  customer_name     TEXT,
  last_message_at   TEXT,
  last_message_text TEXT,
  last_from_page    INTEGER DEFAULT 0,
  unread            INTEGER DEFAULT 0,
  updated_at        TEXT
);

CREATE TABLE IF NOT EXISTS messages (
  mid             TEXT PRIMARY KEY,
  conversation_id TEXT,
  page_id         TEXT,
  from_page       INTEGER,
  text            TEXT,
  attachments     TEXT,
  created_time    TEXT
);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_time);

CREATE TABLE IF NOT EXISTS leads (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT UNIQUE,
  page_id         TEXT,
  customer_id     TEXT,
  customer_name   TEXT,
  phone           TEXT,
  address         TEXT,
  note            TEXT,
  status          TEXT DEFAULT 'new',
  created_at      TEXT,
  updated_at      TEXT
);

CREATE TABLE IF NOT EXISTS quick_replies (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  shortcut   TEXT UNIQUE NOT NULL,
  title      TEXT,
  body       TEXT NOT NULL,
  created_at TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS wa_accounts (
  id         TEXT PRIMARY KEY,
  name       TEXT,
  phone      TEXT,
  active     INTEGER DEFAULT 1,
  created_at TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL,       -- super | admin | staff
  pass_hash     TEXT NOT NULL,
  session_key   TEXT NOT NULL,       -- renewed to end every open session of the account
  active        INTEGER NOT NULL DEFAULT 1,
  owner         INTEGER NOT NULL DEFAULT 0, -- the account that ADMIN_PASSWORD opens
  env_hash      TEXT DEFAULT '',
  created_at    TEXT,
  last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS ai_usage (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  at              TEXT NOT NULL,
  turn            TEXT NOT NULL,      -- calls made for the same piece of work
  conversation_id TEXT DEFAULT '',
  mid             TEXT,               -- the message that was sent in the end
  kind            TEXT NOT NULL,      -- reply | picture | voice | details | comment | assist | test | other
  model           TEXT NOT NULL,
  input           INTEGER DEFAULT 0,  -- tokens read, those cached or written included
  cached          INTEGER DEFAULT 0,
  written         INTEGER DEFAULT 0,
  output          INTEGER DEFAULT 0,  -- tokens written, thinking included
  thinking        INTEGER DEFAULT 0,
  seconds         REAL DEFAULT 0,     -- of sound
  usd             REAL                -- null when the model's price is not known
);
CREATE INDEX IF NOT EXISTS idx_usage_at ON ai_usage (at);
CREATE INDEX IF NOT EXISTS idx_usage_turn ON ai_usage (turn);
CREATE TABLE IF NOT EXISTS answers (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  question   TEXT NOT NULL,
  answer     TEXT NOT NULL,
  mid        TEXT DEFAULT '', -- the note for the team this answers
  page_id    TEXT DEFAULT '', -- the page it was asked on; '' is for all
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS tiktok_app (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  app_id     TEXT DEFAULT '',
  app_secret TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS tiktok_accounts (
  id            TEXT PRIMARY KEY,
  name          TEXT,
  username      TEXT,
  access_token  TEXT,
  refresh_token TEXT,
  expires_at    TEXT,
  problem       TEXT DEFAULT '', -- 'webhook' messages cannot arrive | 'login' has to be connected again
  created_at    TEXT,
  updated_at    TEXT
);

CREATE TABLE IF NOT EXISTS ai_settings (
  id               INTEGER PRIMARY KEY CHECK (id = 1),
  enabled          INTEGER DEFAULT 0,
  provider         TEXT DEFAULT 'gemini',
  gemini_api_key   TEXT DEFAULT '',
  gemini_model     TEXT DEFAULT 'gemini-4-hydrogen',
  openai_api_key   TEXT DEFAULT '',
  openai_model     TEXT DEFAULT 'gpt-4o-mini',
  system_prompt    TEXT DEFAULT '',
  handover_minutes INTEGER DEFAULT 15,
  debounce_seconds INTEGER DEFAULT 4,
  referral_secret  TEXT DEFAULT '',
  updated_at       TEXT
);

CREATE TABLE IF NOT EXISTS channel_ai_config (
  channel_id    TEXT PRIMARY KEY,
  enabled       INTEGER DEFAULT 0,
  provider      TEXT DEFAULT '',
  model         TEXT DEFAULT '',
  system_prompt TEXT DEFAULT '',
  updated_at    TEXT
);

CREATE TABLE IF NOT EXISTS crm_settings (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  enabled       INTEGER DEFAULT 0,
  auto_create   INTEGER DEFAULT 1,
  api_url       TEXT DEFAULT 'https://safecommerce.net/api/inbound/order',
  store_id      TEXT DEFAULT '',
  auth_header   TEXT DEFAULT 'Authorization',
  api_key       TEXT DEFAULT '',
  product_code  TEXT DEFAULT 'beltv1',
  product_name  TEXT DEFAULT 'Slimming Belt',
  unit_price    INTEGER DEFAULT 350,
  default_source TEXT DEFAULT 'messenger',
  sc_webhook_secret TEXT DEFAULT '',
  updated_at    TEXT
);

CREATE TABLE IF NOT EXISTS nudge_settings (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  enabled         INTEGER DEFAULT 0,
  min_minutes     INTEGER DEFAULT 12,
  max_hours       INTEGER DEFAULT 6,
  interval_minutes INTEGER DEFAULT 5,
  batch_limit     INTEGER DEFAULT 25,
  honorific       TEXT DEFAULT 'আপু',
  templates       TEXT DEFAULT '',
  updated_at      TEXT
);

CREATE TABLE IF NOT EXISTS products (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  code        TEXT DEFAULT '',
  price       INTEGER NOT NULL,
  qty_prices  TEXT DEFAULT '',
  sizes       TEXT DEFAULT '[]',
  colors      TEXT DEFAULT '[]',
  description TEXT DEFAULT '',
  keywords    TEXT DEFAULT '',
  guide       TEXT DEFAULT '',
  video_url   TEXT DEFAULT '',
  files       TEXT DEFAULT '[]',
  page_ids    TEXT DEFAULT '[]',
  in_stock    INTEGER DEFAULT 1,
  active      INTEGER DEFAULT 1,
  created_at  TEXT,
  updated_at  TEXT
);

CREATE TABLE IF NOT EXISTS shop_settings (
  id               INTEGER PRIMARY KEY CHECK (id = 1),
  agent_mode       TEXT DEFAULT 'off',
  shop_name        TEXT DEFAULT 'Aroshi Shop',
  default_call     TEXT DEFAULT 'আপু',
  delivery_dhaka   INTEGER,
  delivery_outside INTEGER,
  time_dhaka       TEXT DEFAULT '১–২ দিন',
  time_outside     TEXT DEFAULT '২–৩ দিন',
  payment_text     TEXT DEFAULT 'ক্যাশ অন ডেলিভারি',
  public_url       TEXT DEFAULT '',
  updated_at       TEXT
);
INSERT OR IGNORE INTO shop_settings (id) VALUES (1);

CREATE TABLE IF NOT EXISTS ads (
  id          TEXT PRIMARY KEY,
  page_id     TEXT,
  seen        TEXT DEFAULT '',
  written     TEXT DEFAULT '',
  product_ids TEXT DEFAULT '[]',
  updated_at  TEXT
);

CREATE TABLE IF NOT EXISTS fb_posts (
  id          TEXT PRIMARY KEY,
  page_id     TEXT,
  message     TEXT DEFAULT '',
  permalink   TEXT DEFAULT '',
  picture     TEXT DEFAULT '',
  product_ids TEXT DEFAULT '[]',
  picked_by   TEXT DEFAULT '',
  updated_at  TEXT
);

CREATE TABLE IF NOT EXISTS fb_comments (
  id            TEXT PRIMARY KEY,
  page_id       TEXT,
  post_id       TEXT,
  user_id       TEXT DEFAULT '',
  user_name     TEXT DEFAULT '',
  text          TEXT DEFAULT '',
  created_time  TEXT,
  status        TEXT DEFAULT 'new',
  needs_team    INTEGER DEFAULT 0,
  public_text   TEXT DEFAULT '',
  dm_text       TEXT DEFAULT '',
  product_ids   TEXT DEFAULT '[]',
  dm_sent       INTEGER DEFAULT 0,
  error         TEXT DEFAULT '',
  updated_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_fb_comments_post ON fb_comments(post_id, user_id);
CREATE INDEX IF NOT EXISTS idx_fb_comments_time ON fb_comments(created_time);

CREATE TABLE IF NOT EXISTS chat_orders (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL,
  status          TEXT DEFAULT 'draft',
  items           TEXT DEFAULT '[]',
  name            TEXT DEFAULT '',
  phone           TEXT DEFAULT '',
  address         TEXT DEFAULT '',
  zone            TEXT DEFAULT '',
  note            TEXT DEFAULT '',
  delivery        INTEGER,
  total           INTEGER,
  summary_hash    TEXT DEFAULT '',
  created_at      TEXT,
  updated_at      TEXT,
  confirmed_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_chat_orders_conv ON chat_orders(conversation_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_orders_draft ON chat_orders(conversation_id) WHERE status = 'draft';
`);

// ---- migrate older (single-page) databases ----
function ensureColumn(table, col, type) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
  }
}
ensureColumn('conversations', 'page_id', 'TEXT');
ensureColumn('conversations', 'channel', "TEXT DEFAULT 'messenger'");
ensureColumn('conversations', 'last_read_at', 'TEXT');
ensureColumn('conversations', 'local_unread', 'INTEGER DEFAULT 0');
ensureColumn('conversations', 'ai_paused', 'INTEGER DEFAULT 0');
ensureColumn('conversations', 'ai_paused_until', 'TEXT');
ensureColumn('conversations', 'ai_status', 'TEXT');     // latest AI decision for this thread (why it did/didn't reply)
ensureColumn('conversations', 'ai_status_at', 'TEXT');  // ISO time that decision was recorded
ensureColumn('conversations', 'ad_id', 'TEXT');
ensureColumn('conversations', 'ad_title', 'TEXT');
ensureColumn('conversations', 'ad_url', 'TEXT');
ensureColumn('conversations', 'ad_photo', 'TEXT');
ensureColumn('conversations', 'ad_source', 'TEXT');
ensureColumn('conversations', 'folder', "TEXT DEFAULT ''"); // '' | 'done' | 'later'; anything new in the chat clears it
ensureColumn('conversations', 'remind_at', 'TEXT');         // when a 'later' chat comes back
ensureColumn('conversations', 'taps_until', 'TEXT');        // staff sent product cards: their buttons answer until then
ensureColumn('messages', 'page_id', 'TEXT');
ensureColumn('messages', 'sender_type', 'TEXT'); // customer | bot | admin | nudge | system
ensureColumn('messages', 'understood', 'TEXT');  // what a voice message says / a picture shows (see media.js)
ensureColumn('messages', 'payload', 'TEXT');     // what a tapped button stands for (see flow.js)
ensureColumn('chat_orders', 'form_code', 'TEXT'); // secret part of the order form's address
ensureColumn('products', 'photo_colors', "TEXT DEFAULT '{}'"); // file -> colour shown in it
ensureColumn('products', 'stock', "TEXT DEFAULT '{}'");        // "size|colour" -> pieces left; not listed = not counted
ensureColumn('messages', 'staff', 'TEXT');       // name of the staff member who wrote it here
ensureColumn('messages', 'reply_to', 'TEXT');    // mid of the message the customer replied to
ensureColumn('products', 'related', "TEXT DEFAULT '[]'");        // ids of products that go with this one
ensureColumn('shop_settings', 'usd_rate', 'REAL DEFAULT 135'); // taka for a dollar, for the cost page
ensureColumn('shop_settings', 'comment_mode', "TEXT DEFAULT 'off'"); // off | review | auto
ensureColumn('leads', 'page_id', 'TEXT');
ensureColumn('leads', 'channel', "TEXT DEFAULT 'messenger'");
ensureColumn('leads', 'ad_id', 'TEXT');
ensureColumn('leads', 'ad_title', 'TEXT');
ensureColumn('leads', 'ad_url', 'TEXT');
ensureColumn('leads', 'ad_photo', 'TEXT');
ensureColumn('leads', 'ad_source', 'TEXT');
// CRM / order fields
ensureColumn('leads', 'qty', 'INTEGER DEFAULT 1');
ensureColumn('leads', 'unit_price', 'INTEGER');
ensureColumn('leads', 'size', 'TEXT');
ensureColumn('leads', 'color', 'TEXT');
ensureColumn('leads', 'order_id', 'TEXT');
ensureColumn('leads', 'crm_status', 'TEXT');
ensureColumn('leads', 'crm_amount', 'INTEGER');
ensureColumn('leads', 'crm_synced_at', 'TEXT');
ensureColumn('crm_settings', 'sc_webhook_secret', 'TEXT');
ensureColumn('conversations', 'last_nudge_at', 'TEXT');
ensureColumn('conversations', 'nudge_count', 'INTEGER DEFAULT 0');
ensureColumn('conversations', 'is_test', 'INTEGER DEFAULT 0'); // practice mode answers only these; never sent to the CRM
ensureColumn('conversations', 'call_as', 'TEXT');              // how this customer is addressed (আপু / ভাইয়া), only when the name made it clear
ensureColumn('leads', 'prev_order_ids', 'TEXT');               // CRM ids of earlier orders, as ",id1,id2,"
// A number goes to the CRM as soon as it is typed (see crm.js).
ensureColumn('leads', 'crm_early', 'INTEGER DEFAULT 0');       // 1: sent by itself, the customer has not confirmed an order in the chat
ensureColumn('leads', 'crm_due', 'TEXT');                      // when to try (again); empty when nothing is waiting
ensureColumn('leads', 'crm_tries', 'INTEGER DEFAULT 0');
ensureColumn('leads', 'crm_error', 'TEXT');
ensureColumn('leads', 'crm_sent', 'TEXT');                     // what the CRM was last told, as JSON
ensureColumn('leads', 'details_due', 'TEXT');                  // when to read the order details out of the chat (see details.js)
ensureColumn('leads', 'chat_details', 'TEXT');                 // what was last read there, as JSON
ensureColumn('leads', 'crm_event_at', 'TEXT');                 // when the CRM's last news about this order happened
ensureColumn('crm_settings', 'notify_customer', 'INTEGER DEFAULT 0'); // message the customer when the order moves on
ensureColumn('crm_settings', 'sc_last_event_at', 'TEXT');
ensureColumn('leads', 'phone_said', 'TEXT');                   // the message the number came in
// Smart reply tiers: debounce/quiet-gap delay (seconds) per priority tier.
ensureColumn('tiktok_accounts', 'problem', "TEXT DEFAULT ''");
ensureColumn('answers', 'page_id', "TEXT DEFAULT ''");
ensureColumn('ai_settings', 'reply_delay_new', 'INTEGER DEFAULT 12');   // new customer, no phone yet (high priority)
ensureColumn('ai_settings', 'reply_delay_low', 'INTEGER DEFAULT 75');   // phone given / returning customer (de-prioritised ~10%)
// Messenger webhook: verify token for the subscription handshake (shown to the user
// to paste into Meta), and an optional app secret to validate payload signatures.
ensureColumn('ai_settings', 'webhook_verify_token', 'TEXT');
ensureColumn('ai_settings', 'webhook_app_secret', 'TEXT');
// Bundle prices, e.g. "2=600" (2 pieces cost 600 in total).
ensureColumn('crm_settings', 'qty_prices', 'TEXT');
db.exec(`UPDATE crm_settings SET qty_prices = CASE WHEN product_code = 'beltv1' AND unit_price = 350 THEN '2=600' ELSE '' END WHERE qty_prices IS NULL`);
// One-time repair: older rules mistook pre-sale questions ("রিটার্ন করা যাবে?") for
// complaints and muted the bot for 30 days. Unmute those who never gave a phone or ordered.
if (db.pragma('user_version', { simple: true }) < 1) {
  db.prepare(`
    UPDATE conversations SET ai_paused_until = NULL, ai_status = NULL
    WHERE ai_paused_until > ?
      AND id IN (SELECT conversation_id FROM leads
                 WHERE COALESCE(phone, '') = '' AND COALESCE(order_id, '') = '' AND COALESCE(status, 'new') = 'new')
  `).run(new Date(Date.now() + 2 * 24 * 3600_000).toISOString());
  db.pragma('user_version = 1');
}
db.exec(`CREATE INDEX IF NOT EXISTS idx_messages_side ON messages(conversation_id, from_page, created_time)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_conv_page ON conversations(page_id, last_message_at)`);
db.exec(`UPDATE conversations SET channel = 'messenger' WHERE channel IS NULL OR channel = ''`);
db.exec(`UPDATE leads SET channel = 'messenger' WHERE channel IS NULL OR channel = ''`);
// Initialize last_read_at for pre-existing read conversations so upgrading does not falsely mark old chats unread.
db.exec(`UPDATE conversations SET last_read_at = last_message_at WHERE last_read_at IS NULL AND COALESCE(unread, 0) = 0 AND last_message_at IS NOT NULL`);

// ---- conversations ----
const _upConv = db.prepare(`
INSERT INTO conversations (id, page_id, channel, customer_id, customer_name, last_message_at, last_message_text, last_from_page, unread, updated_at)
VALUES (@id, @page_id, @channel, @customer_id, @customer_name, @last_message_at, @last_message_text, @last_from_page, @unread, @updated_at)
ON CONFLICT(id) DO UPDATE SET
  page_id           = excluded.page_id,
  channel           = excluded.channel,
  customer_id       = CASE WHEN excluded.customer_id <> '' THEN excluded.customer_id ELSE conversations.customer_id END,
  customer_name     = CASE WHEN excluded.customer_name <> '' AND excluded.customer_name <> 'Unknown' THEN excluded.customer_name ELSE conversations.customer_name END,
  last_message_at   = CASE
                        WHEN excluded.last_message_at >= COALESCE(conversations.last_message_at, '')
                        THEN excluded.last_message_at
                        ELSE conversations.last_message_at
                      END,
  last_message_text = CASE
                        WHEN excluded.last_message_at >= COALESCE(conversations.last_message_at, '')
                        THEN excluded.last_message_text
                        ELSE conversations.last_message_text
                      END,
  last_from_page    = CASE
                        WHEN excluded.last_message_at >= COALESCE(conversations.last_message_at, '')
                        THEN excluded.last_from_page
                        ELSE conversations.last_from_page
                      END,
  unread            = CASE
                        WHEN conversations.last_read_at IS NULL OR excluded.last_message_at > conversations.last_read_at
                        THEN excluded.unread
                        ELSE 0
                      END,
  updated_at        = excluded.updated_at
`);
export function upsertConversation(c) {
  _upConv.run({
    id: c.id,
    page_id: c.page_id || '',
    channel: c.channel || 'messenger',
    customer_id: c.customer_id || '',
    customer_name: c.customer_name || '',
    last_message_at: c.last_message_at || new Date().toISOString(),
    last_message_text: c.last_message_text || '',
    last_from_page: c.last_from_page ? 1 : 0,
    unread: Number(c.unread || 0),
    updated_at: new Date().toISOString(),
  });
}

const _incLocalUnread = db.prepare(`
UPDATE conversations
SET local_unread = COALESCE(local_unread, 0) + ?, updated_at = ?
WHERE id = ?
`);
export function incrementLocalUnread(id, count = 1) {
  if (!count || count <= 0) return;
  _incLocalUnread.run(count, new Date().toISOString(), id);
  setConversationFolder(id, 'open');
}

const _markConvRead = db.prepare(`
UPDATE conversations
SET local_unread = 0,
    unread = 0,
    last_read_at = CASE
                     WHEN COALESCE(last_message_at, '') > ? THEN last_message_at
                     ELSE ?
                   END,
    updated_at = ?
WHERE id = ?
`);
export function markConversationRead(id) {
  const now = new Date().toISOString();
  _markConvRead.run(now, now, now, id);
}

const _touchConvOnSend = db.prepare(`
UPDATE conversations
SET last_message_at = ?,
    last_message_text = ?,
    last_from_page = 1,
    local_unread = 0,
    unread = 0,
    last_read_at = ?,
    updated_at = ?
WHERE id = ?
`);
export function touchConversationOnSend(id, text, createdAt) {
  const ts = createdAt || new Date().toISOString();
  _touchConvOnSend.run(ts, text || '', ts, ts, id);
}

export function countConversations() {
  return db.prepare(`SELECT COUNT(*) AS n FROM conversations`).get().n;
}

export function getConversationsList(pageId) {
  let q = `
    SELECT c.id, c.page_id, COALESCE(c.channel, 'messenger') AS channel,
           c.customer_id, c.customer_name,
           c.last_message_at, c.last_message_text, c.last_from_page,
           c.last_read_at, c.updated_at,
           COALESCE(c.ai_paused, 0) AS ai_paused,
           c.ai_paused_until, c.ai_status, c.ai_status_at, COALESCE(c.is_test, 0) AS is_test,
           c.ad_id, c.ad_title, c.ad_url, c.ad_photo, c.ad_source, c.remind_at,
           CASE
             WHEN c.folder = 'later' AND c.remind_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now') THEN 'due'
             ELSE COALESCE(NULLIF(c.folder, ''), 'open')
           END AS folder,
           CASE
             WHEN COALESCE(c.local_unread, 0) > 0 THEN c.local_unread
             WHEN COALESCE(c.unread, 0) > 0 AND (c.last_read_at IS NULL OR c.last_message_at > c.last_read_at) THEN c.unread
             ELSE 0
           END AS unread,
           (SELECT MAX(created_time) FROM messages m WHERE m.conversation_id = c.id AND m.from_page = 0) AS last_customer_at,
           l.id      AS lead_id,
           l.phone   AS lead_phone,
           l.address AS lead_address,
           l.note    AS lead_note,
           l.status  AS lead_status
    FROM conversations c
    LEFT JOIN leads l ON l.conversation_id = c.id`;
  const args = [];
  if (pageId && pageId !== 'all') { q += ` WHERE c.page_id = ?`; args.push(pageId); }
  q += ` ORDER BY c.last_message_at DESC`;
  return db.prepare(q).all(...args);
}

export function setConversationFolder(id, folder, remindAt = null) {
  db.prepare(`UPDATE conversations SET folder = ?, remind_at = ? WHERE id = ?`).run(folder === 'open' ? '' : folder, remindAt, String(id));
}
export function setTapsUntil(id, iso) {
  db.prepare(`UPDATE conversations SET taps_until = ? WHERE id = ?`).run(iso, String(id));
}

// The same Bengali word can be typed two ways (য় as one letter or as য + a dot).
const JOINED = { 'ড়': '\u09dc', 'ঢ়': '\u09dd', 'য়': '\u09df' };
const spellings = (q) => {
  const apart = q.normalize('NFC');
  return [...new Set([q, apart, apart.replace(/[ডঢয]\u09bc/g, (c) => JOINED[c.normalize('NFC')] || c)])];
};
const SEARCH_LIMIT = 50;

// Chats that mention `q` in any message, in the customer's details or as an order number.
// Newest first: [{ id, snippet }].
export function searchConversations(q) {
  const term = String(q || '').trim();
  if ([...term].length < 2) return [];
  const digits = term.replace(/[০-৯]/g, (d) => d.charCodeAt(0) - 0x09e6);
  const terms = [...new Set([...spellings(term), digits])].map((t) => '%' + t.replace(/[\\%_]/g, '\\$&') + '%');
  const any = (col) => '(' + terms.map(() => `${col} LIKE ? ESCAPE '\\'`).join(' OR ') + ')';
  const found = new Map();
  const add = (rows) => { for (const r of rows) if (!found.has(r.id)) found.set(r.id, r); };
  if (/^#\d+$/.test(digits)) {
    add(db.prepare(`SELECT conversation_id AS id, name AS snippet FROM chat_orders WHERE id = ? AND status = 'confirmed'`).all(Number(digits.slice(1)) - 1000));
  }
  add(db.prepare(`SELECT conversation_id AS id, COALESCE(NULLIF(address, ''), phone, note) AS snippet FROM leads
    WHERE ${any('phone')} OR ${any('address')} OR ${any('note')} LIMIT ${SEARCH_LIMIT}`).all(...terms, ...terms, ...terms));
  add(db.prepare(`SELECT conversation_id AS id, text AS snippet, MAX(created_time) AS at FROM messages
    WHERE ${any('text')} GROUP BY conversation_id ORDER BY at DESC LIMIT ${SEARCH_LIMIT}`).all(...terms));
  return [...found.values()].map(({ id, snippet }) => ({ id, snippet: around(snippet || '', term) }));
}
function around(text, term) {
  const at = Math.max(0, text.toLowerCase().indexOf(term.toLowerCase()) - 24);
  return (at ? '…' : '') + text.slice(at, at + 110).replace(/\s+/g, ' ');
}

const _getConv = db.prepare(`SELECT * FROM conversations WHERE id = ?`);
export function getConversation(id) {
  return _getConv.get(id);
}

const _findConvByCust = db.prepare(`SELECT * FROM conversations WHERE page_id = ? AND customer_id = ? ORDER BY last_message_at DESC LIMIT 1`);
export function findConversationByCustomer(pageId, customerId) {
  return _findConvByCust.get(String(pageId || ''), String(customerId || ''));
}

export function setConversationAdInfo(convId, ad = {}) {
  const adId = ad.ad_id ? String(ad.ad_id).trim() : '';
  const adTitle = ad.ad_title ? String(ad.ad_title).trim() : '';
  const adUrl = ad.ad_url ? String(ad.ad_url).trim() : '';
  const adPhoto = ad.ad_photo ? String(ad.ad_photo).trim() : '';
  const adSource = ad.ad_source ? String(ad.ad_source).trim() : '';
  if (!adId && !adTitle && !adUrl) return;
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE conversations
    SET ad_id     = CASE WHEN ? <> '' THEN ? ELSE ad_id END,
        ad_title  = CASE WHEN ? <> '' THEN ? ELSE ad_title END,
        ad_url    = CASE WHEN ? <> '' THEN ? ELSE ad_url END,
        ad_photo  = CASE WHEN ? <> '' THEN ? ELSE ad_photo END,
        ad_source = CASE WHEN ? <> '' THEN ? ELSE ad_source END,
        updated_at = ?
    WHERE id = ?
  `).run(adId, adId, adTitle, adTitle, adUrl, adUrl, adPhoto, adPhoto, adSource, adSource, now, convId);
  db.prepare(`
    UPDATE leads
    SET ad_id     = CASE WHEN ? <> '' THEN ? ELSE ad_id END,
        ad_title  = CASE WHEN ? <> '' THEN ? ELSE ad_title END,
        ad_url    = CASE WHEN ? <> '' THEN ? ELSE ad_url END,
        ad_photo  = CASE WHEN ? <> '' THEN ? ELSE ad_photo END,
        ad_source = CASE WHEN ? <> '' THEN ? ELSE ad_source END,
        updated_at = ?
    WHERE conversation_id = ?
  `).run(adId, adId, adTitle, adTitle, adUrl, adUrl, adPhoto, adPhoto, adSource, adSource, now, convId);
}

export function setConversationAiPaused(convId, paused) {
  const now = new Date().toISOString();
  if (paused) {
    db.prepare(`UPDATE conversations SET ai_paused = 1, updated_at = ? WHERE id = ?`).run(now, convId);
  } else {
    db.prepare(`UPDATE conversations SET ai_paused = 0, ai_paused_until = NULL, updated_at = ? WHERE id = ?`).run(now, convId);
  }
}

export function pauseConversationAiUntil(convId, untilIso) {
  db.prepare(`UPDATE conversations SET ai_paused_until = ?, updated_at = ? WHERE id = ?`)
    .run(untilIso || null, new Date().toISOString(), convId);
}

// Threads whose last bot decision means "still owed an answer" and that are not paused now.
export function getRecoverableConversations(sinceIso) {
  return db.prepare(`
    SELECT id, ai_status, ai_status_at FROM conversations
    WHERE ai_status IN ('waiting', 'generating', 'handover_active', 'error')
      AND COALESCE(ai_paused, 0) = 0
      AND (ai_paused_until IS NULL OR ai_paused_until <= ?)
      AND last_message_at >= ?
    ORDER BY last_message_at ASC
  `).all(new Date().toISOString(), sinceIso);
}

const _lastCustomerAt = db.prepare(`SELECT MAX(created_time) AS t FROM messages WHERE conversation_id = ? AND from_page = 0`);
export function getLastCustomerAt(convId) {
  return _lastCustomerAt.get(String(convId || '')).t || null;
}

const _setAiStatus = db.prepare(`UPDATE conversations SET ai_status = ?, ai_status_at = ? WHERE id = ?`);
// Records the bot's latest decision for a thread so the inbox UI can show why it is
// (or isn't) replying, and since when. Returns the timestamp it stamped.
export function setAiStatus(convId, status) {
  const at = new Date().toISOString();
  _setAiStatus.run(status || null, at, convId);
  return at;
}

// ---- messages ----
const _insMsg = db.prepare(`
INSERT OR IGNORE INTO messages (mid, conversation_id, page_id, from_page, sender_type, text, attachments, payload, created_time)
VALUES (@mid, @conversation_id, @page_id, @from_page, @sender_type, @text, @attachments, @payload, @created_time)
`);
// Everything the shop has written in a chat, however long it is.
export const getPageTexts = (convId) => db.prepare(`SELECT text FROM messages WHERE conversation_id = ? AND from_page = 1 AND COALESCE(sender_type, '') <> 'system' AND text <> ''`)
  .pluck().all(convId);

export function insertMessageIfNew(m) {
  const info = _insMsg.run({
    mid: m.mid,
    conversation_id: m.conversation_id,
    page_id: m.page_id || '',
    from_page: m.from_page ? 1 : 0,
    sender_type: m.sender_type || (m.from_page ? 'admin' : 'customer'),
    text: m.text || '',
    attachments: m.attachments || null,
    payload: m.payload || null,
    created_time: m.created_time || new Date().toISOString(),
  });
  // Facebook's own copy of a tap may have come first, without what the button stands for.
  const added = !info.changes && m.payload
    && db.prepare(`UPDATE messages SET payload = ? WHERE mid = ? AND conversation_id = ? AND payload IS NULL`).run(m.payload, m.mid, m.conversation_id).changes;
  // Facebook's copy does not say who of the staff wrote it.
  if (m.staff) db.prepare(`UPDATE messages SET staff = ? WHERE mid = ?`).run(m.staff, m.mid);
  return info.changes > 0 || !!added;
}

const _getMsgs = db.prepare(`
SELECT mid, conversation_id, page_id, from_page, sender_type, staff, text, attachments, understood, payload, reply_to, created_time FROM (
  SELECT mid, conversation_id, page_id, from_page, sender_type, staff, text, attachments, understood, payload, reply_to, created_time, rowid AS _rid
  FROM messages
  WHERE conversation_id = ?
  ORDER BY created_time DESC, rowid DESC
  LIMIT ?
) ORDER BY created_time ASC, _rid ASC
`);
const messageRow = (m) => ({
  ...m,
  attachments: m.attachments ? safeParse(m.attachments) : null,
  understood: m.understood ? safeParse(m.understood) : null,
});
export function getMessages(id, limit) {
  return _getMsgs.all(id, limit || 300).map(messageRow);
}

const _getMsg = db.prepare(`SELECT * FROM messages WHERE mid = ?`);
export function getMessage(mid) {
  const m = _getMsg.get(String(mid));
  return m ? messageRow(m) : null;
}
// A few words of the message that was replied to, for the chat window.
export function quotePreview(mid) {
  const m = mid ? getMessage(mid) : null;
  if (!m) return null;
  const att = (m.attachments || [])[0];
  const what = !att ? '' : att.type === 'product_cards' ? '[কার্ড] ' + att.cards.map((c) => c.title).join(', ') : att.product ? '[ছবি] ' + att.product.title : '[অ্যাটাচমেন্ট]';
  return { mid: m.mid, from_page: m.from_page, text: (m.text || what).slice(0, 160) };
}
export function setMessageUnderstood(mid, found) {
  db.prepare(`UPDATE messages SET understood = ? WHERE mid = ?`).run(JSON.stringify(found), String(mid));
}
export function setMessageReplyTo(mid, replyTo) {
  db.prepare(`UPDATE messages SET reply_to = ? WHERE mid = ?`).run(String(replyTo), String(mid));
}
// Our own send that Facebook's copy reached first: put back who sent it and what was in it.
export function setMessageContent(mid, { text, attachments, sender_type }) {
  db.prepare(`UPDATE messages SET text = ?, attachments = ?, sender_type = ? WHERE mid = ?`)
    .run(text, attachments && JSON.stringify(attachments), sender_type, String(mid));
}

function safeParse(s) {
  try { return JSON.parse(s); } catch { return null; }
}

// ---- leads ----
const _insLead = db.prepare(`
INSERT OR IGNORE INTO leads (conversation_id, page_id, channel, customer_id, customer_name, status, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, 'new', ?, ?)
`);
const _fillLeadName = db.prepare(`UPDATE leads SET customer_name = ? WHERE conversation_id = ? AND (customer_name IS NULL OR customer_name = '' OR customer_name = 'Unknown')`);
const _fillLeadPsid = db.prepare(`UPDATE leads SET customer_id = ? WHERE conversation_id = ? AND (customer_id IS NULL OR customer_id = '')`);
const _fillLeadPage = db.prepare(`UPDATE leads SET page_id = ? WHERE conversation_id = ? AND (page_id IS NULL OR page_id = '')`);
export function upsertLead({ conversation_id, page_id, channel, customer_id, customer_name }) {
  const now = new Date().toISOString();
  _insLead.run(conversation_id, page_id || '', channel || 'messenger', customer_id || '', customer_name || '', now, now);
  if (customer_name && customer_name !== 'Unknown') _fillLeadName.run(customer_name, conversation_id);
  if (customer_id) _fillLeadPsid.run(customer_id, conversation_id);
  if (page_id) _fillLeadPage.run(page_id, conversation_id);
}

const _setPhone = db.prepare(`UPDATE leads SET phone = ?, updated_at = ? WHERE conversation_id = ? AND (phone IS NULL OR phone = '')`);
export function setLeadPhoneIfEmpty(conversation_id, phone) {
  _setPhone.run(phone, new Date().toISOString(), conversation_id);
}

export function getLeads(status, pageId) {
  const where = [`COALESCE(l.channel, '') <> 'practice'`];
  const args = [];
  if (pageId && pageId !== 'all') { where.push('l.page_id = ?'); args.push(pageId); }
  if (status && status !== 'all') {
    if (status === 'has_phone') where.push(`l.phone IS NOT NULL AND l.phone <> ''`);
    else { where.push('l.status = ?'); args.push(status); }
  }
  let q = `
    SELECT l.*, c.last_message_at, c.last_message_text, c.unread
    FROM leads l
    LEFT JOIN conversations c ON c.id = l.conversation_id`;
  if (where.length) q += ' WHERE ' + where.join(' AND ');
  q += ` ORDER BY c.last_message_at DESC`;
  return db.prepare(q).all(...args);
}

export function getLeadByConversation(convId) {
  return db.prepare(`SELECT * FROM leads WHERE conversation_id = ?`).get(String(convId || ''));
}

export const LEAD_STATUSES = ['new', 'contacted', 'confirmed', 'done', 'cancelled'];
export function updateLead(id, fields) {
  const allowed = ['customer_name', 'phone', 'address', 'note', 'status', 'qty', 'unit_price', 'size', 'color'];
  const sets = [];
  const args = [];
  if ('status' in fields && !LEAD_STATUSES.includes(fields.status)) throw new Error('অর্ডারের অবস্থাটা চেনা যায়নি');
  for (const k of allowed) {
    if (k in fields && fields[k] !== null && typeof fields[k] === 'object') throw new Error('তথ্যের ধরন ঠিক নয়');
    if (k in fields) { sets.push(`${k} = ?`); args.push(fields[k]); }
  }
  if (!sets.length) return;
  sets.push('updated_at = ?');
  args.push(new Date().toISOString());
  args.push(id);
  db.prepare(`UPDATE leads SET ${sets.join(', ')} WHERE id = ?`).run(...args);
}

export function getLeadById(id) {
  return db.prepare(`SELECT * FROM leads WHERE id = ?`).get(Number(id));
}

export function getLeadByOrderId(orderId) {
  const oid = String(orderId || '').trim();
  if (!oid) return null;
  return db.prepare(`SELECT * FROM leads WHERE order_id = ? ORDER BY updated_at DESC LIMIT 1`).get(oid)
    || db.prepare(`SELECT * FROM leads WHERE instr(COALESCE(prev_order_ids, ''), ?) > 0 LIMIT 1`).get(`,${oid},`);
}

// Record the result of a CRM push on the lead (order id / status / amount).
export function setLeadCrmResult(convId, { order_id, crm_status, crm_amount } = {}) {
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE leads
    SET order_id      = CASE WHEN ? <> '' THEN ? ELSE order_id END,
        crm_status    = CASE WHEN ? <> '' THEN ? ELSE crm_status END,
        crm_amount    = CASE WHEN ? IS NOT NULL THEN ? ELSE crm_amount END,
        crm_synced_at = ?,
        updated_at    = ?
    WHERE conversation_id = ?
  `).run(
    String(order_id || ''), String(order_id || ''),
    String(crm_status || ''), String(crm_status || ''),
    (crm_amount == null ? null : Number(crm_amount)), (crm_amount == null ? null : Number(crm_amount)),
    now, now, String(convId || '')
  );
}

const CRM_STATE = ['crm_early', 'crm_due', 'crm_tries', 'crm_error', 'crm_sent', 'phone_said', 'prev_order_ids', 'crm_status', 'crm_event_at', 'address', 'status', 'details_due', 'chat_details'];
export function setLeadCrmState(convId, fields) {
  const keys = Object.keys(fields).filter((k) => CRM_STATE.includes(k));
  db.prepare(`UPDATE leads SET ${keys.map((k) => k + ' = ?').join(', ')} WHERE conversation_id = ?`).run(...keys.map((k) => fields[k]), String(convId));
}
export const getDueDetails = (nowIso) => db.prepare(`SELECT conversation_id FROM leads WHERE details_due <= ? LIMIT 20`).all(nowIso).map((r) => r.conversation_id);
export const getLeadsWithOrder = (orderId) => db.prepare(`SELECT * FROM leads WHERE order_id = ?`).all(String(orderId || '-'));
export const getLeadsInCrm = (sinceIso) => db.prepare(`SELECT * FROM leads WHERE COALESCE(order_id, '') <> '' AND crm_synced_at >= ? ORDER BY crm_synced_at DESC`).all(sinceIso);
// The order this chat had is over; what comes next is another one.
export function closeLeadOrder(convId) {
  db.prepare(`UPDATE leads SET prev_order_ids = COALESCE(prev_order_ids, ',') || order_id || ',', order_id = NULL, status = 'new',
    crm_early = 0, crm_status = NULL, crm_amount = NULL, crm_sent = NULL, crm_error = NULL, crm_event_at = NULL
    WHERE conversation_id = ? AND COALESCE(order_id, '') <> ''`).run(String(convId));
}
export const noteCrmEvent = () => db.prepare(`UPDATE crm_settings SET sc_last_event_at = ? WHERE id = 1`).run(new Date().toISOString());
export function getDueLeads(nowIso) {
  return db.prepare(`SELECT conversation_id FROM leads WHERE crm_due <= ? ORDER BY crm_due LIMIT 50`).all(nowIso).map((r) => r.conversation_id);
}

// ---- pages (managed from the UI) ----
function maskToken(t) {
  if (!t) return '';
  const s = String(t);
  return s.length <= 4 ? '••••' : '••••' + s.slice(-4);
}
export function listPages() {
  return db.prepare(`SELECT * FROM pages WHERE active = 1 ORDER BY created_at ASC`).all();
}
export function listAllPages() {
  return db.prepare(`SELECT * FROM pages ORDER BY created_at ASC`).all();
}
export function getPageById(id) {
  return db.prepare(`SELECT * FROM pages WHERE id = ?`).get(String(id));
}
export function countPages() {
  return db.prepare(`SELECT COUNT(*) AS n FROM pages`).get().n;
}
// token is updated only when a non-empty value is supplied (keeps the old one otherwise)
export function savePage({ id, name, token, active }) {
  if (!id) throw new Error('page id দরকার');
  const now = new Date().toISOString();
  const existing = getPageById(id);
  const tok = token && String(token).trim() ? String(token).trim() : (existing ? existing.token : '');
  const act = active === undefined ? (existing ? existing.active : 1) : (active ? 1 : 0);
  if (existing) {
    db.prepare(`UPDATE pages SET name = ?, token = ?, active = ?, updated_at = ? WHERE id = ?`)
      .run(name || existing.name, tok, act, now, String(id));
  } else {
    db.prepare(`INSERT INTO pages (id, name, token, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(String(id), name || String(id), tok, act, now, now);
  }
}
export function deletePage(id) {
  db.prepare(`DELETE FROM pages WHERE id = ?`).run(String(id));
}
// Safe view for the browser — never exposes the token itself.
export function listPagesPublic(activeOnly) {
  const rows = activeOnly ? listPages() : listAllPages();
  return rows.map((p) => ({
    id: p.id,
    name: p.name,
    active: !!p.active,
    has_token: !!p.token,
    token_hint: maskToken(p.token),
  }));
}

// ---- quick replies ----
const DEFAULT_QUICK_REPLIES = [
  {
    shortcut: 'সালাম',
    title: 'স্বাগতম ও সালাম',
    body: 'আসসালামু আলাইকুম! Aroshi Shop-এ যোগাযোগ করার জন্য ধন্যবাদ। কীভাবে আপনাকে সাহায্য করতে পারি?',
  },
  {
    shortcut: 'ডেলিভারি',
    title: 'ডেলিভারি চার্জ ও সময়',
    body: 'ঢাকার ভেতরে ডেলিভারি চার্জ ৬০ টাকা (১-২ দিন) এবং ঢাকার বাইরে ১২০ টাকা (২-৩ দিন)। সম্পূর্ণ ক্যাশ অন ডেলিভারি সুবিধা রয়েছে।',
  },
  {
    shortcut: 'অর্ডার',
    title: 'অর্ডার কনফার্ম তথ্য',
    body: 'অর্ডারটি কনফার্ম করতে অনুগ্রহ করে আপনার:\n১. পুরো নাম\n২. মোবাইল নম্বর\n৩. সম্পূর্ণ ঠিকানা\nপাঠিয়ে দিন।',
  },
];

function seedDefaultQuickReplies() {
  const n = db.prepare(`SELECT COUNT(*) AS n FROM quick_replies`).get().n;
  if (n > 0) return;
  const now = new Date().toISOString();
  const ins = db.prepare(`
    INSERT OR IGNORE INTO quick_replies (shortcut, title, body, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  for (const r of DEFAULT_QUICK_REPLIES) {
    ins.run(r.shortcut, r.title, r.body, now, now);
  }
}
seedDefaultQuickReplies();

export function listQuickReplies() {
  return db.prepare(`SELECT id, shortcut, title, body, updated_at FROM quick_replies ORDER BY id ASC`).all();
}

export function saveQuickReply({ id, shortcut, title, body }) {
  const sc = String(shortcut || '').trim().replace(/^\/+/, '');
  const bd = String(body || '').trim();
  const tt = String(title || '').trim() || sc;
  if (!sc) throw new Error('শর্টকাট নাম দরকার (যেমন: দাম)');
  if (!bd) throw new Error('মেসেজ টেক্সট দরকার');
  const now = new Date().toISOString();
  if (id) {
    db.prepare(`UPDATE quick_replies SET shortcut = ?, title = ?, body = ?, updated_at = ? WHERE id = ?`)
      .run(sc, tt, bd, now, Number(id));
    return db.prepare(`SELECT id, shortcut, title, body, updated_at FROM quick_replies WHERE id = ?`).get(Number(id));
  }
  const info = db.prepare(`INSERT INTO quick_replies (shortcut, title, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`)
    .run(sc, tt, bd, now, now);
  return db.prepare(`SELECT id, shortcut, title, body, updated_at FROM quick_replies WHERE id = ?`).get(info.lastInsertRowid);
}

export function deleteQuickReply(id) {
  db.prepare(`DELETE FROM quick_replies WHERE id = ?`).run(Number(id));
}

// ---- WhatsApp accounts (Baileys) ----
export function listWaAccounts() {
  return db.prepare(`SELECT * FROM wa_accounts ORDER BY created_at ASC`).all();
}
export function listActiveWaAccounts() {
  return db.prepare(`SELECT * FROM wa_accounts WHERE active = 1 ORDER BY created_at ASC`).all();
}
export function getWaAccount(id) {
  return db.prepare(`SELECT * FROM wa_accounts WHERE id = ?`).get(String(id));
}
export function saveWaAccount({ id, name, phone, active }) {
  const now = new Date().toISOString();
  const accId = id ? String(id).trim() : 'wa_' + Date.now();
  const existing = getWaAccount(accId);
  const nm = (name && String(name).trim()) || (existing ? existing.name : 'WhatsApp');
  const ph = phone !== undefined ? String(phone || '') : (existing ? existing.phone || '' : '');
  const act = active === undefined ? (existing ? existing.active : 1) : (active ? 1 : 0);
  if (existing) {
    db.prepare(`UPDATE wa_accounts SET name = ?, phone = ?, active = ?, updated_at = ? WHERE id = ?`)
      .run(nm, ph, act, now, accId);
  } else {
    db.prepare(`INSERT INTO wa_accounts (id, name, phone, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(accId, nm, ph, act, now, now);
  }
  return getWaAccount(accId);
}
export function setWaAccountPhone(id, phone) {
  db.prepare(`UPDATE wa_accounts SET phone = ?, updated_at = ? WHERE id = ?`)
    .run(String(phone || ''), new Date().toISOString(), String(id));
}
export function deleteWaAccount(id) {
  db.prepare(`DELETE FROM wa_accounts WHERE id = ?`).run(String(id));
}

// ---- TikTok ----
export const getTiktokApp = () => db.prepare(`SELECT app_id, app_secret FROM tiktok_app WHERE id = 1`).get() || { app_id: '', app_secret: '' };
// An empty secret keeps the one already saved.
export function saveTiktokApp({ app_id, app_secret }) {
  db.prepare(`INSERT INTO tiktok_app (id, app_id, app_secret) VALUES (1, @app_id, @app_secret)
    ON CONFLICT(id) DO UPDATE SET app_id = excluded.app_id, app_secret = CASE WHEN excluded.app_secret = '' THEN app_secret ELSE excluded.app_secret END`)
    .run({ app_id: String(app_id || '').trim(), app_secret: String(app_secret || '').trim() });
}
export const listTiktokAccounts = () => db.prepare(`SELECT id, name, username, problem, updated_at FROM tiktok_accounts ORDER BY created_at`).all();
export const getTiktokAccount = (id) => db.prepare(`SELECT * FROM tiktok_accounts WHERE id = ?`).get(String(id));
export function saveTiktokAccount(fields) {
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO tiktok_accounts (id, name, username, access_token, refresh_token, expires_at, problem, created_at, updated_at)
    VALUES (@id, @name, @username, @access_token, @refresh_token, @expires_at, @problem, @now, @now)
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, username = excluded.username, access_token = excluded.access_token,
      refresh_token = excluded.refresh_token, expires_at = excluded.expires_at, problem = excluded.problem, updated_at = excluded.updated_at`)
    .run({ name: '', username: '', problem: '', ...getTiktokAccount(fields.id), ...fields, now });
  return getTiktokAccount(fields.id);
}
export const deleteTiktokAccount = (id) => db.prepare(`DELETE FROM tiktok_accounts WHERE id = ?`).run(String(id));

// ---- AI settings & per-channel AI config ----
// Shop-specific FACTS only (products, prices, delivery). The behavioural rules
// (human tone, new-vs-old order handling, anti-filler, phone collection, handover)
// are enforced in code inside ai.js buildSystemInstruction, so they always apply
// even if this note is edited. Add/adjust your product list here from the UI.
const DEFAULT_AI_PROMPT = `[শপের তথ্য — Aroshi Shop]
- স্লিমিং বেল্ট: ১ পিস ৩৫০৳, ২ পিস ৬০০৳। ডেলিভারি ফ্রি, সারা দেশে ক্যাশ অন ডেলিভারি।
- অন্য প্রোডাক্ট (যেমন এনার্জি বুস্টার) থাকলে দাম/বিবরণ এখানে যোগ করুন — এখানে না থাকলে AI দাম বানাবে না, প্রতিনিধি নিশ্চিত করে জানাবে বলবে।
- ডেলিভারি সময়: ঢাকায় ১–২ দিন, ঢাকার বাইরে ২–৩ দিন (আনুমানিক)।`;

function ensureAiSettingsRow() {
  const row = db.prepare(`SELECT * FROM ai_settings WHERE id = 1`).get();
  if (!row) {
    const now = new Date().toISOString();
    const secret = process.env.REFERRAL_SECRET || crypto.randomBytes(16).toString('hex');
    db.prepare(`
      INSERT INTO ai_settings (id, enabled, provider, gemini_api_key, gemini_model, openai_api_key, openai_model, system_prompt, handover_minutes, debounce_seconds, referral_secret, updated_at)
      VALUES (1, 0, 'gemini', ?, 'gemini-4-hydrogen', ?, 'gpt-4o-mini', ?, 15, 4, ?, ?)
    `).run(
      process.env.GEMINI_API_KEY || '',
      process.env.OPENAI_API_KEY || '',
      DEFAULT_AI_PROMPT,
      secret,
      now
    );
  } else if (!row.referral_secret) {
    const secret = process.env.REFERRAL_SECRET || crypto.randomBytes(16).toString('hex');
    db.prepare(`UPDATE ai_settings SET referral_secret = ? WHERE id = 1`).run(secret);
  }
}
ensureAiSettingsRow();

export function getAiSettingsRaw() {
  ensureAiSettingsRow();
  return db.prepare(`SELECT * FROM ai_settings WHERE id = 1`).get();
}

// Messenger webhook config. The verify token is created on first use so the user
// always has one to paste into Meta; the app secret is optional (enables signature checks).
export function getWebhookConfig() {
  const s = getAiSettingsRaw();
  let token = s.webhook_verify_token;
  if (!token) {
    token = process.env.WEBHOOK_VERIFY_TOKEN || crypto.randomBytes(16).toString('hex');
    db.prepare(`UPDATE ai_settings SET webhook_verify_token = ? WHERE id = 1`).run(token);
  }
  return { verifyToken: token, appSecret: s.webhook_app_secret || '' };
}

export function getAiSettingsPublic() {
  const s = getAiSettingsRaw();
  return {
    enabled: !!s.enabled,
    provider: s.provider || 'gemini',
    has_gemini_key: !!s.gemini_api_key,
    gemini_key_hint: maskToken(s.gemini_api_key),
    gemini_model: s.gemini_model || 'gemini-4-hydrogen',
    has_openai_key: !!s.openai_api_key,
    openai_key_hint: maskToken(s.openai_api_key),
    openai_model: s.openai_model || 'gpt-4o-mini',
    system_prompt: s.system_prompt || '',
    handover_minutes: Number(s.handover_minutes ?? 15),
    debounce_seconds: Number(s.debounce_seconds ?? 4),
    reply_delay_new: Number(s.reply_delay_new ?? 12),
    reply_delay_low: Number(s.reply_delay_low ?? 240),
    referral_secret: s.referral_secret || '',
    webhook_verify_token: getWebhookConfig().verifyToken,
    has_webhook_secret: !!s.webhook_app_secret,
    webhook_secret_hint: maskToken(s.webhook_app_secret),
  };
}

export function saveAiSettings(fields = {}) {
  const cur = getAiSettingsRaw();
  const enabled = fields.enabled !== undefined ? (fields.enabled ? 1 : 0) : cur.enabled;
  const provider = fields.provider === 'openai' ? 'openai' : (fields.provider === 'gemini' ? 'gemini' : cur.provider);
  const geminiKey = fields.gemini_api_key && String(fields.gemini_api_key).trim()
    ? String(fields.gemini_api_key).trim()
    : (fields.clear_gemini_key ? '' : cur.gemini_api_key);
  const openaiKey = fields.openai_api_key && String(fields.openai_api_key).trim()
    ? String(fields.openai_api_key).trim()
    : (fields.clear_openai_key ? '' : cur.openai_api_key);
  const geminiModel = fields.gemini_model !== undefined ? String(fields.gemini_model).trim() || 'gemini-4-hydrogen' : cur.gemini_model;
  const openaiModel = fields.openai_model !== undefined ? String(fields.openai_model).trim() || 'gpt-4o-mini' : cur.openai_model;
  const systemPrompt = fields.system_prompt !== undefined ? String(fields.system_prompt) : cur.system_prompt;
  const handoverMinutes = fields.handover_minutes !== undefined ? Math.max(0, Math.min(1440, Number(fields.handover_minutes) || 0)) : cur.handover_minutes;
  const debounceSeconds = fields.debounce_seconds !== undefined ? Math.max(1, Math.min(30, Number(fields.debounce_seconds) || 4)) : cur.debounce_seconds;
  const replyDelayNew = fields.reply_delay_new !== undefined ? Math.max(1, Math.min(120, Number(fields.reply_delay_new) || 12)) : (cur.reply_delay_new ?? 12);
  const replyDelayLow = fields.reply_delay_low !== undefined ? Math.max(5, Math.min(600, Number(fields.reply_delay_low) || 75)) : (cur.reply_delay_low ?? 75);
  const webhookSecret = fields.webhook_app_secret && String(fields.webhook_app_secret).trim()
    ? String(fields.webhook_app_secret).trim()
    : (fields.clear_webhook_secret ? '' : (cur.webhook_app_secret || ''));
  const webhookToken = fields.regenerate_webhook_token
    ? crypto.randomBytes(16).toString('hex')
    : (cur.webhook_verify_token || '');

  db.prepare(`
    UPDATE ai_settings
    SET enabled = ?, provider = ?, gemini_api_key = ?, gemini_model = ?,
        openai_api_key = ?, openai_model = ?, system_prompt = ?,
        handover_minutes = ?, debounce_seconds = ?, reply_delay_new = ?, reply_delay_low = ?,
        webhook_app_secret = ?, webhook_verify_token = ?, updated_at = ?
    WHERE id = 1
  `).run(
    enabled, provider, geminiKey, geminiModel,
    openaiKey, openaiModel, systemPrompt,
    handoverMinutes, debounceSeconds, replyDelayNew, replyDelayLow,
    webhookSecret, webhookToken, new Date().toISOString()
  );
  return getAiSettingsPublic();
}

export function listChannelAiConfigs() {
  return db.prepare(`SELECT * FROM channel_ai_config`).all();
}

export function getChannelAiConfig(channelId) {
  return db.prepare(`SELECT * FROM channel_ai_config WHERE channel_id = ?`).get(String(channelId || ''));
}

export function saveChannelAiConfig({ channel_id, enabled, provider, model, system_prompt }) {
  const cid = String(channel_id || '').trim();
  if (!cid) throw new Error('channel_id দরকার');
  const cur = getChannelAiConfig(cid);
  const en = enabled !== undefined ? (enabled ? 1 : 0) : (cur ? cur.enabled : 0);
  const pr = provider !== undefined ? String(provider || '').trim() : (cur ? cur.provider : '');
  const md = model !== undefined ? String(model || '').trim() : (cur ? cur.model : '');
  const sp = system_prompt !== undefined ? String(system_prompt || '') : (cur ? cur.system_prompt : '');
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO channel_ai_config (channel_id, enabled, provider, model, system_prompt, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(channel_id) DO UPDATE SET
      enabled = excluded.enabled,
      provider = excluded.provider,
      model = excluded.model,
      system_prompt = excluded.system_prompt,
      updated_at = excluded.updated_at
  `).run(cid, en, pr, md, sp, now);
  return getChannelAiConfig(cid);
}

// ---- CRM settings (SafeCommerce order API) ----
function ensureCrmSettingsRow() {
  const row = db.prepare(`SELECT * FROM crm_settings WHERE id = 1`).get();
  if (!row) {
    const now = new Date().toISOString();
    const secret = crypto.randomBytes(16).toString('hex');
    db.prepare(`
      INSERT INTO crm_settings (id, enabled, auto_create, api_url, store_id, auth_header, api_key, product_code, product_name, unit_price, qty_prices, default_source, sc_webhook_secret, updated_at)
      VALUES (1, 0, 1, 'https://safecommerce.net/api/inbound/order', ?, 'Authorization', ?, 'beltv1', 'Slimming Belt', 350, '2=600', 'messenger', ?, ?)
    `).run(
      process.env.SAFECOMMERCE_STORE_ID || '',
      process.env.SAFECOMMERCE_API_KEY || '',
      secret,
      now
    );
  } else if (!row.sc_webhook_secret) {
    db.prepare(`UPDATE crm_settings SET sc_webhook_secret = ? WHERE id = 1`).run(crypto.randomBytes(16).toString('hex'));
  }
}
ensureCrmSettingsRow();

export function getCrmSettingsRaw() {
  ensureCrmSettingsRow();
  return db.prepare(`SELECT * FROM crm_settings WHERE id = 1`).get();
}

export function getCrmSettingsPublic() {
  const s = getCrmSettingsRaw();
  return {
    enabled: !!s.enabled,
    auto_create: !!s.auto_create,
    api_url: s.api_url || '',
    store_id: s.store_id || '',
    auth_header: s.auth_header || 'Authorization',
    has_api_key: !!s.api_key,
    api_key_hint: maskToken(s.api_key),
    product_code: s.product_code || 'beltv1',
    product_name: s.product_name || 'Slimming Belt',
    unit_price: Number(s.unit_price ?? 350),
    qty_prices: s.qty_prices || '',
    default_source: s.default_source || 'messenger',
    sc_webhook_secret: s.sc_webhook_secret || '',
    sc_last_event_at: s.sc_last_event_at || '',
    notify_customer: !!s.notify_customer,
  };
}

export function saveCrmSettings(fields = {}) {
  const cur = getCrmSettingsRaw();
  const enabled = fields.enabled !== undefined ? (fields.enabled ? 1 : 0) : cur.enabled;
  const autoCreate = fields.auto_create !== undefined ? (fields.auto_create ? 1 : 0) : cur.auto_create;
  const notify = fields.notify_customer !== undefined ? (fields.notify_customer ? 1 : 0) : cur.notify_customer;
  const apiUrl = fields.api_url !== undefined ? (String(fields.api_url).trim() || cur.api_url) : cur.api_url;
  const storeId = fields.store_id !== undefined ? String(fields.store_id).trim() : cur.store_id;
  const authHeader = fields.auth_header !== undefined ? (String(fields.auth_header).trim() || 'Authorization') : cur.auth_header;
  const apiKey = fields.api_key && String(fields.api_key).trim()
    ? String(fields.api_key).trim()
    : (fields.clear_api_key ? '' : cur.api_key);
  const productCode = fields.product_code !== undefined ? (String(fields.product_code).trim() || 'beltv1') : cur.product_code;
  const productName = fields.product_name !== undefined ? (String(fields.product_name).trim() || 'Slimming Belt') : cur.product_name;
  const unitPrice = fields.unit_price !== undefined ? Math.max(0, Number(fields.unit_price) || 0) : cur.unit_price;
  const qtyPrices = fields.qty_prices !== undefined ? String(fields.qty_prices).trim() : (cur.qty_prices || '');
  const defaultSource = fields.default_source !== undefined ? (String(fields.default_source).trim() || 'messenger') : cur.default_source;

  db.prepare(`
    UPDATE crm_settings
    SET enabled = ?, auto_create = ?, api_url = ?, store_id = ?, auth_header = ?, api_key = ?,
        product_code = ?, product_name = ?, unit_price = ?, qty_prices = ?, default_source = ?, notify_customer = ?, updated_at = ?
    WHERE id = 1
  `).run(
    enabled, autoCreate, apiUrl, storeId, authHeader, apiKey,
    productCode, productName, unitPrice, qtyPrices, defaultSource, notify, new Date().toISOString()
  );
  return getCrmSettingsPublic();
}

// ---- Re-engage nudge settings + candidate selection ----
const DEFAULT_NUDGE_TEMPLATES = [
  'হ্যালো {g} 🙂 আর কিছু জানার ছিল? নিশ্চিন্তে বলুন।',
  '{g}, একটু আগে কথা হচ্ছিল 🙂 কোনো প্রশ্ন থাকলে বলুন, বুঝিয়ে দিচ্ছি।',
  '{g}, সাইজ বা দাম নিয়ে কিছু জানার থাকলে বলতে পারেন।',
  'হ্যালো {g} 🙂 নিতে চাইলে শুধু বলুন, অর্ডারটা আমি গুছিয়ে দিচ্ছি।',
].join('\n');

function ensureNudgeSettingsRow() {
  const row = db.prepare(`SELECT * FROM nudge_settings WHERE id = 1`).get();
  if (!row) {
    db.prepare(`
      INSERT INTO nudge_settings (id, enabled, min_minutes, max_hours, interval_minutes, batch_limit, honorific, templates, updated_at)
      VALUES (1, 0, 12, 6, 5, 25, 'আপু', ?, ?)
    `).run(DEFAULT_NUDGE_TEMPLATES, new Date().toISOString());
  } else if (!row.templates) {
    db.prepare(`UPDATE nudge_settings SET templates = ? WHERE id = 1`).run(DEFAULT_NUDGE_TEMPLATES);
  }
}
ensureNudgeSettingsRow();

export function getNudgeSettingsRaw() {
  ensureNudgeSettingsRow();
  return db.prepare(`SELECT * FROM nudge_settings WHERE id = 1`).get();
}

export function getNudgeSettingsPublic() {
  const s = getNudgeSettingsRaw();
  return {
    enabled: !!s.enabled,
    min_minutes: Number(s.min_minutes ?? 12),
    max_hours: Number(s.max_hours ?? 6),
    interval_minutes: Number(s.interval_minutes ?? 5),
    batch_limit: Number(s.batch_limit ?? 25),
    templates: s.templates || '',
  };
}

export function saveNudgeSettings(fields = {}) {
  const cur = getNudgeSettingsRaw();
  const enabled = fields.enabled !== undefined ? (fields.enabled ? 1 : 0) : cur.enabled;
  const minMinutes = fields.min_minutes !== undefined ? Math.max(1, Math.min(1440, Number(fields.min_minutes) || 12)) : cur.min_minutes;
  const maxHours = fields.max_hours !== undefined ? Math.max(1, Math.min(168, Number(fields.max_hours) || 6)) : cur.max_hours;
  const intervalMinutes = fields.interval_minutes !== undefined ? Math.max(1, Math.min(120, Number(fields.interval_minutes) || 5)) : cur.interval_minutes;
  const batchLimit = fields.batch_limit !== undefined ? Math.max(1, Math.min(200, Number(fields.batch_limit) || 25)) : cur.batch_limit;
  const templates = fields.templates !== undefined ? String(fields.templates) : cur.templates;
  db.prepare(`
    UPDATE nudge_settings
    SET enabled = ?, min_minutes = ?, max_hours = ?, interval_minutes = ?, batch_limit = ?, templates = ?, updated_at = ?
    WHERE id = 1
  `).run(enabled, minMinutes, maxHours, intervalMinutes, batchLimit, templates, new Date().toISOString());
  return getNudgeSettingsPublic();
}

// Conversations eligible for a re-engage nudge: we replied last, the customer went
// quiet for between min and max, no order yet, not paused, never nudged before.
export function getNudgeCandidates({ minIso, maxIso, limit = 25 }) {
  return db.prepare(`
    SELECT c.id, c.page_id, c.customer_id, COALESCE(c.channel, 'messenger') AS channel,
           c.last_message_at, COALESCE(c.nudge_count, 0) AS nudge_count,
           l.customer_name, l.status, l.order_id
    FROM conversations c
    LEFT JOIN leads l ON l.conversation_id = c.id
    WHERE COALESCE(c.channel, 'messenger') = 'messenger'
      AND c.customer_id IS NOT NULL AND c.customer_id <> ''
      AND c.last_from_page = 1
      AND COALESCE(c.nudge_count, 0) = 0
      AND COALESCE(c.is_test, 0) = 0 AND COALESCE(c.folder, '') = ''
      AND COALESCE(c.ai_paused, 0) = 0
      AND (c.ai_paused_until IS NULL OR c.ai_paused_until < ?)
      AND c.last_message_at <= ?
      AND c.last_message_at >= ?
      AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.from_page = 0 AND m.created_time >= ?)
      AND (l.order_id IS NULL OR l.order_id = '')
      AND (l.status IS NULL OR l.status NOT IN ('confirmed','done','cancelled','contacted'))
      AND NOT EXISTS (SELECT 1 FROM chat_orders o WHERE o.conversation_id = c.id AND o.status = 'confirmed')
    ORDER BY c.last_message_at DESC
    LIMIT ?
  `).all(new Date().toISOString(), minIso, maxIso, new Date(Date.now() - 23.5 * 3600_000).toISOString(), Number(limit) || 25); // Facebook allows 24 hours
}

export function markNudged(convId) {
  db.prepare(`UPDATE conversations SET nudge_count = COALESCE(nudge_count, 0) + 1, last_nudge_at = ? WHERE id = ?`)
    .run(new Date().toISOString(), String(convId));
}

// ---- shop settings + product catalogue (smart agent) ----
export function getShopSettings() {
  return db.prepare(`SELECT * FROM shop_settings WHERE id = 1`).get();
}

// The same settings under the name of the page the customer is actually writing to.
export function shopForPage(pageId) {
  const shop = getShopSettings();
  const page = pageId ? getPageById(pageId) : null;
  return { ...shop, shop_name: spokenName(page && page.name) || shop.shop_name };
}

const text = (v, max = 200) => String(v ?? '').normalize('NFC').trim().slice(0, max);
const BN_NUM = '০১২৩৪৫৬৭৮৯';
const toNumber = (v) => {
  const t = text(v, 20).replace(/[০-৯]/g, (d) => String(BN_NUM.indexOf(d))).replace(/[,৳\s]/g, '');
  return t === '' ? null : Number(t);
};
function chargeOf(v) {
  const n = toNumber(v);
  if (n === null) return null;
  if (!Number.isInteger(n) || n < 0) throw new Error('ডেলিভারি চার্জ ঠিক সংখ্যায় দিন (ফ্রি হলে 0)');
  return n;
}

export function saveShopSettings(f = {}) {
  const cur = getShopSettings();
  const next = { ...cur };
  for (const k of ['shop_name', 'time_dhaka', 'time_outside', 'payment_text']) {
    if (k in f) next[k] = text(f[k], 80);
  }
  next.shop_name ||= 'Aroshi Shop';
  for (const k of ['delivery_dhaka', 'delivery_outside']) if (k in f) next[k] = chargeOf(f[k]);
  // Facebook downloads card images from here, so only a real https address is useful.
  if ('public_url' in f && /^https:\/\/[^/\s]+$/.test(text(f.public_url))) next.public_url = text(f.public_url);
  if (['off', 'practice', 'live'].includes(f.agent_mode)) next.agent_mode = f.agent_mode;
  if (['off', 'review', 'auto'].includes(f.comment_mode)) next.comment_mode = f.comment_mode;
  if (next.agent_mode !== 'off' || next.comment_mode !== 'off') {
    const missing = agentMissing(next);
    if (missing.length) throw new Error('আগে এগুলো ঠিক করুন: ' + missing.join(', '));
  }
  db.prepare(`
    UPDATE shop_settings SET agent_mode = @agent_mode, shop_name = @shop_name,
      delivery_dhaka = @delivery_dhaka, delivery_outside = @delivery_outside, time_dhaka = @time_dhaka,
      time_outside = @time_outside, payment_text = @payment_text, public_url = @public_url, comment_mode = @comment_mode, updated_at = @updated_at
    WHERE id = 1
  `).run({ ...next, updated_at: new Date().toISOString() });
  return getShopSettings();
}

export const getUsdRate = () => getShopSettings().usd_rate;
export function saveUsdRate(v) {
  const rate = toNumber(v);
  if (!(rate >= 1 && rate <= 1000)) throw new Error('এক ডলারে কত টাকা, সংখ্যায় লিখুন');
  db.prepare(`UPDATE shop_settings SET usd_rate = ? WHERE id = 1`).run(rate);
}

// What still blocks the smart agent from being switched on.
export function agentMissing(shop = getShopSettings()) {
  const out = [];
  if (!db.prepare(`SELECT 1 FROM products WHERE active = 1 LIMIT 1`).get()) out.push('অন্তত একটা প্রোডাক্ট');
  if (shop.delivery_dhaka == null || shop.delivery_outside == null) out.push('ডেলিভারি চার্জ');
  const ai = getAiSettingsRaw();
  if (!(ai.provider === 'openai' ? ai.openai_api_key : ai.gemini_api_key)) out.push('AI API Key');
  return out;
}

const LIST_COLUMNS = ['sizes', 'colors', 'files', 'page_ids', 'related'];
function productRow(r) {
  if (!r) return null;
  const p = { ...r, in_stock: !!r.in_stock, active: !!r.active };
  for (const k of LIST_COLUMNS) p[k] = safeParse(r[k] || '[]') || [];
  for (const k of ['photo_colors', 'stock']) p[k] = safeParse(r[k] || '{}') || {};
  return p;
}

export function listProducts() {
  return db.prepare(`SELECT * FROM products ORDER BY active DESC, id ASC`).all().map(productRow);
}

export function getProduct(id) {
  return productRow(db.prepare(`SELECT * FROM products WHERE id = ?`).get(Number(id)));
}

// Active products sold on one channel (a product with no channel chosen is sold on all).
export function productsForPage(pageId) {
  return listProducts().filter((p) => p.active
    && (pageId === 'practice' || !p.page_ids.length || p.page_ids.includes(String(pageId))));
}

export function saveProduct(f = {}) {
  const list = (v, max) => [...new Set((Array.isArray(v) ? v : String(v ?? '').split(/[,،\n]/)).map((x) => text(x, max)).filter(Boolean))];
  const row = {
    id: f.id ? Number(f.id) : null,
    name: text(f.name, 80),
    code: text(f.code, 60),
    price: toNumber(f.price),
    qty_prices: text(f.qty_prices),
    sizes: JSON.stringify(list(f.sizes, 20).slice(0, 12)),
    colors: JSON.stringify(list(f.colors, 20).slice(0, 12)),
    description: text(f.description, 1500),
    keywords: text(f.keywords, 400),
    guide: text(f.guide, 1500),
    video_url: text(f.video_url, 500),
    files: JSON.stringify(list(f.files, 100).filter((x) => /^[a-z0-9]+\.(jpg|png|webp|gif|mp4)$/.test(x)).slice(0, 10)),
    page_ids: JSON.stringify(list(f.page_ids, 60)),
    related: JSON.stringify(list(f.related, 12).map(Number).filter((n) => n > 0 && n !== Number(f.id)).slice(0, 5)),
    in_stock: f.in_stock === false ? 0 : 1,
    active: f.active === false ? 0 : 1,
    now: new Date().toISOString(),
  };
  const [sizes, colors, files] = [row.sizes, row.colors, row.files].map((x) => JSON.parse(x));
  const before = (row.id && getProduct(row.id)) || {}; // whoever does not mention these leaves them as they are
  row.photo_colors = JSON.stringify(Object.fromEntries(Object.entries(f.photo_colors || before.photo_colors || {}).filter(([file, c]) => files.includes(file) && colors.includes(c))));
  const pairs = new Set((sizes.length ? sizes : ['']).flatMap((s) => (colors.length ? colors : ['']).map((c) => stockKey(s, c))));
  // `stock_changes` holds only the counts someone typed: pieces sold meanwhile stay sold.
  row.stock = JSON.stringify(Object.fromEntries(Object.entries({ ...(f.stock || before.stock), ...f.stock_changes })
    .filter(([, v]) => String(v ?? '').trim() !== '').map(([k, v]) => [k.normalize('NFC'), toNumber(v)])
    .filter(([k, n]) => pairs.has(k) && Number.isInteger(n) && n >= 0)));
  for (const v of Object.values(f.stock_changes || {})) {
    if (String(v ?? '').trim() !== '' && !(Number.isInteger(toNumber(v)) && toNumber(v) >= 0)) throw new Error(`স্টকের ঘরে শুধু সংখ্যা লিখুন, "${text(v, 20)}" নয়`);
  }
  if (!row.name) throw new Error('প্রোডাক্টের নাম দিন');
  if (!Number.isInteger(row.price) || row.price <= 0) throw new Error('দাম ঠিক সংখ্যায় দিন');
  if (row.video_url && !/^https?:\/\//.test(row.video_url)) throw new Error('ভিডিও লিংক https:// দিয়ে শুরু হতে হবে');
  if (row.id) {
    const info = db.prepare(`
      UPDATE products SET name = @name, code = @code, price = @price, qty_prices = @qty_prices, sizes = @sizes,
        colors = @colors, description = @description, keywords = @keywords, guide = @guide, video_url = @video_url,
        files = @files, page_ids = @page_ids, related = @related, photo_colors = @photo_colors, stock = @stock, in_stock = @in_stock, active = @active, updated_at = @now
      WHERE id = @id
    `).run(row);
    if (!info.changes) throw new Error('প্রোডাক্টটা পাওয়া যায়নি');
    return getProduct(row.id);
  }
  const { lastInsertRowid } = db.prepare(`
    INSERT INTO products (id, name, code, price, qty_prices, sizes, colors, description, keywords, guide, video_url,
      files, page_ids, related, photo_colors, stock, in_stock, active, created_at, updated_at)
    VALUES (@id, @name, @code, @price, @qty_prices, @sizes, @colors, @description, @keywords, @guide, @video_url,
      @files, @page_ids, @related, @photo_colors, @stock, @in_stock, @active, @now, @now)
  `).run(row);
  return getProduct(lastInsertRowid);
}

export function deleteProduct(id) {
  db.prepare(`DELETE FROM products WHERE id = ?`).run(Number(id));
}

// ---- Facebook posts and their comments ----
const withProducts = (r) => (r ? { ...r, product_ids: safeParse(r.product_ids || '[]') || [] } : null);

export const getAd = (id) => withProducts(db.prepare(`SELECT * FROM ads WHERE id = ?`).get(String(id)));
export function saveAd(ad) {
  db.prepare(`INSERT OR REPLACE INTO ads (id, page_id, seen, written, product_ids, updated_at) VALUES (@id, @page_id, @seen, @written, @product_ids, @now)`)
    .run({ ...ad, product_ids: JSON.stringify(ad.product_ids), now: new Date().toISOString() });
}

export function getPost(id) {
  return withProducts(db.prepare(`SELECT * FROM fb_posts WHERE id = ?`).get(String(id)));
}
export function savePost(p) {
  db.prepare(`
    INSERT INTO fb_posts (id, page_id, message, permalink, picture, product_ids, picked_by, updated_at)
    VALUES (@id, @page_id, @message, @permalink, @picture, @product_ids, @picked_by, @now)
    ON CONFLICT(id) DO UPDATE SET message = @message, permalink = @permalink, picture = @picture,
      product_ids = @product_ids, picked_by = @picked_by, updated_at = @now
  `).run({ ...p, product_ids: JSON.stringify(p.product_ids), now: new Date().toISOString() });
  return getPost(p.id);
}

export function getComment(id) {
  return withProducts(db.prepare(`SELECT * FROM fb_comments WHERE id = ?`).get(String(id)));
}
// Returns false when the comment is already known (Facebook repeats deliveries).
export function addComment(c) {
  return db.prepare(`
    INSERT OR IGNORE INTO fb_comments (id, page_id, post_id, user_id, user_name, text, created_time, updated_at)
    VALUES (@id, @page_id, @post_id, @user_id, @user_name, @text, @created_time, @now)
  `).run({ ...c, now: new Date().toISOString() }).changes > 0;
}
const COMMENT_FIELDS = ['status', 'needs_team', 'public_text', 'dm_text', 'product_ids', 'dm_sent', 'error'];
export function updateComment(id, fields) {
  const keys = COMMENT_FIELDS.filter((k) => k in fields);
  const values = keys.map((k) => (k === 'product_ids' ? JSON.stringify(fields[k]) : typeof fields[k] === 'boolean' ? Number(fields[k]) : fields[k]));
  db.prepare(`UPDATE fb_comments SET ${keys.map((k) => k + ' = ?').join(', ')}, updated_at = ? WHERE id = ?`)
    .run(...values, new Date().toISOString(), String(id));
  return getComment(id);
}
// Takes a comment for sending. Only one caller can win, so nothing is ever posted twice.
export function claimComment(id) {
  return db.prepare(`UPDATE fb_comments SET status = 'sending', updated_at = ? WHERE id = ? AND status NOT IN ('sending', 'replied', 'removed')`)
    .run(new Date().toISOString(), String(id)).changes > 0;
}
export function commentsOnPost(postId) {
  return db.prepare(`SELECT * FROM fb_comments WHERE post_id = ? ORDER BY created_time DESC LIMIT 200`).all(String(postId)).map(withProducts);
}
export function listComments(limit = 200) {
  return db.prepare(`
    SELECT c.*, p.message AS post_message, p.permalink AS post_permalink, p.product_ids AS post_product_ids, p.picked_by AS post_picked_by
    FROM fb_comments c LEFT JOIN fb_posts p ON p.id = c.post_id
    WHERE c.status <> 'removed'
    ORDER BY (c.status = 'waiting' OR c.status = 'error' OR c.needs_team = 1) DESC, c.created_time DESC LIMIT ?
  `).all(limit).map((r) => ({ ...withProducts(r), post_product_ids: safeParse(r.post_product_ids || '[]') || [] }));
}
export function getUnfinishedComments(sinceIso) {
  return db.prepare(`SELECT * FROM fb_comments WHERE status IN ('new', 'sending') AND created_time >= ?`).all(sinceIso).map(withProducts);
}

// ---- orders taken in the chat ----
const DRAFT_DAYS = 7; // an unfinished order older than this is forgotten
const PLACED_DAYS = 60; // how long its page still tells the customer where the order is
const orderRow = (r) => (r ? { ...r, items: safeParse(r.items) || [] } : null);

export function getOpenOrder(convId) {
  const since = new Date(Date.now() - DRAFT_DAYS * 24 * 3600_000).toISOString();
  return orderRow(db.prepare(`SELECT * FROM chat_orders WHERE conversation_id = ? AND status = 'draft' AND updated_at >= ?`)
    .get(String(convId), since));
}

// The order a form link leads to: still open and recent, or already placed.
export function getOrderByFormCode(code) {
  const since = (days) => new Date(Date.now() - days * 24 * 3600_000).toISOString();
  return orderRow(db.prepare(`SELECT * FROM chat_orders WHERE form_code = ?
    AND ((status = 'draft' AND updated_at >= ?) OR (status = 'confirmed' AND updated_at >= ?))`)
    .get(String(code || '-'), since(DRAFT_DAYS), since(PLACED_DAYS)));
}

export function getLastConfirmedOrder(convId) {
  return orderRow(db.prepare(`SELECT * FROM chat_orders WHERE conversation_id = ? AND status = 'confirmed' ORDER BY id DESC LIMIT 1`)
    .get(String(convId)));
}

export function saveOpenOrder(convId, order, { summary_hash } = {}) {
  const now = new Date().toISOString();
  const cur = getOpenOrder(convId);
  const row = {
    conversation_id: String(convId), items: JSON.stringify(order.items), name: order.name, phone: order.phone,
    address: order.address, zone: order.zone, note: order.note,
    summary_hash: summary_hash ?? (cur ? cur.summary_hash : ''), now,
  };
  if (cur) {
    if (!cur.form_code) db.prepare(`UPDATE chat_orders SET form_code = ? WHERE id = ?`).run(crypto.randomBytes(15).toString('base64url'), cur.id);
    db.prepare(`UPDATE chat_orders SET items = @items, name = @name, phone = @phone, address = @address, zone = @zone,
      note = @note, summary_hash = @summary_hash, updated_at = @now WHERE conversation_id = @conversation_id AND status = 'draft'`).run(row);
  } else {
    closeOpenOrder(convId); // an expired draft may still hold the slot
    db.prepare(`INSERT INTO chat_orders (conversation_id, items, name, phone, address, zone, note, summary_hash, form_code, created_at, updated_at)
      VALUES (@conversation_id, @items, @name, @phone, @address, @zone, @note, @summary_hash, @form_code, @now, @now)`)
      .run({ ...row, form_code: crypto.randomBytes(15).toString('base64url') });
  }
  return getOpenOrder(convId);
}

export function closeOpenOrder(convId) {
  return db.prepare(`UPDATE chat_orders SET status = 'cancelled', updated_at = ? WHERE conversation_id = ? AND status = 'draft'`)
    .run(new Date().toISOString(), String(convId)).changes > 0;
}

// Sizes and colours that are not counted stay that way.
function takeStock(item) {
  const p = getProduct(item.product_id);
  const k = stockKey(item.size, item.color);
  if (!p || p.stock[k] == null) return;
  db.prepare(`UPDATE products SET stock = ? WHERE id = ?`).run(JSON.stringify({ ...p.stock, [k]: Math.max(0, p.stock[k] - item.qty) }), p.id);
}

// Confirms the draft and copies it onto the lead, where staff and the CRM sync read it.
// Returns the confirmed order, or null if there was nothing left to confirm.
export const confirmOpenOrder = db.transaction((convId, { delivery, total, lead_note }) => {
  const cur = getOpenOrder(convId);
  if (!cur) return null;
  const now = new Date().toISOString();
  db.prepare(`UPDATE chat_orders SET status = 'confirmed', delivery = ?, total = ?, confirmed_at = ?, updated_at = ? WHERE id = ?`)
    .run(delivery, total, now, now, cur.id);
  const conv = getConversation(convId) || {};
  if (conv.channel !== 'practice' && !conv.is_test) for (const i of cur.items) takeStock(i);
  const one = cur.items.length === 1 ? cur.items[0] : { size: '', color: '' };
  // The entry this customer's number started is completed by this order; an older one is another order.
  const lead = getLeadByConversation(convId) || {};
  const recent = new Date(Date.now() - DRAFT_DAYS * 24 * 3600_000).toISOString();
  const keep = lead.crm_early && lead.crm_synced_at >= recent ? 1 : 0;
  db.prepare(`
    UPDATE leads SET customer_name = ?, phone = ?, address = ?, note = ?, status = 'new', qty = ?, size = ?, color = ?,
      unit_price = NULL, crm_status = NULL, crm_amount = NULL,
      crm_early = 0, crm_due = NULL, crm_tries = 0, crm_error = NULL, crm_event_at = NULL,
      prev_order_ids = CASE WHEN COALESCE(order_id, '') <> '' AND NOT ? THEN COALESCE(prev_order_ids, ',') || order_id || ',' ELSE prev_order_ids END,
      order_id = CASE WHEN ? THEN order_id END, updated_at = ?
    WHERE conversation_id = ?
  `).run(cur.name, cur.phone, cur.address, lead_note, cur.items.reduce((n, i) => n + i.qty, 0), one.size, one.color, keep, keep, now, String(convId));
  return getLastConfirmedOrder(convId);
});

export function setConversationCallAs(convId, callAs) {
  db.prepare(`UPDATE conversations SET call_as = ? WHERE id = ?`).run(callAs, String(convId));
}

export function setConversationTest(convId, on) {
  db.prepare(`UPDATE conversations SET is_test = ? WHERE id = ?`).run(on ? 1 : 0, String(convId));
}

// ---- answers staff taught the bot ----
export const listAnswers = () => db.prepare(`SELECT id, question, answer, page_id FROM answers ORDER BY id DESC`).all();
const MAX_TAUGHT = 10_000; // letters in all: they go along with every reply
// Only what staff typed or read before saving. With an `id` that answer is changed.
export function saveAnswer({ id, question, answer, mid }) {
  const cur = id ? db.prepare(`SELECT * FROM answers WHERE id = ?`).get(Number(id)) : null;
  if (id && !cur) throw new Error('এই উত্তরটা আর নেই');
  const line = (v, max) => text(String(v ?? '').replace(/\s+/g, ' '), max);
  const row = { question: cur ? cur.question : line(question, 300), answer: line(answer, 600) };
  if (!row.question || !row.answer) throw new Error('প্রশ্ন আর উত্তর দুটোই লিখুন');
  if (quotedPrices(row.answer).length) throw new Error('টাকার অঙ্ক এখানে নয়। দাম প্রোডাক্টে আর ডেলিভারি চার্জ দোকানের সেটিংসে দিন, তাহলে সব জায়গায় একই থাকবে।');
  const rest = listAnswers().filter((a) => !cur || a.id !== cur.id).reduce((n, a) => n + a.question.length + a.answer.length, 0);
  if (rest + row.question.length + row.answer.length > MAX_TAUGHT) throw new Error('শেখানো উত্তর অনেক হয়ে গেছে। পুরোনো কিছু মুছে আবার দিন।');
  if (cur) { db.prepare(`UPDATE answers SET answer = ? WHERE id = ?`).run(row.answer, cur.id); return cur.id; }
  const note = getMessage(String(mid || ''));
  return db.prepare(`INSERT INTO answers (question, answer, mid, page_id, created_at) VALUES (@question, @answer, @mid, @page_id, @now)`)
    .run({ ...row, mid: text(mid, 200), page_id: (note && note.page_id) || '', now: new Date().toISOString() }).lastInsertRowid;
}
export const deleteAnswer = (id) => db.prepare(`DELETE FROM answers WHERE id = ?`).run(Number(id));

// ---- report, backup, shutdown ----
const REAL_CHAT = `COALESCE(c.channel, 'messenger') <> 'practice' AND COALESCE(c.is_test, 0) = 0`;
export function getReportRows(since) {
  const inChats = `FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.created_time >= ? AND ${REAL_CHAT}`;
  const replies = { bot: 0, admin: 0, nudge: 0 };
  for (const r of db.prepare(`SELECT m.sender_type AS who, COUNT(*) AS n ${inChats} AND m.from_page = 1 GROUP BY m.sender_type`).all(since)) {
    if (r.who in replies) replies[r.who] = r.n;
  }
  const orders = (status, col) => db.prepare(`SELECT o.*, c.page_id, l.status AS lead_status, l.crm_status,
      NOT EXISTS (SELECT 1 FROM chat_orders later WHERE later.conversation_id = o.conversation_id AND later.status = 'confirmed' AND later.id > o.id) AS newest
    FROM chat_orders o JOIN conversations c ON c.id = o.conversation_id LEFT JOIN leads l ON l.conversation_id = o.conversation_id
    WHERE o.status = ? AND o.${col} >= ? AND ${REAL_CHAT}`).all(status, since).map((o) => ({ ...orderRow(o), page_id: o.page_id, lead_status: o.lead_status, crm_status: o.crm_status, newest: !!o.newest }));
  return {
    customers: db.prepare(`SELECT COUNT(DISTINCT m.conversation_id) AS n ${inChats} AND m.from_page = 0`).get(since).n,
    replies,
    confirmed: orders('confirmed', 'confirmed_at'),
    drafts: orders('draft', 'updated_at'),
    questions: db.prepare(`SELECT m.mid, m.conversation_id, c.customer_name, m.created_time, m.text ${inChats}
      AND m.sender_type = 'system' AND m.text LIKE '❓%' AND m.mid NOT IN (SELECT mid FROM answers) ORDER BY m.created_time DESC LIMIT 30`).all(since),
  };
}

// ---- what the AI costs (counted in usage.js) ----
export function addUsage(u) {
  db.prepare(`INSERT INTO ai_usage (at, turn, conversation_id, kind, model, input, cached, written, output, thinking, seconds, usd)
    VALUES (@at, @turn, @conversation_id, @kind, @model, @input, @cached, @written, @output, @thinking, @seconds, @usd)`).run({ ...u, at: new Date().toISOString() });
}
export const claimUsage = (turn, mid) => db.prepare(`UPDATE ai_usage SET mid = ? WHERE turn = ? AND mid IS NULL`).run(mid, turn);
export const getUsage = (since) => ({
  rows: db.prepare(`SELECT at, conversation_id, mid, kind, model, usd FROM ai_usage WHERE at >= ?`).all(since),
  first: db.prepare(`SELECT MIN(at) AS at FROM ai_usage`).get().at,
});
// Newest first, one row for each message. `before` is the last one already shown.
export const getUsageMessages = (since, before, limit) => db.prepare(`
  SELECT u.*, m.text, m.created_time, c.customer_name AS name FROM (
    SELECT MIN(id) AS id, mid, conversation_id, MAX(at) AS at, COUNT(*) AS calls, GROUP_CONCAT(DISTINCT kind) AS kinds, GROUP_CONCAT(DISTINCT model) AS models,
      SUM(kind = 'reply') AS drafts, SUM(input) AS input, SUM(cached) AS cached, SUM(output) AS output, SUM(thinking) AS thinking, SUM(seconds) AS seconds,
      CASE WHEN COUNT(usd) = COUNT(*) THEN SUM(usd) END AS usd
    FROM ai_usage WHERE at >= @since AND mid IS NOT NULL AND kind <> 'test'
    GROUP BY mid HAVING @before IS NULL OR MIN(id) < @before ORDER BY MIN(id) DESC LIMIT @limit
  ) u LEFT JOIN messages m ON m.mid = u.mid LEFT JOIN conversations c ON c.id = u.conversation_id ORDER BY u.id DESC`).all({ since, before, limit });
export const copyDatabase = (file) => db.backup(file);
export const closeDatabase = () => db.close();

// ---- practice chat (inside the inbox, no Facebook involved) ----
export const PRACTICE_ID = 'practice_chat';
export const resetPracticeChat = db.transaction(() => {
  for (const [table, col] of [['messages', 'conversation_id'], ['chat_orders', 'conversation_id'], ['leads', 'conversation_id'], ['conversations', 'id']]) {
    db.prepare(`DELETE FROM ${table} WHERE ${col} = ?`).run(PRACTICE_ID);
  }
  const who = { page_id: 'practice', channel: 'practice', customer_id: 'practice_customer', customer_name: 'টেস্ট কাস্টমার' };
  upsertConversation({ id: PRACTICE_ID, ...who, last_message_text: 'এখানে কাস্টমার সেজে লিখুন' });
  upsertLead({ conversation_id: PRACTICE_ID, ...who });
  setConversationTest(PRACTICE_ID, true);
  return PRACTICE_ID;
});

export default db;

// ---- accounts (rules and hashing are in accounts.js) ----
export const listUsers = () => db.prepare(`SELECT * FROM users ORDER BY owner DESC, active DESC, name`).all();
export const getUser = (id) => db.prepare(`SELECT * FROM users WHERE id = ?`).get(Number(id) || 0);
export const getUserByName = (username) => db.prepare(`SELECT * FROM users WHERE username = ?`).get(username);
export const getOwner = () => db.prepare(`SELECT * FROM users WHERE owner = 1`).get();
export const getSuper = () => db.prepare(`SELECT * FROM users WHERE role = 'super'`).get();
export const touchLogin = (id) => db.prepare(`UPDATE users SET last_login_at = ? WHERE id = ?`).run(new Date().toISOString(), id);

export function addUser({ username, name, role, pass_hash, session_key, owner = 0, env_hash = '' }) {
  return Number(db.prepare(`INSERT INTO users (username, name, role, pass_hash, session_key, owner, env_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(username, name, role, pass_hash, session_key, owner, env_hash, new Date().toISOString()).lastInsertRowid);
}

const USER_FIELDS = ['username', 'name', 'role', 'pass_hash', 'session_key', 'active', 'env_hash'];
export function updateUser(id, fields) {
  const keys = Object.keys(fields).filter((k) => USER_FIELDS.includes(k));
  db.prepare(`UPDATE users SET ${keys.map((k) => k + ' = ?').join(', ')} WHERE id = ?`).run(...keys.map((k) => fields[k]), id);
}
