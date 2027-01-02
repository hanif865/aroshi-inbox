// Links customers send. Only Facebook's own pages are opened (see fetchFacebookPage), without
// cookies or keys, and only the public name, text and picture at the top of the page are read.
// Nothing on the page is run. Every other address is left alone: staff see a warning.
//   { state: 'unknown', host }                                   not Facebook, never opened
//   { state: 'closed', host }                                    Facebook, but only for who is logged in
//   { state: 'open', host, title, about, home, ours, lookalike, image }
//     home: a page or profile, not a post; lookalike: has the shop's name but is not known to be its page
import { fetchFacebookPage } from './security.js';

const LINK_RE = /(?:https?:\/\/|\bwww\.|(?<![\w.@/-])(?:(?:m|web)\.)?(?:facebook|fb)\.(?:com|watch)\/)[^\s<>"']*/giu;
const MAX_LINKS = 2;

const bare = (s) => s.replace(/[)\]}.,;:!?।]+$/u, '');
export const linksIn = (text) => [...new Set((String(text || '').match(LINK_RE) || []).map(bare))].slice(0, MAX_LINKS);
export const withoutLinks = (text) => String(text || '').replace(LINK_RE, '[লিংক]');

const NAMED = { amp: '&', quot: '"', lt: '<', gt: '>', apos: "'" };
const point = (n) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '');
const plain = (s) => s
  .replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(\w+));/gi, (all, hex, dec, name) => (hex ? point(parseInt(hex, 16)) : dec ? point(Number(dec)) : NAMED[name] ?? all));
const metaOf = (html, key) => plain((new RegExp(`<meta property="og:${key}" content="([^"]*)"`).exec(html) || ['', ''])[1]);
// A stranger's words: kept short, and without the brackets and quotes our own notes are made of.
const words = (s, max) => s.replace(/[[\]"“”\p{Cc}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

const WALL_RE = /^(?:log ?in|facebook$|error$|content not found|page not found)/i;
const NOT_A_NAME = new Set(['watch', 'reel', 'reels', 'photo', 'photo.php', 'story.php', 'permalink.php', 'groups', 'events', 'marketplace', 'share', 'hashtag', 'search', 'video.php']);
const segments = (url) => { try { return new URL(url).pathname.toLowerCase().split('/').filter(Boolean); } catch { return []; } };

// The name a page goes by in its own address. Facebook sends the page's number there.
const addresses = new Map(); // page id -> name
async function addressOf(page) {
  if (!addresses.has(page.id)) {
    const got = await fetchFacebookPage('https://www.facebook.com/' + encodeURIComponent(page.id)).catch(() => null);
    const [name] = segments(got ? got.url : '');
    if (!name) return String(page.id);
    addresses.set(page.id, name);
  }
  return addresses.get(page.id);
}
const sameName = (a, b) => !!a && a.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') === String(b || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export async function readLink(raw, page) {
  let got;
  try { got = await fetchFacebookPage(raw); } catch (e) {
    return e.foreign ? { state: 'unknown', host: e.host } : { state: 'closed', host: 'facebook.com' };
  }
  const title = words(metaOf(got.html, 'title'), 150);
  if (!title || WALL_RE.test(title)) return { state: 'closed', host: 'facebook.com' };
  const [owner = '', ...rest] = segments(metaOf(got.html, 'url') || got.url);
  const home = owner === 'profile.php' || (!!owner && !rest.length && !NOT_A_NAME.has(owner));
  // By its address, never by its name: anyone can open a page with the shop's name.
  const ours = !!owner && !NOT_A_NAME.has(owner) && [await addressOf(page), String(page.id)].includes(owner);
  return { state: 'open', host: 'facebook.com', title, about: words(metaOf(got.html, 'description'), 400), home, ours, lookalike: !ours && sameName(title, page.name), image: metaOf(got.html, 'image') };
}
