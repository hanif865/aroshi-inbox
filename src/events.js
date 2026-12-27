// Lightweight Server-Sent Events (SSE) broadcaster (zero external dependencies).
const clients = new Map(); // response -> id of the account that is watching

export function registerSseClient(req, res) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  // Disable Nginx / reverse-proxy response buffering so events arrive immediately
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  res.write(`event: connected\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);
  clients.set(res, req.user && req.user.id);

  const heartbeat = setInterval(() => {
    try {
      res.write(`: ping ${Date.now()}\n\n`);
    } catch {
      cleanup();
    }
  }, 25000);

  const cleanup = () => {
    clearInterval(heartbeat);
    clients.delete(res);
  };

  req.on('close', cleanup);
  req.on('error', cleanup);
}

export function broadcast(event, data = {}) {
  if (!clients.size) return;
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients.keys()) {
    try {
      res.write(payload);
    } catch {
      clients.delete(res);
    }
  }
}

// Ends the live updates of an account whose sessions were closed.
export function dropClients(userId) {
  for (const [res, id] of clients) if (id === userId) res.end();
}
