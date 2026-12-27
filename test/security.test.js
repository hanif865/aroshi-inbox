// What an outsider (or a customer) could try against the running server.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aroshi-sec-'));
process.env.DB_PATH = path.join(dir, 'inbox.db');
process.env.PORT = '0';
process.env.POLLER_ENABLED = 'false';
process.env.ADMIN_PASSWORD = 'correct horse';
delete process.env.SESSION_SECRET;

const realFetch = globalThis.fetch;
const remote = [];            // addresses the server itself asked for
let answer = () => new Response('x');
globalThis.fetch = async (url, opt) => {
  if (String(url).startsWith('http://127.0.0.1')) return realFetch(url, opt);
  remote.push(String(url));
  return answer(String(url));
};

const { server } = await import('../src/server.js');
const db = await import('../src/db.js');
let base; let cookie;
const get = (p, headers = {}) => realFetch(base + p, { headers: { cookie, ...headers }, redirect: 'manual' });
const login = (password, ip = '10.0.0.1', extra = {}) => realFetch(base + '/api/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip, ...extra }, body: JSON.stringify({ username: 'admin', password }),
});

before(async () => {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
  const res = await login('correct horse');
  cookie = res.headers.get('set-cookie').split(';')[0];
});
after(() => setTimeout(() => process.exit(), 50));

test('a forged cookie signed with the published default secret is refused', async () => {
  const crypto = await import('node:crypto');
  const issued = String(Date.now());
  const sig = crypto.createHmac('sha256', 'dev-secret-change-me').update(issued).digest('base64url');
  assert.equal((await get('/api/conversations', { cookie: `sess=${issued}.${sig}` })).status, 401);
  assert.equal((await get('/api/conversations')).status, 200);
});

test('password guessing is stopped, without locking out everyone else', async () => {
  for (let i = 0; i < 10; i++) assert.equal((await login('guess' + i, '10.0.0.9')).status, 401);
  assert.equal((await login('correct horse', '10.0.0.9')).status, 429);
  assert.equal((await login('correct horse', '10.0.0.10')).status, 200);
});

test('the login cookie is https-only when the site is served over https', async () => {
  assert.match((await login('correct horse', '10.0.0.11', { 'X-Forwarded-Proto': 'https' })).headers.get('set-cookie'), /Secure/);
});

test('the media proxy only fetches from known media hosts', async () => {
  for (const u of ['http://169.254.169.254/latest/meta-data', 'https://evil.example/x.png', 'https://fbcdn.net.evil.example/x.png', 'file:///etc/passwd', 'http://scontent.fbcdn.net/x.png']) {
    remote.length = 0;
    assert.equal((await get('/api/media?u=' + encodeURIComponent(u))).status, 502, u);
    assert.deepEqual(remote, [], u);
  }
});

test('the media proxy does not follow a redirect to another host', async () => {
  remote.length = 0;
  answer = (u) => (u.includes('fbsbx') ? new Response(null, { status: 302, headers: { location: 'http://127.0.0.2/admin' } }) : new Response('secret'));
  assert.equal((await get('/api/media?u=' + encodeURIComponent('https://lookaside.fbsbx.com/a'))).status, 502);
  assert.equal(remote.length, 1);
});

test('the media proxy never hands back a page that could run scripts', async () => {
  answer = () => new Response('<script>1</script>', { headers: { 'content-type': 'text/html' } });
  const res = await get('/api/media?u=' + encodeURIComponent('https://scontent.fbcdn.net/x'));
  assert.equal(res.headers.get('content-type'), 'application/octet-stream');
  assert.match(res.headers.get('content-disposition'), /attachment/);
  answer = () => new Response('img', { headers: { 'content-type': 'image/jpeg' } });
  const ok = await get('/api/media?u=' + encodeURIComponent('https://scontent.fbcdn.net/x'));
  assert.equal(ok.headers.get('content-type'), 'image/jpeg');
  assert.equal(ok.headers.get('content-disposition'), null);
});

test('a file a customer sent is downloaded, not opened as a page', async () => {
  const up = path.join(dir, 'uploads');
  fs.writeFileSync(path.join(up, 'wa_1.html'), '<script>1</script>');
  fs.writeFileSync(path.join(up, 'wa_1.svg'), '<svg onload="1"/>');
  fs.writeFileSync(path.join(up, 'wa_1.jpg'), 'x');
  for (const f of ['wa_1.html', 'wa_1.svg']) {
    const res = await get('/api/uploads/' + f);
    assert.match(res.headers.get('content-disposition') || '', /attachment/, f);
    assert.equal(res.headers.get('content-type'), 'application/octet-stream', f);
  }
  const jpg = await get('/api/uploads/wa_1.jpg');
  assert.equal(jpg.headers.get('content-type'), 'image/jpeg');
  assert.equal(jpg.headers.get('content-disposition'), null);
});

test('pages carry protective headers', async () => {
  const res = await get('/');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.match(res.headers.get('content-security-policy'), /script-src 'self'(;|$)/);
  assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(res.headers.get('x-powered-by'), null);
  assert.doesNotMatch(await res.text(), /<script(?![^>]*\bsrc=)/, 'inline scripts would be blocked');
});

test('a name cannot turn into a spreadsheet formula in the CSV', async () => {
  db.upsertConversation({ id: 'csv', page_id: 'p', customer_id: 'u', customer_name: '=HYPERLINK("http://evil")' });
  db.upsertLead({ conversation_id: 'csv', page_id: 'p', customer_id: 'u', customer_name: '=HYPERLINK("http://evil")' });
  assert.match(await (await get('/api/leads.csv')).text(), /"'=HYPERLINK/);
});

test('a broken request gets a short JSON error, not a stack trace', async () => {
  const res = await realFetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad' });
  assert.equal(res.status, 400);
  assert.doesNotMatch(await res.text(), /node_modules|at /);
  const id = db.getLeadByConversation('csv').id;
  const bad = await realFetch(base + '/api/leads/' + id, { method: 'PATCH', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ note: { a: 1 }, status: 'hacked' }) });
  assert.equal(bad.status, 400);
  assert.equal(db.getLeadById(id).status, 'new');
});

test('the health check says whether the database answers, and nothing else', async () => {
  const res = await realFetch(base + '/healthz');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
});

test('only our own proxy is believed about who is calling', async () => {
  const { app } = await import('../src/server.js');
  const trusts = app.get('trust proxy fn');
  assert.ok(trusts('172.18.0.1', 0));
  assert.ok(!trusts('8.8.8.8', 0));
});

test('an unset or published admin password is explained, not called wrong', async () => {
  const run = (env) => new Promise((done) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', `
      const { server } = await import('./src/server.js');
      if (!server.listening) await new Promise((r) => server.once('listening', r));
      const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"password":"x"}' });
      console.log('RESULT ' + res.status + ' ' + (await res.json()).error); process.exit();`],
    { env: { ...process.env, DB_PATH: path.join(dir, 'other.db'), PORT: '0', ...env } });
    let out = ''; child.stdout.on('data', (d) => { out += d; }); child.on('close', () => done(/RESULT (.*)/.exec(out)?.[1] || out));
  });
  assert.match(await run({ ADMIN_PASSWORD: '' }), /^503 .*ADMIN_PASSWORD/);
});

test('a downloaded file keeps its name', async () => {
  answer = () => new Response('%PDF', { headers: { 'content-type': 'application/pdf' } });
  const res = await get('/api/media?name=' + encodeURIComponent('রসিদ "1".pdf') + '&u=' + encodeURIComponent('https://scontent.fbcdn.net/file.pdf'));
  assert.match(res.headers.get('content-disposition'), /^attachment; filename\*=UTF-8''%E0.*\.pdf$/);
});
