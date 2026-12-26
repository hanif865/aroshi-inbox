// A copy of the database every day, next to it in data/backups. The last seven are kept.
import fs from 'node:fs';
import path from 'node:path';
import { DB_PATH, copyDatabase } from './db.js';

const DIR = path.join(path.dirname(DB_PATH), 'backups');
const KEEP = 7;
const OURS = /^inbox-\d{4}-\d{2}-\d{2}\.db$/;

function clearHalfCopies() {
  for (const f of fs.readdirSync(DIR).filter((name) => /^inbox-.*\.db\.part/.test(name))) fs.rmSync(path.join(DIR, f), { force: true });
}

// Returns the new file, or null when today's copy is already there.
export async function backupToday() {
  const file = path.join(DIR, `inbox-${new Date().toISOString().slice(0, 10)}.db`);
  if (fs.existsSync(file)) return null;
  fs.mkdirSync(DIR, { recursive: true });
  clearHalfCopies(); // left by a stop in the middle, each as big as the database
  // The disk is shared with other sites: never fill it up.
  const { bavail, bsize } = fs.statfsSync(DIR);
  const size = fs.statSync(DB_PATH).size;
  if (bavail * bsize < size * 3 + 500 * 1024 * 1024) throw new Error('ডিস্কে জায়গা কম, ব্যাকআপ রাখা হয়নি');
  try { await copyDatabase(file + '.part'); } catch (e) { clearHalfCopies(); throw e; }
  fs.renameSync(file + '.part', file); // a half-made copy never looks finished
  for (const old of fs.readdirSync(DIR).filter((f) => OURS.test(f)).sort().slice(0, -KEEP)) fs.unlinkSync(path.join(DIR, old));
  return file;
}

export function startBackups() {
  const run = () => backupToday().then((f) => f && console.log('[backup]', path.basename(f)), (e) => console.error('[backup]', e.message));
  setTimeout(run, 60_000).unref();
  setInterval(run, 3600_000).unref();
}
