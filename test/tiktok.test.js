// TikTok direct messages: connecting an account, receiving, and the shop flow going back out.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aroshi-tt-'));
Object.assign(process.env, { DB_PATH: path.join(dir, 'inbox.db'), PORT: '0', POLLER_ENABLED: 'false', TYPING_MS_PER_CHAR: '0', TIKTOK_ECHO_WAIT_MS: '300', ADMIN_PASSWORD: 'x' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const realFetch = globalThis.fetch;
const calls = []; let n = 0; let expiredToken = ''; let echoFirst = false; let refreshes = 0; let webhookFails = false; let refreshAnswer = null; const refusals = [];
const ok = (data) => new Response(JSON.stringify({ code: 0, message: 'OK', data }));
globalThis.fetch = async (url, opt = {}) => {
  const u = String(url);
  if (u.startsWith('http://127.0.0.1')) return realFetch(url, opt);
  if (u.startsWith('https://p16.tiktokcdn.com/')) return new Response(Buffer.from([0xff, 0xd8, 0xff, 1]), { headers: { 'content-type': 'image/jpeg' } });
  const call = { path: u.replace('https://business-api.tiktok.com/open_api/v1.3', ''), token: (opt.headers || {})['Access-Token'], body: opt.body instanceof FormData ? 'form' : opt.body && JSON.parse(opt.body) };
  calls.push(call);
  if (call.path === '/tt_user/oauth2/token/') return ok({ open_id: 'biz1', access_token: 'at1', refresh_token: 'rt1', expires_in: 86400, refresh_token_expires_in: 9e6 });
  if (call.path === '/business/webhook/update/' && webhookFails) return new Response(JSON.stringify({ code: 40001, message: 'no permission' }));
  if (call.path === '/tt_user/oauth2/refresh_token/') {
    refreshes++;
    if (refreshAnswer) return new Response(JSON.stringify(refreshAnswer));
    if (call.body.refresh_token === 'rt1' && refreshes > 1) return new Response(JSON.stringify({ code: 40002, message: 'refresh token used' }));
    return ok({ open_id: 'biz1', access_token: 'at2', refresh_token: 'rt2', expires_in: 86400, refresh_token_expires_in: 9e6 });
  }
  if (call.path.startsWith('/business/get/')) return ok({ username: 'sunnah.shop', display_name: 'Sunnah Shop' });
  if (call.path === '/business/message/media/download/') return ok({ download_url: 'https://p16.tiktokcdn.com/x' });
  if (call.path === '/business/message/media/upload/') return ok({ media_id: 'media1' });
  if (call.path === '/business/message/send/') {
    if (call.token === expiredToken) await sleep(refusals.shift() || 0);
    if (call.token === expiredToken) return new Response(JSON.stringify({ code: 40105, message: 'Access token is incorrect or has been revoked' }));
    const id = 'out' + ++n;
    if (echoFirst) { // TikTok's copy arrives before its answer to us
      const b = call.body;
      await hook({ event: 'im_send_msg', content: { type: b.message_type.toLowerCase(), message_id: id, timestamp: Date.now(), conversation_id: 'conv1', text: b.text, image: b.image, from_user: { id: 'biz1' }, to_user: { id: 'cust1' } } });
      await sleep(60);
    }
    return ok({ message: { message_id: id } });
  }
  return ok({});
};
const { server } = await import('../src/server.js');
const db = await import('../src/db.js');
let base; let cookie; let abaya;
const app = (p, opt = {}) => realFetch(base + p, { redirect: 'manual', ...opt, headers: { cookie, 'Content-Type': 'application/json', ...(opt.headers || {}) } });
const post = (p, body) => app(p, { method: 'POST', body: JSON.stringify(body) });

before(async () => {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
  const res = await realFetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"username":"admin","password":"x"}' });
  cookie = res.headers.get('set-cookie').split(';')[0];
  db.saveAiSettings({ enabled: true, provider: 'openai', openai_api_key: 'k', reply_delay_new: 1 });
  abaya = db.saveProduct({ name: 'আবায়া', price: 1500, sizes: '52, 54' });
  fs.mkdirSync(path.join(dir, 'uploads', 'products'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'uploads', 'products', 'a1.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0]));
  db.saveProduct({ ...abaya, files: ['a1.jpg'] });
  db.saveShopSettings({ delivery_dhaka: '60', delivery_outside: '120', public_url: 'https://shop.example' });
  db.saveShopSettings({ agent_mode: 'live' });
});
after(() => setTimeout(() => process.exit(), 50));

const sign = (raw, t = Math.floor(Date.now() / 1000), secret = 'appsecret') => `t=${t},s=${crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`;
function hook(body, header) {
  const raw = JSON.stringify(body);
  return realFetch(base + '/api/webhook/tiktok', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Tiktok-Signature': header || sign(raw) }, body: raw });
}
const message = (id, extra = {}) => ({
  event: 'im_receive_msg',
  content: JSON.stringify({ type: 'text', message_id: id, timestamp: Date.now(), conversation_id: 'conv1', from: 'rina_99', from_user: { id: 'cust1' }, to: 'sunnah.shop', to_user: { id: 'biz1' }, ...extra }),
});
const outgoing = () => calls.filter((c) => c.path === '/business/message/send/').map((c) => c.body);

test('nothing is accepted before the app secret is known', async () => {
  assert.equal((await hook(message('early', { text: { body: 'hi' } }))).status, 403);
});

test('an account connects through TikTok’s own login, once per attempt', async () => {
  const saved = await (await post('/api/tiktok/app', { app_id: 'app1', app_secret: 'appsecret' })).json();
  assert.ok(!JSON.stringify(saved).includes('appsecret'));
  const to = new URL((await app('/api/tiktok/connect')).headers.get('location'));
  assert.equal(to.origin + to.pathname, 'https://www.tiktok.com/v2/auth/authorize');
  assert.equal(to.searchParams.get('client_key'), 'app1');
  assert.equal(to.searchParams.get('redirect_uri'), 'https://shop.example/api/tiktok/callback');

  assert.equal((await app('/api/tiktok/callback?code=abc&state=forged')).status, 400);
  const back = `/api/tiktok/callback?code=abc&state=${to.searchParams.get('state')}`;
  assert.equal((await app(back)).status, 302);
  assert.equal((await app(back)).status, 400, 'the same answer cannot be used again');

  const list = await (await app('/api/tiktok')).json();
  assert.deepEqual(list.accounts.map((a) => [a.id, a.name]), [['biz1', 'Sunnah Shop']]);
  assert.ok(!/at1|rt1/.test(JSON.stringify(list)), 'tokens stay on the server');
  assert.ok(calls.some((c) => c.path === '/business/webhook/update/' && c.body.callback_url === 'https://shop.example/api/webhook/tiktok'));
  assert.ok((await (await app('/api/pages')).json()).some((p) => p.id === 'biz1' && p.channel === 'tiktok'));
  db.saveChannelAiConfig({ channel_id: 'biz1', enabled: true });
});

test('forged and stale events are refused', async () => {
  const body = message('x1', { text: { body: 'hi' } });
  const raw = JSON.stringify(body);
  assert.equal((await hook(body, sign(raw, undefined, 'wrong'))).status, 403);
  assert.equal((await hook(body, sign(raw, Math.floor(Date.now() / 1000) - 3600))).status, 403);
  assert.equal(db.getConversation('tt_biz1_conv1'), undefined);
});

test('a customer orders on TikTok with numbers, and gets the form as a link', async () => {
  calls.length = 0;
  const say = async (id, body, extra) => { await hook(message(id, { text: { body }, ...extra })); await sleep(800); };
  db.upsertConversation({ id: 'tt_biz1_conv1', page_id: 'biz1', channel: 'tiktok', customer_id: 'conv1', customer_name: 'rina_99' });
  db.insertMessageIfNew({ mid: 'cards', conversation_id: 'tt_biz1_conv1', page_id: 'biz1', from_page: 1, sender_type: 'bot', text: 'কোনটা?', attachments: JSON.stringify([{ type: 'options', options: ['আবায়া'], payloads: ['AI_WANT:' + abaya.id] }]) });
  await say('m1', '১');
  assert.deepEqual([outgoing()[0].recipient, outgoing()[0].recipient_type, outgoing()[0].business_id], ['conv1', 'CONVERSATION', 'biz1']);
  assert.match(outgoing()[0].text.body, /১\. 52\n২\. 54/);
  await say('m2', '2'); await say('m3', '1');
  assert.match(outgoing().at(-1).text.body, /https:\/\/shop\.example\/o\//);
  const conv = db.getConversation('tt_biz1_conv1');
  assert.equal(conv.unread, 0);
  assert.equal(db.getLeadByConversation(conv.id).channel, 'tiktok');
});

test('the same event twice is one message, and our own echo is not a staff reply', async () => {
  await hook(message('m1', { text: { body: '১' } }));
  const mine = db.getMessages('tt_biz1_conv1', 50);
  assert.equal(mine.filter((m) => m.mid === 'tt_m1').length, 1);
  await hook({ event: 'im_send_msg', content: { type: 'text', message_id: 'out1', timestamp: Date.now(), conversation_id: 'conv1', text: { body: 'x' }, from_user: { id: 'biz1' }, to_user: { id: 'cust1' } } });
  assert.equal(db.getMessages('tt_biz1_conv1', 50).length, mine.length);
  assert.ok(!db.getConversation('tt_biz1_conv1').ai_paused_until);
});

test('a picture is fetched and kept, because TikTok’s link expires', async () => {
  await hook(message('pic1', { type: 'image', image: { media_id: 'mm' } }));
  await sleep(200);
  const m = db.getMessages('tt_biz1_conv1', 50).find((x) => x.mid === 'tt_pic1');
  assert.match(m.attachments[0].file_url, /^\/api\/uploads\/.+\.jpg$/);
  assert.equal((await app(m.attachments[0].file_url)).status, 200);
});

test('staff can answer with text and pictures, and an expired token renews itself', async () => {
  calls.length = 0; expiredToken = 'at1';
  assert.equal((await post('/api/conversations/tt_biz1_conv1/send', { text: 'জি আছে' })).status, 200);
  assert.deepEqual(calls.map((c) => [c.path, c.token]), [['/business/message/send/', 'at1'], ['/tt_user/oauth2/refresh_token/', undefined], ['/business/message/send/', 'at2']]);
  const res = await app('/api/conversations/tt_biz1_conv1/send-media', { method: 'POST', headers: { 'Content-Type': 'image/jpeg', 'x-file-type': 'image/jpeg', 'x-file-name': 'a.jpg' }, body: Buffer.from([0xff, 0xd8, 0xff]) });
  assert.equal(res.status, 200);
  assert.deepEqual([outgoing().at(-1).message_type, outgoing().at(-1).image], ['IMAGE', { media_id: 'media1' }]);
  assert.ok(db.getConversation('tt_biz1_conv1').ai_paused_until, 'and the bot steps back');
});

test('two sends that find the token revoked at the same time renew it once', async () => {
  db.saveTiktokAccount({ id: 'biz1', access_token: 'at1', refresh_token: 'rt1' });
  refreshes = 0; expiredToken = 'at1'; refusals.push(0, 150); // the second is refused after the first has renewed
  const { sendTiktokText } = await import('../src/tiktok.js');
  const slow = sendTiktokText('biz1', 'conv1', 'one');
  const [a, b] = await Promise.all([slow, sleep(0).then(() => sendTiktokText('biz1', 'conv1', 'two'))]);
  assert.ok(a.message_id && b.message_id);
  assert.equal(refreshes, 1);
  assert.equal(db.getTiktokAccount('biz1').access_token, 'at2');
});

test('our own copies arriving first are not staff replies and keep their choices', async () => {
  db.pauseConversationAiUntil('tt_biz1_conv1', null);
  echoFirst = true;
  const { sendProductCards } = await import('../src/outbound.js');
  const before = db.getMessages('tt_biz1_conv1', 100).length;
  await sendProductCards(db.getConversation('tt_biz1_conv1'), [db.getProduct(abaya.id)]);
  await sleep(500);
  echoFirst = false;
  const added = db.getMessages('tt_biz1_conv1', 100).slice(before);
  assert.equal(added.length, 2, 'the picture with its caption, and the list');
  assert.deepEqual(added.find((m) => (m.attachments || [])[0]?.payloads)?.attachments[0].payloads, ['AI_WANT:' + abaya.id]);
  assert.ok(added.every((m) => m.sender_type === 'bot'));
  assert.ok(!db.getConversation('tt_biz1_conv1').ai_paused_until);
});

test('an account whose messages cannot arrive is shown as needing attention', async () => {
  webhookFails = true;
  const to = new URL((await app('/api/tiktok/connect')).headers.get('location'));
  assert.equal((await app('/api/tiktok/callback?code=abc&state=' + to.searchParams.get('state'))).status, 502);
  webhookFails = false;
  assert.equal((await (await app('/api/tiktok')).json()).accounts[0].problem, 'webhook');
});

test('only a refusal asks to connect again, and a good renewal takes that back', async () => {
  const { sendTiktokText } = await import('../src/tiktok.js');
  const problem = () => db.getTiktokAccount('biz1').problem;
  const stale = () => db.saveTiktokAccount({ id: 'biz1', expires_at: new Date(0).toISOString() });
  db.saveTiktokAccount({ id: 'biz1', refresh_token: 'rt2', problem: '' }); stale();
  refreshAnswer = { code: 50000, message: 'internal error' };
  await assert.rejects(sendTiktokText('biz1', 'conv1', 'x'));
  assert.equal(problem(), '');
  refreshAnswer = { code: 40002, message: 'refresh token expired' };
  await assert.rejects(sendTiktokText('biz1', 'conv1', 'x'));
  assert.equal(problem(), 'login');
  refreshAnswer = null;
  await sendTiktokText('biz1', 'conv1', 'x');
  assert.equal(problem(), '');
});
