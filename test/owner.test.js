// Starting without a super admin password, and with the name already taken.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aroshi-own-'));
const start = (file, superPassword, code) => {
  const env = { ...process.env, DB_PATH: path.join(dir, file), ADMIN_PASSWORD: 'owner password', SUPER_ADMIN_PASSWORD: superPassword };
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const a = await import('./src/accounts.js'); const db = await import('./src/db.js'); ${code}; process.exit()`], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').at(-1));
};
const WHO = `console.log(JSON.stringify(db.listUsers().map((u) => [u.username, u.role])))`;

test('without a password in .env there is no super admin', () => {
  assert.deepEqual(start('none.db', '', WHO), [['admin', 'admin']]);
});

test('a staff member who already has the name keeps it, and the app still starts', () => {
  start('taken.db', '', `await a.createAccount({ username: 'superadmin', name: 'Rima', role: 'staff', password: 'staff password' }); console.log('{}')`);
  const users = start('taken.db', 'super password', WHO);
  assert.deepEqual(users.filter((u) => u[1] === 'super'), [['superadmin2', 'super']]);
  assert.ok(users.some((u) => u[0] === 'superadmin' && u[1] === 'staff'));
});

test('a new password in .env replaces the old one, a restart does not', () => {
  const canEnter = (p) => `console.log(JSON.stringify(!!await a.signIn('superadmin', '${p}')))`;
  assert.equal(start('again.db', 'first password', canEnter('first password')), true);
  assert.equal(start('again.db', 'first password', `await a.changePassword(db.getSuper().id, 'chosen in the app'); ${canEnter('chosen in the app')}`), true);
  assert.equal(start('again.db', 'first password', canEnter('chosen in the app')), true);
  assert.equal(start('again.db', 'second password', canEnter('chosen in the app')), false);
  assert.equal(start('again.db', 'second password', canEnter('second password')), true);
});
