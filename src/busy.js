// Work that must not be cut off when the server stops: replies, orders, follow-ups and
// whatever staff are sending.
let running = 0;
let stopping = false;

export async function whileBusy(work) {
  running++;
  try { return await work(); } finally { running--; }
}
export const isBusy = () => running > 0;
export const isStopping = () => stopping;
export const startStopping = () => { stopping = true; };

// Every change made through the app counts until its answer is out.
export function countRequests(req, res, next) {
  if (req.method !== 'GET') whileBusy(() => new Promise((done) => res.once('close', done)));
  next();
}
