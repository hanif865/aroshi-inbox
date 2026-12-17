import 'dotenv/config';
import express from 'express';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  getConversationsList,
  getConversation,
  getMessages,
  getLeads,
  updateLead,
  insertMessageIfNew,
  markConversationRead,
  touchConversationOnSend,
  listPagesPublic,
  getPageById,
  savePage,
  deletePage,
  countPages,
} from './db.js';
import { sendTextMessage, fetchConversationMessages, fetchMedia } from './graph.js';
import { storeMessages, startPoller } from './poller.js';
import { getPages as bootstrapPages } from './config.js';
import { makeToken, validToken, checkPassword, COOKIE_MAX_AGE } from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

const authed = (req) => validToken(req.cookies && req.cookies.sess);
const needAuth = (req, res, next) =>
  authed(req) ? next() : res.status(401).json({ error: 'unauthorized' });

// ---- auth ----
app.post('/api/login', (req, res) => {
  if (checkPassword((req.body && req.body.password) || '')) {
    res.cookie('sess', makeToken(), { httpOnly: true, sameSite: 'lax', maxAge: COOKIE_MAX_AGE });
    return res.json({ ok: true });
  }
  return res.status(401).json({ error: 'ভুল পাসওয়ার্ড' });
});
app.post('/api/logout', (req, res) => { res.clearCookie('sess'); res.json({ ok: true }); });
app.get('/api/me', (req, res) => res.json({ authed: authed(req) }));

// ---- pages (managed from the UI) ----
// dropdown filter — active pages only, safe fields
app.get('/api/pages', needAuth, (req, res) => res.json(listPagesPublic(true).map((p) => ({ id: p.id, name: p.name }))));
// management list — all pages, token masked
app.get('/api/pages/all', needAuth, (req, res) => res.json(listPagesPublic(false)));
// add or update a page (token optional on update — leave blank to keep the existing one)
app.post('/api/pages', needAuth, (req, res) => {
  try {
    const { id, name, token, active } = req.body || {};
    if (!id || !String(id).trim()) return res.status(400).json({ error: 'পেজ আইডি দরকার' });
    const idStr = String(id).trim();
    if (!getPageById(idStr) && !(token && String(token).trim())) {
      return res.status(400).json({ error: 'নতুন পেজে টোকেন দরকার' });
    }
    savePage({ id: idStr, name, token, active });
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
app.delete('/api/pages/:id', needAuth, (req, res) => {
  deletePage(req.params.id);
  res.json({ ok: true });
});

// ---- inbox ----
app.get('/api/conversations', needAuth, (req, res) => {
  res.json(getConversationsList(req.query.page));
});

app.get('/api/conversations/:id/messages', needAuth, (req, res) => {
  res.json(getMessages(req.params.id, 300));
});

app.post('/api/conversations/:id/read', needAuth, (req, res) => {
  markConversationRead(req.params.id);
  res.json({ ok: true });
});

app.post('/api/conversations/:id/send', needAuth, async (req, res) => {
  try {
    const text = ((req.body && req.body.text) || '').trim();
    if (!text) return res.status(400).json({ error: 'খালি মেসেজ' });
    const conv = getConversation(req.params.id);
    if (!conv || !conv.customer_id) return res.status(404).json({ error: 'কথোপকথন পাওয়া যায়নি' });
    const page = getPageById(conv.page_id);
    if (!page) return res.status(400).json({ error: 'এই পেজের টোকেন কনফিগার করা নেই' });
    const result = await sendTextMessage(page, conv.customer_id, text);
    const mid = result.message_id || 'local_' + Date.now();
    const created_time = new Date().toISOString();
    const msg = {
      mid,
      conversation_id: req.params.id,
      page_id: conv.page_id,
      from_page: 1,
      text,
      attachments: null,
      created_time,
    };
    insertMessageIfNew(msg);
    touchConversationOnSend(req.params.id, text, created_time);
    res.json({ ok: true, result, message: msg });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/conversations/:id/backfill', needAuth, async (req, res) => {
  try {
    const conv = getConversation(req.params.id);
    if (!conv) return res.status(404).json({ error: 'কথোপকথন পাওয়া যায়নি' });
    const page = getPageById(conv.page_id);
    if (!page) return res.status(400).json({ error: 'এই পেজের টোকেন কনফিগার করা নেই' });
    const msgs = await fetchConversationMessages(page, req.params.id, 150);
    storeMessages(conv.page_id, req.params.id, msgs, { trackUnread: false });
    res.json({ ok: true, count: msgs.length });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ---- orders / leads ----
app.get('/api/leads', needAuth, (req, res) => {
  res.json(getLeads(req.query.status, req.query.page));
});

app.patch('/api/leads/:id', needAuth, (req, res) => {
  updateLead(Number(req.params.id), req.body || {});
  res.json({ ok: true });
});

app.get('/api/leads.csv', needAuth, (req, res) => {
  const rows = getLeads(req.query.status, req.query.page);
  const nameOf = (id) => { const p = getPageById(id); return p ? p.name : (id || ''); };
  const cols = ['id', 'page', 'customer_name', 'phone', 'address', 'status', 'note', 'last_message_at'];
  const esc = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const lines = [cols.join(',')];
  for (const r of rows) {
    const row = { ...r, page: nameOf(r.page_id) };
    lines.push(cols.map((c) => esc(row[c])).join(','));
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="orders.csv"');
  res.send('﻿' + lines.join('\r\n'));
});

// ---- media proxy (images / voice) ----
app.get('/api/media', needAuth, async (req, res) => {
  try {
    const u = req.query.u;
    if (!u) return res.status(400).end();
    const { buffer, contentType } = await fetchMedia(u);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.send(buffer);
  } catch (e) {
    res.status(502).end();
  }
});

// ---- static frontend ----
app.use(express.static(path.join(__dirname, '..', 'public')));

// One-time bootstrap: if no pages exist yet, seed from pages.json / env (if any).
function seedPages() {
  try {
    if (countPages() > 0) return;
    const seed = bootstrapPages();
    for (const p of seed) savePage({ id: p.id, name: p.name, token: p.token, active: true });
    if (seed.length) console.log(`[seed] ${seed.length} page(s) pages.json/env থেকে যোগ হলো`);
  } catch (e) {
    console.error('[seed] error:', e.message);
  }
}

const PORT = Number(process.env.PORT) || 8080;
app.listen(PORT, () => {
  console.log(`Aroshi Inbox চলছে: http://localhost:${PORT}`);
  if (!process.env.ADMIN_PASSWORD) {
    console.warn('⚠️  ADMIN_PASSWORD সেট করা নেই — কেউ লগইন করতে পারবে না।');
  }
  seedPages();
  startPoller();
});
