import 'dotenv/config';
import express from 'express';
import cookieParser from 'cookie-parser';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  getConversationsList,
  getConversation,
  findConversationByCustomer,
  getMessages,
  getLeads,
  updateLead,
  getLeadById,
  getCrmSettingsRaw,
  getCrmSettingsPublic,
  saveCrmSettings,
  getNudgeSettingsPublic,
  saveNudgeSettings,
  insertMessageIfNew,
  markConversationRead,
  touchConversationOnSend,
  setConversationAdInfo,
  setConversationAiPaused,
  setAiStatus,
  listPagesPublic,
  getPageById,
  savePage,
  deletePage,
  countPages,
  listActiveWaAccounts,
  getWaAccount,
  saveWaAccount,
  deleteWaAccount,
  listQuickReplies,
  saveQuickReply,
  deleteQuickReply,
  getAiSettingsRaw,
  getAiSettingsPublic,
  saveAiSettings,
  getWebhookConfig,
  listChannelAiConfigs,
  saveChannelAiConfig,
  PRACTICE_ID,
  agentMissing,
  deleteProduct,
  getLastConfirmedOrder,
  getOpenOrder,
  getProduct,
  getShopSettings,
  listProducts,
  resetPracticeChat,
  saveProduct,
  saveShopSettings, saveUsdRate,
  setConversationTest,
  listComments,
  quotePreview,
  setMessageReplyTo,
  searchConversations,
  setConversationFolder,
  setTapsUntil,
  closeDatabase,
  deleteAnswer,
  saveAnswer,
  productsForPage,
  deleteTiktokAccount,
  getTiktokApp,
  listTiktokAccounts,
  saveTiktokApp,
  upsertConversation,
} from './db.js';
import { orderNumber, orderStage, orderTotals } from './catalog.js';
import { isTap } from './flow.js';
import { authorizeUrl, connectAccount, handleTiktokEvent, sendTiktokMedia, sendTiktokText, validTiktokSignature } from './tiktok.js';
import { startBackups } from './backup.js';
import { buildReport } from './reports.js';
import { buildCost, payFor } from './usage.js';
import { assist, ASSIST_KINDS } from './assistant.js';
import { orderFormView, submitOrderForm } from './orderForm.js';
import { PRODUCT_DIR, mimeOfFile, sendProductCards } from './outbound.js';
import { sendTextMessage, sendMediaMessage, fetchConversationMessages, fetchMedia, fetchSubscribedApps, fetchAllConversations, fetchAllConversationMessages } from './graph.js';
import { syncLeadToCrm, maybeAutoSyncLead, handleSafeCommerceEvent, startCrmRetries } from './crm.js';
import { startDetails } from './details.js';
import { startNudger } from './nudger.js';
import { handleFeedChange, ignoreComment, planComment, resumeComments, sendComment, setPostProducts } from './comments.js';
import { countRequests, startStopping } from './busy.js';
import { OWN_TAG, registerOwnMid } from './ownSends.js';
import { getPollStatus, storeMessages, startPoller, syncOneConversation } from './poller.js';
import {
  cancelAllPendingAi,
  cancelPendingAi,
  markHumanReplied,
  startAiRecovery,
  testAiReply,
  pauseForShutdown,
} from './ai.js';
import {
  listWaAccountsWithStatus,
  connectWaAccount,
  disconnectWaAccount,
  removeWaAccount,
  sendWaText,
  sendWaMedia,
  startWhatsApp,
} from './whatsapp.js';
import { getPages as bootstrapPages } from './config.js';
import { COOKIE_MAX_AGE } from './auth.js';
import { canSignIn, changePassword, createAccount, editAccount, isAdmin, isSuper, knowsPassword, listStaff, makeToken, publicUser, signIn, userOfToken } from './accounts.js';
import { limiter, sameSecret, securityHeaders, setFileHeaders, typeOfName, framedByMessenger } from './security.js';
import { registerSseClient, broadcast, dropClients } from './events.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = process.env.DB_PATH || './data/inbox.db';
const UPLOAD_DIR = path.join(path.dirname(path.resolve(DB_PATH)), 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
export const app = express();
app.disable('x-powered-by');
// Only a proxy on this machine or its private network may say who is really calling, so a
// stranger who reaches the port directly cannot pose as somebody else.
app.set('trust proxy', 'loopback, linklocal, uniquelocal');
app.use(securityHeaders);
app.use(countRequests);
app.use(express.json({ limit: '1mb', verify: (req, _res, buf) => { req.rawBody = buf; } }));
app.use(cookieParser());

const needAuth = (req, res, next) => {
  req.user = userOfToken(req.cookies && req.cookies.sess);
  return req.user ? next() : res.status(401).json({ error: 'unauthorized' });
};
// Settings, keys, reports, downloads and accounts. Staff get everything marked needAuth.
const needAdmin = [needAuth, (req, res, next) =>
  (isAdmin(req.user) ? next() : res.status(403).json({ error: 'এটা শুধু অ্যাডমিন করতে পারবেন' }))];
// What the bot costs. Not even the admin sees it.
const needSuper = [needAuth, (req, res, next) =>
  (isSuper(req.user) ? next() : res.status(403).json({ error: 'এটা শুধু সুপার অ্যাডমিন দেখতে পারবেন' }))];

// ---- signing in ----
// Per name and address, so signing in to one account does not reset the count for another.
const wrongForName = limiter({ max: 10, windowMs: 15 * 60_000 });
const wrongForAddress = limiter({ max: 40, windowMs: 15 * 60_000 });
const TOO_MANY = 'অনেকবার ভুল পাসওয়ার্ড দেওয়া হয়েছে। ১৫ মিনিট পরে আবার চেষ্টা করুন।';
const startSession = (req, res, user) => res.cookie('sess', makeToken(user), { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: COOKIE_MAX_AGE });
const answerError = (res, e) => res.status(e.status || 400).json({ error: e.message });

app.post('/api/login', async (req, res) => {
  if (!canSignIn()) return res.status(503).json({ error: 'সার্ভারের .env ফাইলে নিজের একটা ADMIN_PASSWORD বসিয়ে অ্যাপটা রিস্টার্ট করুন। তার আগে কেউ লগইন করতে পারবে না।' });
  const { username, password } = req.body || {};
  const key = req.ip + ' ' + String(username ?? '').trim().toLowerCase().slice(0, 40);
  if (wrongForName.blocked(key) || wrongForAddress.blocked(req.ip)) return res.status(429).json({ error: TOO_MANY });
  // Counted before the check, which takes a moment: many at once must not slip through.
  wrongForName.hit(key);
  wrongForAddress.hit(req.ip);
  try {
    const user = await signIn(username, password);
    if (!user) return res.status(401).json({ error: 'ইউজারনেম বা পাসওয়ার্ড ভুল' });
    wrongForName.clear(key);
    wrongForAddress.undo(req.ip);
    startSession(req, res, user);
    res.json({ ok: true, user: publicUser(user) });
  } catch (e) { answerError(res, e); }
});
app.post('/api/logout', (req, res) => { res.clearCookie('sess'); res.json({ ok: true }); });
app.get('/api/me', (req, res) => {
  const user = userOfToken(req.cookies && req.cookies.sess);
  res.json(user ? { authed: true, user: publicUser(user) } : { authed: false });
});
app.post('/api/me/password', needAuth, async (req, res) => {
  const key = 'own ' + req.user.id;
  if (wrongForName.blocked(key)) return res.status(429).json({ error: TOO_MANY });
  wrongForName.hit(key);
  try {
    if (!await knowsPassword(req.user, req.body && req.body.current)) return res.status(400).json({ error: 'এখনকার পাসওয়ার্ডটা ভুল' });
    wrongForName.clear(key);
    const user = await changePassword(req.user.id, req.body.next);
    startSession(req, res, user);
    dropClients(user.id);
    res.json({ ok: true });
  } catch (e) { answerError(res, e); }
});

// ---- staff accounts ----
app.get('/api/staff', needAdmin, (req, res) => res.json({ staff: listStaff(req.user) }));
app.post('/api/staff', needAdmin, async (req, res) => {
  try { res.json({ ok: true, user: await createAccount(req.body || {}) }); } catch (e) { answerError(res, e); }
});
app.patch('/api/staff/:id', needAdmin, async (req, res) => {
  try {
    const { user, ended } = await editAccount(req.params.id, req.body || {}, req.user);
    if (ended) dropClients(user.id);
    res.json({ ok: true, user });
  } catch (e) { answerError(res, e); }
});

// ---- pages & channels (managed from the UI) ----
// dropdown filter — active Messenger pages + active WhatsApp accounts
app.get('/api/pages', needAuth, (req, res) => {
  const fb = listPagesPublic(true).map((p) => ({ id: p.id, name: p.name, channel: 'messenger' }));
  const wa = listActiveWaAccounts().map((w) => ({ id: w.id, name: w.name || w.phone || w.id, channel: 'whatsapp', phone: w.phone || '' }));
  const tt = listTiktokAccounts().map((t) => ({ id: t.id, name: t.name, channel: 'tiktok' }));
  res.json([...fb, ...wa, ...tt]);
});
// management list — all Messenger pages, token masked
app.get('/api/pages/all', needAdmin, (req, res) => res.json(listPagesPublic(false)));
// add or update a page (token optional on update — leave blank to keep the existing one)
app.post('/api/pages', needAdmin, (req, res) => {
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
app.delete('/api/pages/:id', needAdmin, (req, res) => {
  deletePage(req.params.id);
  res.json({ ok: true });
});

// ---- WhatsApp accounts (Baileys) ----
app.get('/api/whatsapp', needAdmin, (req, res) => {
  res.json(listWaAccountsWithStatus());
});

app.post('/api/whatsapp', needAdmin, async (req, res) => {
  try {
    const { id, name, active } = req.body || {};
    if (!id && !(name && String(name).trim())) {
      return res.status(400).json({ error: 'WhatsApp অ্যাকাউন্টের নাম দিন' });
    }
    const acc = saveWaAccount({ id, name, active });
    if (acc.active) {
      connectWaAccount(acc.id).catch((e) => console.error(`[wa:${acc.id}] connect error:`, e.message));
    } else {
      await disconnectWaAccount(acc.id, { logout: false });
    }
    res.json({ ok: true, account: acc });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/whatsapp/:id/connect', needAdmin, async (req, res) => {
  try {
    const acc = getWaAccount(req.params.id);
    if (!acc) return res.status(404).json({ error: 'WhatsApp অ্যাকাউন্ট পাওয়া যায়নি' });
    if (!acc.active) saveWaAccount({ id: acc.id, active: true });
    connectWaAccount(acc.id).catch((e) => console.error(`[wa:${acc.id}] connect error:`, e.message));
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/whatsapp/:id/disconnect', needAdmin, async (req, res) => {
  try {
    const logout = !!(req.body && req.body.logout);
    await disconnectWaAccount(req.params.id, { logout });
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.delete('/api/whatsapp/:id', needAdmin, async (req, res) => {
  try {
    await removeWaAccount(req.params.id);
    deleteWaAccount(req.params.id);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ---- realtime SSE stream ----
app.get('/api/events', needAuth, (req, res) => {
  registerSseClient(req, res);
});

// ---- quick replies ----
app.get('/api/quick-replies', needAuth, (req, res) => {
  res.json(listQuickReplies());
});
app.post('/api/quick-replies', needAuth, (req, res) => {
  try {
    const item = saveQuickReply(req.body || {});
    res.json({ ok: true, item });
  } catch (e) {
    const msg = /UNIQUE/i.test(e.message) ? 'এই শর্টকাটটি আগে থেকেই আছে' : e.message;
    res.status(400).json({ error: msg });
  }
});
app.delete('/api/quick-replies/:id', needAuth, (req, res) => {
  deleteQuickReply(req.params.id);
  res.json({ ok: true });
});

// ---- AI auto-reply settings & controls ----
app.get('/api/ai/settings', needAuth, (req, res) => {
  // Staff need to know whether the bot answers, not its keys and instructions.
  if (!isAdmin(req.user)) {
    return res.json({
      settings: { enabled: getAiSettingsPublic().enabled },
      channels: listChannelAiConfigs().map(({ channel_id, enabled }) => ({ channel_id, enabled })),
    });
  }
  res.json({
    settings: getAiSettingsPublic(),
    channels: listChannelAiConfigs(),
  });
});

app.post('/api/ai/settings', needAdmin, (req, res) => {
  try {
    const saved = saveAiSettings(req.body || {});
    if (!saved.enabled) cancelAllPendingAi();
    broadcast('ai_state', { global_enabled: saved.enabled });
    res.json({ ok: true, settings: saved });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/ai/channel', needAdmin, (req, res) => {
  try {
    const cfg = saveChannelAiConfig(req.body || {});
    broadcast('ai_state', { channel_id: cfg.channel_id, enabled: !!cfg.enabled });
    res.json({ ok: true, channel: cfg });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/ai/test', needAdmin, async (req, res) => {
  try {
    const out = await payFor('test', null, () => testAiReply(req.body || {}));
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ---- product catalogue + smart agent ----
const shopView = () => ({ ...getShopSettings(), missing: agentMissing() });

app.get('/api/shop', needAuth, (req, res) => {
  res.json({ shop: shopView(), products: listProducts() });
});
app.post('/api/shop', needAdmin, (req, res) => {
  try {
    saveShopSettings(req.body || {});
    res.json({ ok: true, shop: shopView() });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
app.post('/api/products', needAdmin, (req, res) => {
  try {
    res.json({ ok: true, product: saveProduct(req.body || {}) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
app.delete('/api/products/:id', needAdmin, (req, res) => {
  deleteProduct(req.params.id);
  // Never leave the agent on with nothing to sell.
  if (getShopSettings().agent_mode !== 'off' && agentMissing().length) saveShopSettings({ agent_mode: 'off' });
  res.json({ ok: true, shop: shopView() });
});

// The type is read from the file's own first bytes, not from what the browser claims.
function productFileType(buf) {
  const head = buf.toString('latin1', 0, 12);
  if (head.startsWith('\xff\xd8\xff')) return 'jpg';
  if (head.startsWith('\x89PNG')) return 'png';
  if (head.startsWith('GIF8')) return 'gif';
  if (head.startsWith('RIFF') && head.endsWith('WEBP')) return 'webp';
  if (head.slice(4, 8) === 'ftyp') return 'mp4';
  return null;
}
app.post('/api/products/files', needAdmin, express.raw({ type: '*/*', limit: '20mb' }), (req, res) => {
  const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const ext = productFileType(buf);
  if (!ext) return res.status(400).json({ error: 'শুধু ছবি (JPG, PNG, WEBP, GIF) বা MP4 ভিডিও দেওয়া যাবে' });
  const file = crypto.randomBytes(12).toString('hex') + '.' + ext;
  fs.writeFileSync(path.join(PRODUCT_DIR, file), buf);
  res.json({ ok: true, file });
});
// Public on purpose: Facebook downloads card pictures from here. Holds product files only.
app.get('/pub/products/:file', (req, res) => {
  const file = String(req.params.file || '');
  if (!/^[a-z0-9]+\.(jpg|png|webp|gif|mp4)$/.test(file)) return res.status(404).end();
  res.setHeader('Content-Type', mimeOfFile(file));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'public, max-age=604800');
  res.sendFile(path.join(PRODUCT_DIR, file), (e) => { if (e && !res.headersSent) res.status(404).end(); });
});

// The order form customers open from the chat (public: the code in the link is the key).
const wrongCodes = limiter({ max: 30, windowMs: 15 * 60_000 });
const formOnly = (req, res, next) => {
  if (wrongCodes.blocked(req.ip)) return res.status(429).json({ error: 'একটু পরে আবার চেষ্টা করুন।' });
  next();
};
app.get('/o/:code', framedByMessenger, (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'order.html')));
app.get('/api/o/:code', framedByMessenger, formOnly, (req, res) => {
  const view = orderFormView(req.params.code);
  if (view) return res.json(view);
  wrongCodes.hit(req.ip);
  res.status(404).json({ error: 'লিংকটার মেয়াদ শেষ। চ্যাটে ফিরে আবার অর্ডার বাটনে চাপুন।' });
});
app.post('/api/o/:code', framedByMessenger, formOnly, (req, res) => {
  const { status, body } = submitOrderForm(req.params.code, req.body || {});
  if (status === 404) wrongCodes.hit(req.ip);
  res.status(status).json(body);
});

// Practice chat: the user writes as the customer, the agent answers, nothing leaves the app.
app.post('/api/practice', needAdmin, (req, res) => {
  cancelPendingAi(PRACTICE_ID);
  if ((req.body && req.body.reset) || !getConversation(PRACTICE_ID)) resetPracticeChat();
  res.json({ ok: true, conversation_id: PRACTICE_ID });
});
app.post('/api/conversations/:id/test', needAuth, (req, res) => {
  const on = !!(req.body && req.body.on);
  setConversationTest(req.params.id, on);
  res.json({ ok: true, is_test: on });
});
app.get('/api/conversations/:id/order', needAuth, (req, res) => {
  const shop = getShopSettings();
  const view = (o) => o && { ...o, number: orderNumber(o), ...(o.status === 'draft' ? orderTotals(o, shop) : {}) };
  res.json({ draft: view(getOpenOrder(req.params.id)), confirmed: view(getLastConfirmedOrder(req.params.id)) });
});

// ---- comments under the page's posts ----
app.get('/api/comments', needAuth, (req, res) => {
  res.json({ mode: getShopSettings().comment_mode, comments: listComments() });
});
app.post('/api/comments/try', needAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const text = String(b.text || '').trim();
    if (!text) return res.status(400).json({ error: 'কমেন্টটা লিখুন' });
    const pageId = String(b.page_id || 'practice');
    const plan = await payFor('test', null, () => planComment({ text, postText: String(b.post_text || ''), postProductIds: (b.product_ids || []).map(Number), pageId }));
    res.json({ plan: plan && { ...plan, products: plan.products.map((p) => ({ id: p.id, name: p.name })) } });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
app.post('/api/comments/:id/send', needAuth, async (req, res) => {
  try {
    const { public_text, dm } = req.body || {};
    res.json({ ok: true, comment: await sendComment(req.params.id, { public_text, dm, by_staff: true }) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
app.post('/api/comments/:id/ignore', needAuth, (req, res) => {
  ignoreComment(req.params.id);
  res.json({ ok: true });
});
app.post('/api/posts/:id/products', needAuth, (req, res) => {
  setPostProducts(req.params.id, Array.isArray(req.body && req.body.product_ids) ? req.body.product_ids : []);
  res.json({ ok: true });
});

// ---- CRM (SafeCommerce order API) settings ----
app.get('/api/crm/settings', needAdmin, (req, res) => {
  res.json(getCrmSettingsPublic());
});
app.post('/api/crm/settings', needAdmin, (req, res) => {
  try {
    const saved = saveCrmSettings(req.body || {});
    res.json({ ok: true, settings: saved });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ---- Re-engage nudge settings ----
app.get('/api/nudge/settings', needAdmin, (req, res) => {
  res.json(getNudgeSettingsPublic());
});
app.post('/api/nudge/settings', needAdmin, (req, res) => {
  try {
    const saved = saveNudgeSettings(req.body || {});
    res.json({ ok: true, settings: saved });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/conversations/:id/ai', needAuth, (req, res) => {
  const paused = !!(req.body && req.body.paused);
  setConversationAiPaused(req.params.id, paused);
  if (paused) cancelPendingAi(req.params.id);
  const at = setAiStatus(req.params.id, paused ? 'conv_paused' : null);
  broadcast('ai_state', { conversation_id: req.params.id, ai_paused: paused, ai_status: paused ? 'conv_paused' : null, ai_status_at: at });
  res.json({ ok: true, ai_paused: paused });
});

// ---- Ad referral webhook bridge (for n8n / Meta Messenger Click-to-Messenger Ads) ----
app.post('/api/webhook/referral', (req, res) => {
  try {
    const secret = getAiSettingsRaw().referral_secret || '';
    const supplied = String(req.headers['x-webhook-secret'] || req.query.secret || '').trim();
    if (!sameSecret(supplied, secret)) {
      return res.status(401).json({ error: 'invalid webhook secret' });
    }
    const body = req.body || {};
    // Accept either direct flat JSON or raw Meta webhook entry payload
    const entry = Array.isArray(body.entry) && body.entry[0];
    const messaging = entry && Array.isArray(entry.messaging) && entry.messaging[0];
    const ref = (messaging && (messaging.referral || (messaging.postback && messaging.postback.referral) || (messaging.message && messaging.message.referral))) || body.referral || {};
    const adCtx = ref.ads_context_data || {};

    const pageId = String(body.page_id || (entry && entry.id) || (messaging && messaging.recipient && messaging.recipient.id) || '').trim();
    const psid = String(body.psid || body.customer_id || (messaging && messaging.sender && messaging.sender.id) || '').trim();
    const convId = String(body.conversation_id || '').trim();
    const adInfo = {
      ad_id: body.ad_id || ref.ad_id || '',
      ad_title: body.ad_title || adCtx.ad_title || ref.ref || '',
      ad_photo: body.ad_photo || adCtx.photo_url || adCtx.video_url || '',
      ad_url: body.ad_url || adCtx.post_id || '',
      ad_source: body.ad_source || ref.source || 'ctm_webhook',
    };

    const conv = convId ? getConversation(convId) : (pageId && psid ? findConversationByCustomer(pageId, psid) : null);
    if (conv) {
      setConversationAdInfo(conv.id, adInfo);
      broadcast('lead', { conversation_id: conv.id });
      return res.json({ ok: true, matched: true, conversation_id: conv.id });
    }
    return res.json({ ok: true, matched: false });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ---- SafeCommerce order-status webhook (post-purchase follow-up) ----
// Point the SafeCommerce events webhook here. It signs the body with the secret (X-Signature);
// the secret itself in X-Webhook-Secret or ?secret works too.
app.post('/api/webhook/safecommerce', (req, res) => {
  const secret = (getCrmSettingsRaw().sc_webhook_secret || '').trim();
  const supplied = String(req.headers['x-webhook-secret'] || req.query.secret || '').trim();
  const signature = String(req.headers['x-signature'] || '').replace(/^sha256=/, '');
  const signed = secret && sameSecret(signature, crypto.createHmac('sha256', secret).update(req.rawBody || '').digest('hex'));
  if (!signed && !sameSecret(supplied, secret)) {
    return res.status(401).json({ error: 'invalid webhook secret' });
  }
  // Acknowledge immediately, then process.
  res.json({ ok: true });
  handleSafeCommerceEvent(req.body || {})
    .then((r) => { if (r && r.matched) console.log('[crm] sc-event handled:', JSON.stringify(r)); })
    .catch((e) => console.error('[crm] sc-event error:', e.message));
});

// ---- Messenger webhook (real-time inbound + echoes + ad referral) ----
// Set this URL as the callback in the Meta App's Messenger webhook config, with the
// verify token shown in the AI settings tab, and subscribe the page to `messages`,
// `messaging_postbacks`, `message_echoes` and `messaging_referrals`.
app.get('/api/webhook/messenger', (req, res) => {
  const { verifyToken } = getWebhookConfig();
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (mode === 'subscribe' && sameSecret(token, verifyToken)) {
    return res.status(200).send(String(challenge || ''));
  }
  return res.sendStatus(403);
});

function validWebhookSignature(req, appSecret) {
  const header = String(req.headers['x-hub-signature-256'] || '');
  if (!header.startsWith('sha256=')) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', appSecret).update(req.rawBody || Buffer.from('')).digest('hex');
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// How a tapped card button reads in the chat.
function tapText(payload) {
  const [kind, field, id, value] = payload.slice(3).split(':');
  const product = getProduct(kind === 'SET' ? id : field);
  const name = product ? ': ' + product.name : '';
  if (kind === 'SET') return value + name;
  return kind === 'WANT' ? 'এটা নিতে চাই' + name : kind === 'MORE' ? 'বিস্তারিত দেখতে চাই' + name : 'আর কী কী আছে?';
}

async function handleMessengerEvent(page, pageId, ev) {
  const isEcho = !!(ev.message && ev.message.is_echo);
  const psid = isEcho ? (ev.recipient && ev.recipient.id) : (ev.sender && ev.sender.id);
  if (!psid) return;
  if (!page || !page.token) {
    // Page not configured in this app (or no token) — backup poller will catch it if added.
    noteWebhookError(`পেজ ${pageId} এই অ্যাপে যোগ করা নেই`);
    console.warn(`[webhook] event for unconfigured page ${pageId} — skipped`);
    return;
  }

  // A tap on a card or an option. Only the webhook says what it stands for, so the message
  // is stored here first; Facebook's own copy has the same id and is then ignored.
  const payload = String((ev.postback && ev.postback.payload) || (ev.message && ev.message.quick_reply && ev.message.quick_reply.payload) || '');
  let known = isTap(payload) && findConversationByCustomer(pageId, psid);
  if (isTap(payload) && !known) {
    await syncOneConversation(page, psid); // a first contact: this creates the chat
    known = findConversationByCustomer(pageId, psid);
  }
  if (known) {
    storeMessages(pageId, known.id, [{
      id: (ev.postback ? ev.postback.mid : ev.message.mid) || `tap_${psid}_${ev.timestamp}`,
      from: { id: psid },
      message: ev.message ? ev.message.text : tapText(payload),
      payload,
      created_time: new Date(Number(ev.timestamp) || Date.now()).toISOString(),
    }], { trackUnread: true, emitEvents: true });
  }

  // A private reply to a comment is ours even though this thread has never seen it.
  if (isEcho && ev.message.metadata === OWN_TAG) registerOwnMid(ev.message.mid);

  // Pull the thread via Graph and store through the normal pipeline (phone/ad/AI-trigger).
  const result = await syncOneConversation(page, psid);
  if (!result) return;
  const convId = result.convId;

  // Only the webhook says which earlier message the customer replied to.
  const replyTo = !isEcho && ev.message && ev.message.reply_to && ev.message.reply_to.mid;
  if (replyTo) {
    setMessageReplyTo(ev.message.mid, replyTo);
    broadcast('message_update', { conversation_id: convId, mid: ev.message.mid, quoted: quotePreview(replyTo) });
  }

  // Click-to-Messenger ad attribution (referral arrives with/just before the first message).
  const ref = ev.referral || (ev.postback && ev.postback.referral) || (ev.message && ev.message.referral);
  if (ref) {
    const adCtx = ref.ads_context_data || {};
    setConversationAdInfo(convId, {
      ad_id: ref.ad_id || '',
      ad_title: adCtx.ad_title || ref.ref || 'Facebook Ad',
      ad_photo: adCtx.photo_url || adCtx.video_url || '',
      ad_url: ref.ref || '',
      ad_source: ref.source || 'ctm_webhook',
    });
    broadcast('lead', { conversation_id: convId });
  }

  // Echo = a page-side message. If it's one we didn't send ourselves (i.e. a staff reply
  // from Meta's native inbox), pause AI for handover. Our own sends are already stored,
  // so their echoes dedupe by mid and don't count as newFromPage.
  if (isEcho && result.newFromPage > 0) {
    markHumanReplied(convId);
  }
}

// What the webhook has actually received since the server started (shown in the AI tab).
const webhookStats = {
  since: new Date().toISOString(),
  received: 0, last_at: null,
  rejected: 0, last_rejected_at: null,
  last_error: '', last_error_at: null,
};
function noteWebhookError(message) {
  webhookStats.last_error = message;
  webhookStats.last_error_at = new Date().toISOString();
}

app.get('/api/webhook/status', needAdmin, async (req, res) => {
  const out = { ...webhookStats, has_app_secret: !!getWebhookConfig().appSecret, poller: getPollStatus() };
  if (req.query.check) {
    const wanted = ['messages', 'messaging_postbacks', 'message_echoes', 'messaging_referrals', ...(getShopSettings().comment_mode !== 'off' ? ['feed'] : [])];
    out.pages = await Promise.all(listPagesPublic(true).map(async (p) => {
      try {
        const apps = await fetchSubscribedApps(getPageById(p.id));
        return {
          name: p.name,
          apps: apps.map((a) => ({
            name: a.name || a.id || '',
            missing: wanted.filter((f) => !(a.subscribed_fields || []).includes(f)),
          })),
        };
      } catch (e) {
        return { name: p.name, error: e.message };
      }
    }));
  }
  res.json(out);
});

async function processMessengerWebhook(body) {
  for (const entry of body.entry || []) {
    const pageId = String(entry.id || '');
    const page = getPageById(pageId);
    const events = [...(entry.messaging || []), ...(entry.standby || [])];
    for (const ev of events) {
      try { await handleMessengerEvent(page, pageId, ev); }
      catch (e) { noteWebhookError(e.message); console.error(`[webhook] ${pageId}: ${e.message}`); }
    }
    if (!page) continue;
    for (const ch of entry.changes || []) {
      if (ch.field !== 'feed') continue;
      try { handleFeedChange(pageId, ch.value); }
      catch (e) { noteWebhookError(e.message); console.error(`[webhook] ${pageId} comment: ${e.message}`); }
    }
  }
}

// ---- TikTok ----
const publicBase = (req) => getShopSettings().public_url || `${req.protocol}://${req.get('host')}`;
const tiktokLogins = new Map(); // state -> time; each login attempt is good once, for ten minutes

app.get('/api/tiktok', needAdmin, (req, res) => {
  const { app_id, app_secret } = getTiktokApp();
  const base = publicBase(req);
  res.json({ app_id, has_secret: !!app_secret, accounts: listTiktokAccounts(), redirect_url: base + '/api/tiktok/callback', webhook_url: base + '/api/webhook/tiktok' });
});
app.post('/api/tiktok/app', needAdmin, (req, res) => {
  saveTiktokApp(req.body || {});
  res.json({ ok: true, has_secret: !!getTiktokApp().app_secret });
});
app.get('/api/tiktok/connect', needAdmin, (req, res) => {
  const { app_id, app_secret } = getTiktokApp();
  if (!app_id || !app_secret) return res.status(400).send('আগে TikTok App ID আর Secret সেভ করুন।');
  for (const [s, at] of tiktokLogins) if (Date.now() - at > 10 * 60_000) tiktokLogins.delete(s);
  const state = crypto.randomBytes(18).toString('base64url');
  tiktokLogins.set(state, Date.now());
  res.redirect(authorizeUrl(publicBase(req) + '/api/tiktok/callback', state));
});
app.get('/api/tiktok/callback', needAdmin, async (req, res) => {
  const at = tiktokLogins.get(String(req.query.state || ''));
  tiktokLogins.delete(String(req.query.state || ''));
  const code = String(req.query.code || req.query.auth_code || '');
  if (!at || Date.now() - at > 10 * 60_000 || !code) return res.status(400).send('TikTok লগইনটা সম্পূর্ণ হয়নি। চ্যানেল ট্যাব থেকে আবার শুরু করুন।');
  try {
    await connectAccount(code, publicBase(req));
    res.redirect('/?tab=pages');
  } catch (e) {
    console.error('[tiktok] connect:', e.message);
    res.status(502).type('text/plain').send(`TikTok যুক্ত করা যায়নি: ${e.message}`);
  }
});
app.delete('/api/tiktok/:id', needAdmin, (req, res) => { deleteTiktokAccount(req.params.id); res.json({ ok: true }); });

app.post('/api/webhook/tiktok', (req, res) => {
  if (!validTiktokSignature(req.headers['tiktok-signature'], req.rawBody)) return res.status(403).json({ error: 'bad signature' });
  res.json({ ok: true });
  handleTiktokEvent(req.body || {}).catch((e) => console.error('[tiktok] event:', e.message));
});

app.post('/api/webhook/messenger', (req, res) => {
  const { appSecret } = getWebhookConfig();
  if (appSecret && !validWebhookSignature(req, appSecret)) {
    webhookStats.rejected++;
    // At most one line a minute, so junk traffic cannot flood the log.
    if (Date.now() - new Date(webhookStats.last_rejected_at || 0).getTime() > 60_000) {
      console.warn('[webhook] rejected (401): signature does not match the saved App Secret');
    }
    webhookStats.last_rejected_at = new Date().toISOString();
    return res.sendStatus(401);
  }
  const body = req.body || {};
  if (body.object !== 'page') return res.sendStatus(404);
  // Meta requires a fast 200; process after acking.
  res.sendStatus(200);
  webhookStats.received++;
  webhookStats.last_at = new Date().toISOString();
  console.log('[webhook] received:', (body.entry || []).map((en) => {
    const kinds = [...(en.messaging || []), ...(en.standby || [])].map((ev) =>
      ev.message ? (ev.message.is_echo ? 'echo' : 'message') : ev.postback ? 'postback' : ev.referral ? 'referral' : 'other');
    for (const ch of en.changes || []) kinds.push(`${ch.field}:${(ch.value && ch.value.item) || ''}`);
    return `page ${en.id} [${kinds.join(', ')}]`;
  }).join('; '));
  processMessengerWebhook(body).catch((e) => console.error('[webhook] error:', e.message));
});

// ---- inbox ----
app.get('/api/conversations', needAuth, (req, res) => {
  res.json(getConversationsList(req.query.page));
});

app.get('/api/cost', needSuper, (req, res) => res.json(buildCost(req.query)));
app.post('/api/cost/rate', needSuper, (req, res) => {
  try { saveUsdRate(req.body && req.body.rate); res.json({ ok: true }); } catch (e) { res.status(400).json({ error: e.message }); }
});
app.get('/api/report', needAdmin, (req, res) => res.json(buildReport(req.query.days)));

app.post('/api/answers', needAdmin, (req, res) => {
  try { res.json({ ok: true, id: saveAnswer(req.body || {}) }); } catch (e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/answers/:id', needAdmin, (req, res) => { deleteAnswer(req.params.id); res.json({ ok: true }); });

app.get('/api/search', needAuth, (req, res) => res.json(searchConversations(req.query.q)));

// The chat named in the address, or a 404 that has already been answered.
function chatOf(req, res) {
  const conv = getConversation(req.params.id);
  if (conv && conv.customer_id) return conv;
  res.status(404).json({ error: 'কথোপকথন পাওয়া যায়নি' });
  return null;
}

// Finished, or put away until a chosen time.
app.post('/api/conversations/:id/folder', needAuth, (req, res) => {
  const { folder, remind_at } = req.body || {};
  if (!chatOf(req, res)) return;
  const at = folder === 'later' ? new Date(String(remind_at)) : null;
  if (!['open', 'done', 'later'].includes(folder) || (at && !(at.getTime() > Date.now()))) return res.status(400).json({ error: 'সময়টা ঠিক নেই, সামনের কোনো সময় দিন' });
  setConversationFolder(req.params.id, folder, at && at.toISOString());
  res.json({ ok: true });
});

const TAPS_DAYS = 7;
app.post('/api/conversations/:id/send-products', needAuth, async (req, res) => {
  const conv = chatOf(req, res);
  if (!conv) return;
  const ids = (Array.isArray(req.body && req.body.product_ids) ? req.body.product_ids : []).map(Number);
  const products = productsForPage(conv.page_id).filter((p) => ids.includes(p.id)).slice(0, 10);
  if (!products.length) return res.status(400).json({ error: 'এই চ্যানেলের কোনো প্রোডাক্ট বাছা হয়নি' });
  try {
    setTapsUntil(conv.id, new Date(Date.now() + TAPS_DAYS * 86_400_000).toISOString());
    await sendProductCards({ ...conv, sent_by: 'admin', staff: req.user.name }, products);
    if (conv.channel !== 'practice') markHumanReplied(conv.id);
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

const assistLimit = limiter({ max: 30, windowMs: 60_000 });
app.post('/api/conversations/:id/assist', needAuth, async (req, res) => {
  const conv = chatOf(req, res);
  if (!conv) return;
  const kind = String((req.body && req.body.kind) || '');
  const question = String((req.body && req.body.question) || '').trim().slice(0, 500);
  if (!ASSIST_KINDS.includes(kind) || (kind === 'ask' && !question)) return res.status(400).json({ error: 'প্রশ্নটা লিখুন' });
  if (assistLimit.blocked(req.ip)) return res.status(429).json({ error: 'একটু পরে আবার চেষ্টা করুন' });
  assistLimit.hit(req.ip);
  try { res.json({ text: await payFor('assist', conv, () => assist(conv, kind, question)) }); } catch (e) { res.status(400).json({ error: e.message }); }
});

app.get('/api/conversations/:id/messages', needAuth, (req, res) => {
  res.json(getMessages(req.params.id, 300).map((m) => (m.reply_to ? { ...m, quoted: quotePreview(m.reply_to) } : m)));
});

app.post('/api/conversations/:id/read', needAuth, (req, res) => {
  markConversationRead(req.params.id);
  broadcast('read', { conversation_id: req.params.id });
  res.json({ ok: true });
});

app.post('/api/conversations/:id/send', needAuth, async (req, res) => {
  try {
    const text = ((req.body && req.body.text) || '').trim();
    if (!text) return res.status(400).json({ error: 'খালি মেসেজ' });
    const conv = getConversation(req.params.id);
    if (!conv || !conv.customer_id) return res.status(404).json({ error: 'কথোপকথন পাওয়া যায়নি' });
    if (conv.channel === 'practice') {
      const id = 'practice_in_' + Date.now();
      upsertConversation({ ...conv, last_message_at: new Date().toISOString(), last_message_text: text, last_from_page: 0, unread: 0 });
      const payload = isTap(req.body.payload) ? req.body.payload : null;
      storeMessages(conv.page_id, conv.id, [{ id, from: { id: conv.customer_id }, message: text, payload, created_time: new Date().toISOString() }],
        { emitEvents: true, trackUnread: true });
      return res.json({ ok: true, message: getMessages(conv.id, 5).find((m) => m.mid === id) });
    }

    let result;
    if (conv.channel === 'whatsapp') {
      result = await sendWaText(conv.page_id, conv.customer_id, text);
    } else if (conv.channel === 'tiktok') {
      result = await sendTiktokText(conv.page_id, conv.customer_id, text);
    } else {
      const page = getPageById(conv.page_id);
      if (!page) return res.status(400).json({ error: 'এই পেজের টোকেন কনফিগার করা নেই' });
      result = await sendTextMessage(page, conv.customer_id, text);
    }

    const mid = result.message_id || 'local_' + Date.now();
    const created_time = new Date().toISOString();
    const msg = {
      mid,
      conversation_id: req.params.id,
      page_id: conv.page_id,
      from_page: 1,
      sender_type: 'admin',
      staff: req.user.name,
      text,
      attachments: null,
      created_time,
    };
    insertMessageIfNew(msg);
    touchConversationOnSend(req.params.id, text, created_time);
    markHumanReplied(req.params.id);
    broadcast('message', { conversation_id: req.params.id, page_id: conv.page_id, channel: conv.channel || 'messenger', messages: [msg], incoming_count: 0 });
    res.json({ ok: true, result, message: msg });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Upload and send an image / video / audio / file attachment to a conversation
app.post(
  '/api/conversations/:id/send-media',
  needAuth,
  express.raw({ type: '*/*', limit: '15mb' }),
  async (req, res) => {
    try {
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!buf.length) return res.status(400).json({ error: 'কোনো ফাইল পাওয়া যায়নি' });
      const conv = getConversation(req.params.id);
      if (!conv || !conv.customer_id) return res.status(404).json({ error: 'কথোপকথন পাওয়া যায়নি' });

      const mimeType = String(req.headers['x-file-type'] || req.headers['content-type'] || 'application/octet-stream').split(';')[0].trim();
      let rawName = 'attachment';
      try {
        rawName = decodeURIComponent(String(req.headers['x-file-name'] || 'attachment'));
      } catch {
        rawName = 'attachment';
      }
      const ext = path.extname(rawName).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12) || (mimeType.startsWith('image/') ? '.png' : '');
      const baseSafe = path.basename(rawName, path.extname(rawName)).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'file';
      const uploadName = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${baseSafe}${ext}`;

      let result;
      if (conv.channel === 'practice') {
        const kind = mimeType.split('/')[0];
        if (!['image', 'audio', 'video'].includes(kind)) return res.status(400).json({ error: 'টেস্ট চ্যাটে ছবি, ভয়েস বা ভিডিও দিন' });
        fs.writeFileSync(path.join(UPLOAD_DIR, uploadName), buf);
        const url = '/api/uploads/' + encodeURIComponent(uploadName);
        const id = 'practice_in_' + Date.now();
        const now = new Date().toISOString();
        upsertConversation({ ...conv, last_message_at: now, last_message_text: kind === 'image' ? '[ছবি]' : kind === 'audio' ? '[ভয়েস]' : '[ভিডিও]', last_from_page: 0, unread: 0 });
        storeMessages(conv.page_id, conv.id, [{
          id, from: { id: conv.customer_id }, message: '', created_time: now,
          attachments: { data: [{ mime_type: mimeType, name: rawName, local_url: url, file_url: url, ...(kind === 'image' ? { image_data: { url } } : kind === 'video' ? { video_data: { url } } : {}) }] },
        }], { emitEvents: true, trackUnread: true });
        return res.json({ ok: true, message: getMessages(conv.id, 5).find((m) => m.mid === id) });
      }
      if (conv.channel === 'whatsapp') {
        result = await sendWaMedia(conv.page_id, conv.customer_id, {
          buffer: buf,
          filename: rawName,
          mimeType,
        });
      } else if (conv.channel === 'tiktok') {
        result = await sendTiktokMedia(conv.page_id, conv.customer_id, { buffer: buf, filename: baseSafe + ext, mimeType });
      } else {
        const page = getPageById(conv.page_id);
        if (!page) return res.status(400).json({ error: 'এই পেজের টোকেন কনফিগার করা নেই' });
        result = await sendMediaMessage(page, conv.customer_id, {
          buffer: buf,
          filename: baseSafe + ext,
          mimeType,
        });
      }

      // Persist local copy under data/uploads so the sent attachment renders immediately and never expires
      fs.writeFileSync(path.join(UPLOAD_DIR, uploadName), buf);
      const localUrl = '/api/uploads/' + encodeURIComponent(uploadName);

      const attObj = {
        mime_type: mimeType,
        name: rawName,
        local_url: localUrl,
        ...(result.attType === 'image' ? { image_data: { url: localUrl } } : {}),
        ...(result.attType === 'video' ? { video_data: { url: localUrl } } : {}),
        file_url: localUrl,
      };

      const mid = result.message_id || 'local_media_' + Date.now();
      const created_time = new Date().toISOString();
      const previewLabel = result.attType === 'image' ? '[ছবি]' : result.attType === 'video' ? '[ভিডিও]' : result.attType === 'audio' ? '[ভয়েস]' : '[ফাইল]';

      insertMessageIfNew({
        mid,
        conversation_id: req.params.id,
        page_id: conv.page_id,
        from_page: 1,
        sender_type: 'admin',
        staff: req.user.name,
        text: '',
        attachments: JSON.stringify([attObj]),
        created_time,
      });
      touchConversationOnSend(req.params.id, previewLabel, created_time);
      markHumanReplied(req.params.id);

      const msg = {
        mid,
        conversation_id: req.params.id,
        page_id: conv.page_id,
        from_page: 1,
        sender_type: 'admin',
        staff: req.user.name,
        text: '',
        attachments: [attObj],
        created_time,
      };
      broadcast('message', { conversation_id: req.params.id, page_id: conv.page_id, channel: conv.channel || 'messenger', messages: [msg], incoming_count: 0 });
      res.json({ ok: true, result, message: msg });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  }
);

app.get('/api/uploads/:name', needAuth, (req, res) => {
  const safe = path.basename(req.params.name || '');
  if (!safe || safe.includes('..')) return res.status(400).end();
  const full = path.join(UPLOAD_DIR, safe);
  if (!fs.existsSync(full)) return res.status(404).end();
  setFileHeaders(res, typeOfName(safe));
  res.setHeader('Cache-Control', 'private, max-age=604800');
  res.sendFile(full);
});

app.post('/api/conversations/:id/backfill', needAuth, async (req, res) => {
  try {
    const conv = getConversation(req.params.id);
    if (!conv) return res.status(404).json({ error: 'কথোপকথন পাওয়া যায়নি' });
    if (conv.channel !== 'messenger') {
      return res.json({ ok: true, count: 0 });
    }
    const page = getPageById(conv.page_id);
    if (!page) return res.status(400).json({ error: 'এই পেজের টোকেন কনফিগার করা নেই' });
    const msgs = await fetchConversationMessages(page, req.params.id, 150);
    storeMessages(conv.page_id, req.params.id, msgs, { trackUnread: false });
    res.json({ ok: true, count: msgs.length });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ---- full export: every conversation (from the very first message) as one JSON ----
// GET /api/export/conversations.json           → all active Messenger pages
// GET /api/export/conversations.json?page=<id> → only that page
app.get('/api/export/conversations.json', needAdmin, async (req, res) => {
  try {
    const onlyPage = String(req.query.page || '').trim();
    const pubs = listPagesPublic(true).filter((p) => !onlyPage || String(p.id) === onlyPage);
    if (!pubs.length) return res.status(404).json({ error: 'কোনো সক্রিয় Messenger পেজ পাওয়া যায়নি' });

    const pagesOut = [];
    let totalConvs = 0;
    let totalMsgs = 0;

    for (const pub of pubs) {
      const page = getPageById(pub.id);
      if (!page || !page.token) {
        pagesOut.push({ page_id: pub.id, page_name: pub.name, error: 'এই পেজের টোকেন কনফিগার করা নেই', conversations: [] });
        continue;
      }
      try {
        const convs = await fetchAllConversations(page);
        const conversations = [];
        for (const c of convs) {
          let messages = [];
          let msgError = null;
          try {
            messages = await fetchAllConversationMessages(page, c.id);
            messages.reverse(); // Graph returns newest-first → make chronological (oldest first)
          } catch (e) {
            msgError = e.message;
          }
          totalMsgs += messages.length;
          conversations.push({
            id: c.id,
            participants: (c.participants && c.participants.data) || [],
            updated_time: c.updated_time || null,
            unread_count: c.unread_count ?? null,
            message_count: c.message_count ?? null,
            messages,
            ...(msgError ? { message_fetch_error: msgError } : {}),
          });
        }
        totalConvs += conversations.length;
        pagesOut.push({
          page_id: page.id,
          page_name: page.name,
          conversation_count: conversations.length,
          conversations,
        });
      } catch (e) {
        pagesOut.push({ page_id: page.id, page_name: page.name, error: e.message, conversations: [] });
      }
    }

    const out = {
      exported_at: new Date().toISOString(),
      source: 'facebook_graph_api',
      page_count: pagesOut.length,
      conversation_count: totalConvs,
      message_count: totalMsgs,
      pages: pagesOut,
    };
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="conversations-${stamp}.json"`);
    res.send(JSON.stringify(out, null, 2));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---- orders / leads ----
app.get('/api/leads', needAuth, (req, res) => {
  res.json(getLeads(req.query.status, req.query.page).map((l) => ({ ...l, crm_stage: orderStage(l.crm_status) })));
});

app.patch('/api/leads/:id', needAuth, (req, res) => {
  const id = Number(req.params.id);
  try { updateLead(id, req.body || {}); } catch (e) { return res.status(400).json({ error: e.message }); }
  broadcast('lead', { id });
  res.json({ ok: true });
  // A detail just filled in (an address, a size) goes to the CRM too.
  const lead = getLeadById(id);
  if (lead && lead.conversation_id) {
    maybeAutoSyncLead(lead.conversation_id)
      .then(() => broadcast('lead', { id }))
      .catch((e) => console.error('[crm] patch auto-sync:', e.message));
  }
});

// Manually push a lead to the CRM (create or update). Used by the "CRM-এ পাঠাও" button.
app.post('/api/leads/:id/sync', needAuth, async (req, res) => {
  try {
    const lead = getLeadById(Number(req.params.id));
    if (!lead || !lead.conversation_id) return res.status(404).json({ error: 'লিড পাওয়া যায়নি' });
    const r = await syncLeadToCrm(lead.conversation_id, { force: !!(req.body && req.body.force) });
    if (!r.ok) {
      const reason = {
        crm_disabled: 'CRM ইন্টিগ্রেশন চালু নেই (CRM ট্যাবে চালু করুন)',
        crm_unconfigured: 'CRM API URL বা কী সেট করা নেই',
        no_lead: 'লিড পাওয়া যায়নি',
        no_phone: 'এই লিডে ফোন নম্বর নেই',
        test_chat: 'এটা টেস্ট চ্যাট, CRM-এ যায় না',
      }[r.skipped] || 'CRM-এ পাঠানো যায়নি';
      return res.status(400).json({ error: reason });
    }
    broadcast('lead', { id: Number(req.params.id) });
    res.json({ ok: true, ...r });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.get('/api/leads.csv', needAdmin, (req, res) => {
  const rows = getLeads(req.query.status, req.query.page);
  const nameOf = (id) => {
    const p = getPageById(id);
    if (p) return p.name;
    const w = getWaAccount(id);
    if (w) return w.name || w.phone || id;
    return id || '';
  };
  const cols = ['id', 'page', 'customer_name', 'phone', 'address', 'ad_title', 'ad_id', 'status', 'note', 'last_message_at'];
  // Excel runs a cell that starts with one of these as a formula; a leading ' keeps it text.
  const esc = (v) => '"' + String(v == null ? '' : v).replace(/^(?=[=+\-@\t\r])/, "'").replace(/"/g, '""') + '"';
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
    setFileHeaders(res, contentType, req.query.name);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.send(buffer);
  } catch (e) {
    res.status(502).end();
  }
});

// ---- health check (for Docker / uptime monitors) ----
app.get('/healthz', (_req, res) => {
  try { countPages(); res.json({ ok: true }); } catch { res.status(503).json({ ok: false }); }
});

// ---- static frontend ----
app.use(express.static(path.join(__dirname, '..', 'public')));

// Whatever went wrong above: a short answer for the browser, the details only in the log.
app.use((err, req, res, _next) => {
  const status = Number(err.status) || 500;
  if (status >= 500) console.error(`[http] ${req.method} ${req.path}:`, err);
  if (res.headersSent) return res.end();
  res.status(status).json({ error: status === 413 ? 'ফাইলটা বেশি বড়' : status < 500 ? 'অনুরোধটা ঠিক নয়' : 'সার্ভারে সমস্যা হয়েছে, আবার চেষ্টা করুন' });
});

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

const PORT = Number(process.env.PORT || 8080);
export const server = app.listen(PORT, () => {
  console.log(`Aroshi Inbox চলছে: http://localhost:${server.address().port}`);
  if (!canSignIn()) {
    console.warn('⚠️  ADMIN_PASSWORD সেট করা নেই — কেউ লগইন করতে পারবে না।');
  }
  seedPages();
  startPoller();
  startWhatsApp();
  startNudger();
  startAiRecovery();
  startCrmRetries();
  startDetails();
  resumeComments();
  startBackups();
});

// `docker compose up` stops the old container with SIGTERM: finish writing, then go.
// Answers still waiting are picked up again after the restart (see recoverUnanswered).
let stopping = 0;
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = Date.now();
    console.log(`[${signal}] shutting down`);
    startStopping();
    server.close();
    server.closeIdleConnections(); // live-update streams never end by themselves, they go with the process
    const replying = pauseForShutdown();
    setInterval(() => {
      const waited = Date.now() - stopping;
      if (waited < 1000 || (replying() && waited < 8000)) return; // Docker allows ten seconds
      closeDatabase();
      process.exit(0);
    }, 100);
  });
}
