// Loads the list of Facebook pages this inbox serves.
// Priority: pages.json file  ->  PAGES env (JSON)  ->  single PAGE_ID/PAGE_ACCESS_TOKEN.
import fs from 'node:fs';
import path from 'node:path';

function loadPages() {
  const file = process.env.PAGES_FILE || path.join(process.cwd(), 'pages.json');
  let pages = [];
  try {
    if (fs.existsSync(file)) {
      pages = JSON.parse(fs.readFileSync(file, 'utf8'));
    } else if (process.env.PAGES) {
      pages = JSON.parse(process.env.PAGES);
    }
  } catch (e) {
    console.error('[config] pages কনফিগ পার্স করা যায়নি:', e.message);
  }

  // Fallback: single page from the old-style env vars.
  if ((!Array.isArray(pages) || !pages.length) && process.env.PAGE_ID && process.env.PAGE_ACCESS_TOKEN) {
    pages = [{
      id: process.env.PAGE_ID,
      name: process.env.PAGE_NAME || process.env.PAGE_ID,
      token: process.env.PAGE_ACCESS_TOKEN,
    }];
  }

  return (Array.isArray(pages) ? pages : [])
    .filter((p) => p && p.id && p.token)
    .map((p) => ({ id: String(p.id), name: p.name || String(p.id), token: String(p.token) }));
}

const PAGES = loadPages();
const BY_ID = new Map(PAGES.map((p) => [p.id, p]));

export function getPages() {
  return PAGES;
}
// Safe version for the browser — no tokens.
export function getPagesPublic() {
  return PAGES.map((p) => ({ id: p.id, name: p.name }));
}
export function getPage(id) {
  return BY_ID.get(String(id));
}

export const GRAPH_VERSION = process.env.GRAPH_VERSION || 'v24.0';
