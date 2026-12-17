// SQLite storage + helpers for the Aroshi inbox (multi-page).
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

const DB_PATH = process.env.DB_PATH || './data/inbox.db';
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
`);

// ---- migrate older (single-page) databases ----
function ensureColumn(table, col, type) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
  }
}
ensureColumn('conversations', 'page_id', 'TEXT');
ensureColumn('messages', 'page_id', 'TEXT');
ensureColumn('leads', 'page_id', 'TEXT');
db.exec(`CREATE INDEX IF NOT EXISTS idx_conv_page ON conversations(page_id, last_message_at)`);

// ---- conversations ----
const _upConv = db.prepare(`
INSERT INTO conversations (id, page_id, customer_id, customer_name, last_message_at, last_message_text, last_from_page, unread, updated_at)
VALUES (@id, @page_id, @customer_id, @customer_name, @last_message_at, @last_message_text, @last_from_page, @unread, @updated_at)
ON CONFLICT(id) DO UPDATE SET
  page_id           = excluded.page_id,
  customer_id       = excluded.customer_id,
  customer_name     = excluded.customer_name,
  last_message_at   = excluded.last_message_at,
  last_message_text = excluded.last_message_text,
  last_from_page    = excluded.last_from_page,
  unread            = excluded.unread,
  updated_at        = excluded.updated_at
`);
export function upsertConversation(c) {
  _upConv.run({
    id: c.id,
    page_id: c.page_id || '',
    customer_id: c.customer_id || '',
    customer_name: c.customer_name || '',
    last_message_at: c.last_message_at || new Date().toISOString(),
    last_message_text: c.last_message_text || '',
    last_from_page: c.last_from_page ? 1 : 0,
    unread: Number(c.unread || 0),
    updated_at: new Date().toISOString(),
  });
}

export function getConversationsList(pageId) {
  let q = `
    SELECT c.*,
           (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS msg_count,
           l.phone  AS lead_phone,
           l.status AS lead_status
    FROM conversations c
    LEFT JOIN leads l ON l.conversation_id = c.id`;
  const args = [];
  if (pageId && pageId !== 'all') { q += ` WHERE c.page_id = ?`; args.push(pageId); }
  q += ` ORDER BY c.last_message_at DESC`;
  return db.prepare(q).all(...args);
}

const _getConv = db.prepare(`SELECT * FROM conversations WHERE id = ?`);
export function getConversation(id) {
  return _getConv.get(id);
}

// ---- messages ----
const _insMsg = db.prepare(`
INSERT OR IGNORE INTO messages (mid, conversation_id, page_id, from_page, text, attachments, created_time)
VALUES (@mid, @conversation_id, @page_id, @from_page, @text, @attachments, @created_time)
`);
export function insertMessageIfNew(m) {
  const info = _insMsg.run({
    mid: m.mid,
    conversation_id: m.conversation_id,
    page_id: m.page_id || '',
    from_page: m.from_page ? 1 : 0,
    text: m.text || '',
    attachments: m.attachments || null,
    created_time: m.created_time || new Date().toISOString(),
  });
  return info.changes > 0;
}

const _getMsgs = db.prepare(`SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_time ASC LIMIT ?`);
export function getMessages(id, limit) {
  return _getMsgs.all(id, limit || 300).map((m) => ({
    ...m,
    attachments: m.attachments ? safeParse(m.attachments) : null,
  }));
}

function safeParse(s) {
  try { return JSON.parse(s); } catch { return null; }
}

// ---- leads ----
const _insLead = db.prepare(`
INSERT OR IGNORE INTO leads (conversation_id, page_id, customer_id, customer_name, status, created_at, updated_at)
VALUES (?, ?, ?, ?, 'new', ?, ?)
`);
const _fillLeadName = db.prepare(`UPDATE leads SET customer_name = ? WHERE conversation_id = ? AND (customer_name IS NULL OR customer_name = '')`);
const _fillLeadPsid = db.prepare(`UPDATE leads SET customer_id = ? WHERE conversation_id = ? AND (customer_id IS NULL OR customer_id = '')`);
const _fillLeadPage = db.prepare(`UPDATE leads SET page_id = ? WHERE conversation_id = ? AND (page_id IS NULL OR page_id = '')`);
export function upsertLead({ conversation_id, page_id, customer_id, customer_name }) {
  const now = new Date().toISOString();
  _insLead.run(conversation_id, page_id || '', customer_id || '', customer_name || '', now, now);
  if (customer_name) _fillLeadName.run(customer_name, conversation_id);
  if (customer_id) _fillLeadPsid.run(customer_id, conversation_id);
  if (page_id) _fillLeadPage.run(page_id, conversation_id);
}

const _setPhone = db.prepare(`UPDATE leads SET phone = ?, updated_at = ? WHERE conversation_id = ? AND (phone IS NULL OR phone = '')`);
export function setLeadPhoneIfEmpty(conversation_id, phone) {
  _setPhone.run(phone, new Date().toISOString(), conversation_id);
}

export function getLeads(status, pageId) {
  const where = [];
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

export function updateLead(id, fields) {
  const allowed = ['customer_name', 'phone', 'address', 'note', 'status'];
  const sets = [];
  const args = [];
  for (const k of allowed) {
    if (k in fields) { sets.push(`${k} = ?`); args.push(fields[k]); }
  }
  if (!sets.length) return;
  sets.push('updated_at = ?');
  args.push(new Date().toISOString());
  args.push(id);
  db.prepare(`UPDATE leads SET ${sets.join(', ')} WHERE id = ?`).run(...args);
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

export default db;
