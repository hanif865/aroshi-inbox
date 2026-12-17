// Aroshi Inbox — WhatsApp/Messenger-grade frontend (vanilla JS, zero build step).
const $ = (s) => document.querySelector(s);
const el = (t, cls, txt) => {
  const e = document.createElement(t);
  if (cls) e.className = cls;
  if (txt != null) e.textContent = txt;
  return e;
};

const SVG = {
  back: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5"/><path d="m12 19-7-7 7-7"/></svg>`,
  send: `<svg viewBox="0 0 24 24" width="19" height="19" fill="currentColor"><path d="M2.01 21 23 12 2.01 3 2 10l15 2-15 2z"/></svg>`,
  down: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>`,
  refresh: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>`,
  info: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`,
  ticks: `<svg viewBox="0 0 18 14" width="15" height="11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M1.5 7.5 5 11l7-8.5"/><path d="M7.5 11l7-8.5"/></svg>`,
  soundOn: `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`,
  soundOff: `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`,
  close: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>`,
};

const STATUSES = [
  ['new', 'নতুন'],
  ['contacted', 'কল করা হয়েছে'],
  ['confirmed', 'কনফার্মড'],
  ['done', 'সম্পন্ন'],
  ['cancelled', 'বাতিল'],
];
const STATUS_LABELS = Object.fromEntries(STATUSES);

const state = {
  activeTab: 'inbox',
  activeConv: null,
  conversations: [],
  prevConvMap: null,
  lastConvSig: '',
  searchQuery: '',
  convFilter: 'all', // 'all' | 'unread' | 'phone'
  threadTimer: null,
  listTimer: null,
  pages: [],
  pageMap: {},
  pageFilter: 'all',
  // Active thread incremental render state
  threadMsgs: [],
  renderedMids: new Set(),
  pinnedToBottom: true,
  pendingNewCount: 0,
  liveUnreadDividerShown: false,
  drawerOpen: false,
  drafts: {},
  soundEnabled: localStorage.getItem('aroshi_sound') !== '0',
  audioCtx: null,
};

function pageName(id) { return state.pageMap[id] || id || ''; }

const AV_COLORS = ['#00a884', '#0284c7', '#7c3aed', '#d97706', '#db2777', '#059669', '#2563eb', '#dc2626', '#ea580c', '#0891b2'];
function avatarEl(name, size) {
  const n = (name || '?').trim();
  const parts = n.split(/\s+/).filter(Boolean);
  let ini = ((parts[0] ? parts[0][0] : '') + (parts[1] ? parts[1][0] : '')) || '?';
  ini = ini.toUpperCase();
  let h = 0;
  for (let i = 0; i < n.length; i++) h = (h * 31 + n.charCodeAt(i)) >>> 0;
  const cls = 'avatar' + (size === 'sm' ? ' sm' : size === 'lg' ? ' lg' : '');
  const a = el('div', cls, ini);
  a.style.background = AV_COLORS[h % AV_COLORS.length];
  return a;
}

async function api(path, opts) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  if (res.status === 401) { showLogin(); throw new Error('unauthorized'); }
  return res;
}

// ---------- sound & notifications ----------
function updateSoundButton() {
  const btn = $('#soundToggle');
  if (!btn) return;
  btn.innerHTML = state.soundEnabled ? SVG.soundOn : SVG.soundOff;
  btn.classList.toggle('active', state.soundEnabled);
  btn.classList.toggle('muted-state', !state.soundEnabled);
  btn.title = state.soundEnabled ? 'সাউন্ড চালু আছে (বন্ধ করতে ক্লিক করুন)' : 'সাউন্ড বন্ধ আছে (চালু করতে ক্লিক করুন)';
}

function playNotifySound() {
  if (!state.soundEnabled) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!state.audioCtx) state.audioCtx = new AudioCtx();
    const ctx = state.audioCtx;
    if (ctx.state === 'suspended') ctx.resume();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.exponentialRampToValueAtTime(880, now + 0.08);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.11, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.24);
  } catch {}
}

$('#soundToggle').addEventListener('click', () => {
  state.soundEnabled = !state.soundEnabled;
  localStorage.setItem('aroshi_sound', state.soundEnabled ? '1' : '0');
  updateSoundButton();
  if (state.soundEnabled) playNotifySound();
});
updateSoundButton();

function showToast(conv) {
  const stack = $('#toastStack');
  if (!stack) return;
  const t = el('div', 'toast');
  t.appendChild(avatarEl(conv.customer_name, 'sm'));
  const body = el('div', 'toast-body');
  body.appendChild(el('div', 'toast-title', conv.customer_name || 'নতুন মেসেজ'));
  body.appendChild(el('div', 'toast-msg', conv.last_message_text || 'নতুন মেসেজ এসেছে'));
  t.appendChild(body);
  t.addEventListener('click', () => {
    t.remove();
    switchTab('inbox');
    openThread(conv.id);
  });
  stack.appendChild(t);
  while (stack.children.length > 3) stack.firstChild.remove();
  setTimeout(() => { if (t.parentNode) t.remove(); }, 5500);
}

// ---------- time helpers ----------
function dateKey(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return '';
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function fmtDateLabel(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const now = new Date();
  const todayKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  const yestKey = `${yest.getFullYear()}-${yest.getMonth()}-${yest.getDate()}`;
  const k = dateKey(iso);
  if (k === todayKey) return 'আজ';
  if (k === yestKey) return 'গতকাল';
  return d.toLocaleDateString('bn-BD', { day: 'numeric', month: 'long', year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined });
}

function fmtClock(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return '';
  return d.toLocaleTimeString('bn-BD', { hour: 'numeric', minute: '2-digit' });
}

function fmtListTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const now = new Date();
  const todayKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  const yestKey = `${yest.getFullYear()}-${yest.getMonth()}-${yest.getDate()}`;
  const k = dateKey(iso);
  if (k === todayKey) return fmtClock(iso);
  if (k === yestKey) return 'গতকাল';
  return d.toLocaleDateString('bn-BD', { day: 'numeric', month: 'short' });
}

function toBnDigits(n) {
  const bn = '০১২৩৪৫৬৭৮৯';
  return String(n).replace(/\d/g, (d) => bn[Number(d)]);
}

// ---------- auth ----------
function showLogin() {
  clearInterval(state.listTimer);
  clearInterval(state.threadTimer);
  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
}

async function showApp() {
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  await loadPages();
  startInbox();
}

async function loadPages() {
  try {
    const res = await api('/api/pages');
    state.pages = await res.json();
  } catch { state.pages = []; }
  state.pageMap = {};
  for (const p of state.pages) state.pageMap[p.id] = p.name;
  const sel = $('#pageFilter');
  sel.innerHTML = '';
  const all = el('option', null, state.pages.length > 1 ? 'সব পেজ' : 'পেজ');
  all.value = 'all';
  sel.appendChild(all);
  for (const p of state.pages) {
    const o = el('option', null, p.name);
    o.value = p.id;
    sel.appendChild(o);
  }
  sel.value = state.pageFilter;
  sel.style.display = state.pages.length > 1 ? '' : 'none';
}

$('#pageFilter').addEventListener('change', () => {
  state.pageFilter = $('#pageFilter').value;
  state.lastConvSig = '';
  loadConversations();
  if (state.activeTab === 'orders') loadLeads();
});

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#loginErr').textContent = '';
  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: $('#pw').value }),
  });
  if (res.ok) { await showApp(); loadOrdersSilently(); }
  else { const d = await res.json().catch(() => ({})); $('#loginErr').textContent = d.error || 'লগইন ব্যর্থ'; }
});

$('#logout').addEventListener('click', async () => {
  await fetch('/api/logout', { method: 'POST' });
  location.reload();
});

// ---------- tabs ----------
function switchTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  $('#tab-inbox').classList.toggle('hidden', tab !== 'inbox');
  $('#tab-orders').classList.toggle('hidden', tab !== 'orders');
  $('#tab-pages').classList.toggle('hidden', tab !== 'pages');
  if (tab === 'orders') loadLeads();
  if (tab === 'pages') loadPagesAdmin();
}

document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

// ---------- lightbox ----------
function openLightbox(src) {
  const lb = $('#lightbox');
  $('#lightboxImg').src = src;
  $('#lightboxDownload').href = src;
  lb.classList.remove('hidden');
}
function closeLightbox() {
  $('#lightbox').classList.add('hidden');
  $('#lightboxImg').src = '';
}
$('#lightboxClose').addEventListener('click', closeLightbox);
$('#lightbox').addEventListener('click', (e) => {
  if (e.target === $('#lightbox')) closeLightbox();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#lightbox').classList.contains('hidden')) closeLightbox();
});

// ---------- pages / settings ----------
function resetPageForm() {
  $('#pageFormTitle').textContent = 'নতুন পেজ যোগ করুন';
  $('#pf-id').value = ''; $('#pf-id').disabled = false;
  $('#pf-name').value = '';
  $('#pf-token').value = ''; $('#pf-token').placeholder = 'EAA… টোকেন পেস্ট করুন';
  $('#pf-tokenHint').textContent = '';
  $('#pf-active').checked = true;
  $('#pf-cancel').classList.add('hidden');
  $('#pageFormErr').textContent = '';
}
$('#pf-cancel').addEventListener('click', resetPageForm);

async function loadPagesAdmin() {
  let rows = [];
  try { const res = await api('/api/pages/all'); rows = await res.json(); } catch { return; }
  const tb = $('#pageRows');
  tb.innerHTML = '';
  if (!rows.length) {
    const tr = el('tr');
    const td = el('td', 'muted', 'এখনো কোনো পেজ যোগ করা হয়নি।');
    td.colSpan = 5; tr.appendChild(td); tb.appendChild(tr);
    return;
  }
  for (const p of rows) tb.appendChild(pageRow(p));
}

function pageRow(p) {
  const tr = el('tr');
  tr.appendChild(el('td', null, p.name || ''));
  tr.appendChild(el('td', 'mono', p.id));
  tr.appendChild(el('td', 'mono', p.has_token ? p.token_hint : '— নেই —'));
  tr.appendChild(el('td', null, p.active ? '✅' : '⛔'));
  const tdAct = el('td', 'save-cell');
  const edit = el('button', 'ghost', 'এডিট');
  edit.addEventListener('click', () => {
    $('#pageFormTitle').textContent = 'পেজ এডিট করুন';
    $('#pf-id').value = p.id; $('#pf-id').disabled = true;
    $('#pf-name').value = p.name || '';
    $('#pf-token').value = '';
    $('#pf-token').placeholder = p.has_token ? 'টোকেন আছে — বদলাতে নতুন টোকেন দিন' : 'নতুন টোকেন দিন';
    $('#pf-tokenHint').textContent = p.has_token ? ('বর্তমান: ' + p.token_hint) : '';
    $('#pf-active').checked = !!p.active;
    $('#pf-cancel').classList.remove('hidden');
    $('#pageFormErr').textContent = '';
  });
  const del = el('button', 'ghost danger', 'ডিলিট');
  del.addEventListener('click', async () => {
    if (!confirm(`"${p.name || p.id}" পেজটি মুছে ফেলবেন? (এই পেজের মেসেজ টানা বন্ধ হবে)`)) return;
    try { await api('/api/pages/' + encodeURIComponent(p.id), { method: 'DELETE' }); } catch {}
    resetPageForm(); await loadPagesAdmin(); await loadPages();
  });
  tdAct.appendChild(edit); tdAct.appendChild(del);
  tr.appendChild(tdAct);
  return tr;
}

$('#pageForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#pageFormErr').textContent = '';
  const body = {
    id: $('#pf-id').value.trim(),
    name: $('#pf-name').value.trim(),
    token: $('#pf-token').value.trim(),
    active: $('#pf-active').checked,
  };
  if (!body.id) { $('#pageFormErr').textContent = 'পেজ আইডি দরকার'; return; }
  const btn = $('#pf-save'); btn.disabled = true;
  try {
    const res = await api('/api/pages', { method: 'POST', body: JSON.stringify(body) });
    if (!res.ok) { const d = await res.json().catch(() => ({})); $('#pageFormErr').textContent = d.error || 'সেভ ব্যর্থ'; return; }
    resetPageForm();
    await loadPagesAdmin();
    await loadPages();
  } finally { btn.disabled = false; }
});

// ---------- inbox search & filter ----------
const searchInput = $('#convSearch');
const searchClear = $('#convSearchClear');

searchInput.addEventListener('input', () => {
  state.searchQuery = searchInput.value.trim().toLowerCase();
  searchClear.classList.toggle('hidden', !state.searchQuery);
  state.lastConvSig = '';
  renderConvList();
});

searchClear.addEventListener('click', () => {
  searchInput.value = '';
  state.searchQuery = '';
  searchClear.classList.add('hidden');
  state.lastConvSig = '';
  renderConvList();
  searchInput.focus();
});

$('#convFilters').addEventListener('click', (e) => {
  const btn = e.target.closest('.chip');
  if (!btn) return;
  state.convFilter = btn.dataset.filter;
  document.querySelectorAll('#convFilters .chip').forEach((c) => c.classList.toggle('active', c === btn));
  state.lastConvSig = '';
  renderConvList();
});

// ---------- inbox conversations ----------
function startInbox() {
  loadConversations();
  clearInterval(state.listTimer);
  state.listTimer = setInterval(loadConversations, 5000);
}

function updateUnreadIndicators(list) {
  let unreadConvs = 0;
  let totalUnread = 0;
  for (const c of list) {
    if (c.unread > 0) {
      unreadConvs++;
      totalUnread += Number(c.unread) || 0;
    }
  }
  const tabBadge = $('#inboxUnreadBadge');
  const chipBadge = $('#chipUnreadCount');
  if (tabBadge) {
    tabBadge.textContent = toBnDigits(totalUnread);
    tabBadge.classList.toggle('hidden', totalUnread === 0);
  }
  if (chipBadge) {
    chipBadge.textContent = toBnDigits(unreadConvs);
    chipBadge.classList.toggle('hidden', unreadConvs === 0);
  }
  document.title = totalUnread > 0
    ? `(${toBnDigits(totalUnread)}) Aroshi ইনবক্স`
    : 'Aroshi Shop — ইনবক্স';
}

async function loadConversations() {
  try {
    const res = await api('/api/conversations?page=' + encodeURIComponent(state.pageFilter));
    const list = await res.json();

    // Detect brand new incoming messages since last poll
    if (state.prevConvMap) {
      let shouldBeep = false;
      for (const c of list) {
        const prev = state.prevConvMap.get(c.id);
        const gotNewIncoming =
          (!prev && c.unread > 0) ||
          (prev && c.unread > prev.unread) ||
          (prev && c.last_message_at && prev.last_message_at &&
            c.last_message_at > prev.last_message_at && !c.last_from_page);

        if (gotNewIncoming) {
          shouldBeep = true;
          const viewingThisChat = state.activeTab === 'inbox' && state.activeConv === c.id && !document.hidden;
          if (!viewingThisChat) showToast(c);
        }
      }
      if (shouldBeep) playNotifySound();
    }

    const nextMap = new Map();
    for (const c of list) {
      nextMap.set(c.id, {
        last_message_at: c.last_message_at,
        unread: c.unread || 0,
        last_from_page: c.last_from_page,
      });
    }
    state.prevConvMap = nextMap;
    state.conversations = list;

    updateUnreadIndicators(list);
    renderConvList();

    // Keep open thread header & drawer metadata fresh without touching messages/scroll
    if (state.activeConv) {
      const active = list.find((c) => c.id === state.activeConv);
      if (active) updateThreadHeader(active);
    }
  } catch {}
}

function getFilteredConversations() {
  const q = state.searchQuery;
  return state.conversations.filter((c) => {
    if (state.convFilter === 'unread' && !(c.unread > 0)) return false;
    if (state.convFilter === 'phone' && !c.lead_phone) return false;
    if (q) {
      const hay = [
        c.customer_name,
        c.lead_phone,
        c.last_message_text,
        pageName(c.page_id),
      ].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderConvList() {
  const box = $('#convList');
  if (!box) return;
  const items = getFilteredConversations();

  const sig = JSON.stringify([
    state.activeConv,
    state.pageFilter,
    state.pages.length,
    items.map((c) => [c.id, c.customer_name, c.last_message_at, c.last_message_text, c.last_from_page, c.unread, c.lead_phone, c.lead_status]),
  ]);
  if (sig === state.lastConvSig) return;
  state.lastConvSig = sig;

  const prevScroll = box.scrollTop;
  const frag = document.createDocumentFragment();

  if (!items.length) {
    const msg = state.searchQuery
      ? 'খোঁজার সাথে কোনো কথোপকথন মেলেনি।'
      : state.convFilter === 'unread'
        ? 'কোনো অপঠিত মেসেজ নেই।'
        : state.convFilter === 'phone'
          ? 'ফোন নম্বরসহ কোনো কথোপকথন নেই।'
          : 'এখনো কোনো কথোপকথন নেই।';
    frag.appendChild(el('div', 'conv-empty', msg));
  } else {
    for (const c of items) {
      const isUnread = (c.unread || 0) > 0;
      let cls = 'conv';
      if (c.id === state.activeConv) cls += ' active';
      if (isUnread) cls += ' has-unread';

      const d = el('div', cls);
      d.dataset.id = c.id;
      d.appendChild(avatarEl(c.customer_name));

      const main = el('div', 'conv-main');

      const row1 = el('div', 'row1');
      row1.appendChild(el('span', 'name', c.customer_name || 'Unknown'));
      row1.appendChild(el('span', 'time', fmtListTime(c.last_message_at)));
      main.appendChild(row1);

      const row2 = el('div', 'row2');
      const prev = el('div', 'prev');
      if (c.last_from_page) {
        const you = el('span', 'prev-you', '✓✓');
        prev.appendChild(you);
      }
      prev.appendChild(document.createTextNode(c.last_message_text || 'কোনো মেসেজ নেই'));
      row2.appendChild(prev);

      if (isUnread) {
        row2.appendChild(el('span', 'unread-dot-badge', toBnDigits(c.unread)));
      }
      main.appendChild(row2);

      const badges = el('div', 'badges');
      if (state.pages.length > 1 && state.pageFilter === 'all' && c.page_id) {
        badges.appendChild(el('span', 'pill page', pageName(c.page_id)));
      }
      if (c.lead_phone) {
        badges.appendChild(el('span', 'pill phone', '📞 ' + c.lead_phone));
      }
      if (c.lead_status && c.lead_status !== 'new') {
        badges.appendChild(el('span', 'pill status ' + c.lead_status, STATUS_LABELS[c.lead_status] || c.lead_status));
      }
      if (badges.children.length) main.appendChild(badges);

      d.appendChild(main);
      d.addEventListener('click', () => openThread(c.id));
      frag.appendChild(d);
    }
  }

  box.innerHTML = '';
  box.appendChild(frag);
  box.scrollTop = prevScroll;
}

// ---------- active thread & zero-jump message engine ----------
async function markRead(id) {
  if (!id) return;
  const conv = state.conversations.find((c) => c.id === id);
  if (conv && conv.unread > 0) {
    conv.unread = 0;
    if (state.prevConvMap && state.prevConvMap.has(id)) {
      state.prevConvMap.get(id).unread = 0;
    }
    state.lastConvSig = '';
    updateUnreadIndicators(state.conversations);
    renderConvList();
  }
  try {
    await api('/api/conversations/' + encodeURIComponent(id) + '/read', { method: 'POST' });
  } catch {}
}

async function openThread(id) {
  const switching = state.activeConv !== id;
  const conv = state.conversations.find((c) => c.id === id) || { id };
  const initialUnreadCount = conv.unread || 0;

  state.activeConv = id;
  state.lastConvSig = '';
  renderConvList();
  $('#inboxShell').classList.add('show-thread');

  if (switching || !$('#msgs')) {
    state.threadMsgs = [];
    state.renderedMids = new Set();
    state.pinnedToBottom = true;
    state.pendingNewCount = 0;
    state.liveUnreadDividerShown = false;
    buildThreadShell(conv);
  }

  if (state.drawerOpen) renderInfoDrawer(conv);

  await syncThreadMessages({ initial: true, initialUnreadCount });

  clearInterval(state.threadTimer);
  state.threadTimer = setInterval(() => {
    if (state.activeConv === id) syncThreadMessages({ initial: false });
  }, 4000);
}

function buildThreadShell(conv) {
  const thread = $('#thread');
  thread.innerHTML = '';

  // Header
  const head = el('div', 'thread-head');
  head.id = 'threadHead';

  const back = el('button', 'back-btn');
  back.type = 'button';
  back.title = 'তালিকায় ফিরে যান';
  back.innerHTML = SVG.back;
  back.addEventListener('click', () => {
    $('#inboxShell').classList.remove('show-thread');
    closeInfoDrawer();
  });
  head.appendChild(back);

  const identity = el('div', 'head-identity');
  identity.id = 'headIdentity';
  identity.title = 'কাস্টমার ও অর্ডার তথ্য দেখুন';
  identity.addEventListener('click', () => toggleInfoDrawer());
  head.appendChild(identity);

  head.appendChild(el('div', 'spacer'));

  const actions = el('div', 'head-actions');
  const bf = el('button', 'ghost');
  bf.type = 'button';
  bf.id = 'backfillBtn';
  bf.innerHTML = `${SVG.refresh}<span class="head-btn-label">পুরোনো মেসেজ</span>`;
  bf.title = 'ফেসবুক থেকে পুরোনো মেসেজ লোড করুন';
  bf.addEventListener('click', async () => {
    const id = state.activeConv;
    if (!id) return;
    bf.disabled = true;
    try {
      await api('/api/conversations/' + encodeURIComponent(id) + '/backfill', { method: 'POST' });
      if (state.activeConv === id) await syncThreadMessages({ initial: false });
    } finally { bf.disabled = false; }
  });

  const infoBtn = el('button', 'icon-btn');
  infoBtn.type = 'button';
  infoBtn.id = 'infoToggleBtn';
  infoBtn.title = 'কাস্টমার ও অর্ডার তথ্য';
  infoBtn.innerHTML = SVG.info;
  infoBtn.classList.toggle('active', state.drawerOpen);
  infoBtn.addEventListener('click', () => toggleInfoDrawer());

  actions.appendChild(bf);
  actions.appendChild(infoBtn);
  head.appendChild(actions);
  thread.appendChild(head);
  updateThreadHeader(conv);

  // Messages wrapper + scroll container + floating jump-to-bottom button
  const wrap = el('div', 'msgs-wrap');
  const box = el('div', 'msgs');
  box.id = 'msgs';
  box.appendChild(el('div', 'msgs-loading', 'মেসেজ লোড হচ্ছে...'));

  const scrollBtn = el('button', 'scroll-bottom-btn hidden');
  scrollBtn.type = 'button';
  scrollBtn.id = 'scrollBottomBtn';
  scrollBtn.title = 'নিচের নতুন মেসেজে যান';
  scrollBtn.addEventListener('click', () => {
    scrollThreadBottom(true);
    state.pendingNewCount = 0;
    state.pinnedToBottom = true;
    updateScrollBottomBtn();
    markRead(state.activeConv);
  });

  box.addEventListener('scroll', () => {
    const atBottom = isThreadAtBottom(65);
    state.pinnedToBottom = atBottom;
    if (atBottom) {
      if (state.pendingNewCount > 0) {
        state.pendingNewCount = 0;
        markRead(state.activeConv);
      }
      // Remove live divider once user scrolled down to read new messages
      if (state.liveUnreadDividerShown) {
        state.liveUnreadDividerShown = false;
      }
    }
    updateScrollBottomBtn();
  }, { passive: true });

  wrap.appendChild(box);
  wrap.appendChild(scrollBtn);
  thread.appendChild(wrap);

  // Composer (never destroyed during polling!)
  const comp = el('div', 'composer');
  const ta = el('textarea');
  ta.id = 'replyInput';
  ta.rows = 1;
  ta.placeholder = 'মেসেজ লিখুন... (Enter = পাঠান, Shift+Enter = নতুন লাইন)';
  ta.value = state.drafts[conv.id] || '';

  const sendBtn = el('button', 'send-btn');
  sendBtn.type = 'button';
  sendBtn.title = 'পাঠান';
  sendBtn.innerHTML = SVG.send;
  sendBtn.disabled = !ta.value.trim();

  const resizeTa = () => {
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 132) + 'px';
  };
  resizeTa();

  ta.addEventListener('input', () => {
    if (state.activeConv) state.drafts[state.activeConv] = ta.value;
    sendBtn.disabled = !ta.value.trim();
    resizeTa();
  });

  const doSend = async () => {
    const id = state.activeConv;
    const text = ta.value.trim();
    if (!id || !text) return;
    sendBtn.disabled = true;
    try {
      const res = await api('/api/conversations/' + encodeURIComponent(id) + '/send', {
        method: 'POST',
        body: JSON.stringify({ text }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        ta.value = '';
        state.drafts[id] = '';
        resizeTa();
        // Append sent message immediately without waiting for poll
        if (data.message && state.activeConv === id) {
          appendMessagesIncremental([data.message], { forceScrollBottom: true, animateNew: true });
        } else {
          await syncThreadMessages({ initial: false, forceScrollBottom: true });
        }
        loadConversations();
      } else {
        alert('পাঠানো যায়নি: ' + (data.error || 'অজানা ত্রুটি'));
      }
    } finally {
      sendBtn.disabled = !ta.value.trim();
      ta.focus();
    }
  };

  sendBtn.addEventListener('click', doSend);
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      doSend();
    }
  });

  comp.appendChild(ta);
  comp.appendChild(sendBtn);
  thread.appendChild(comp);
}

function updateThreadHeader(conv) {
  const identity = $('#headIdentity');
  if (!identity) return;
  identity.innerHTML = '';
  identity.appendChild(avatarEl(conv.customer_name, 'sm'));

  const meta = el('div', 'head-meta');
  meta.appendChild(el('div', 'h-name', conv.customer_name || 'Unknown'));

  const sub = el('div', 'h-sub');
  const parts = [];
  if (conv.page_id) parts.push(pageName(conv.page_id));
  if (parts.length) sub.appendChild(el('span', null, parts.join(' • ')));

  if (conv.lead_phone) {
    if (parts.length) sub.appendChild(el('span', null, '•'));
    const phBtn = el('button', 'h-phone-btn', '📞 ' + conv.lead_phone);
    phBtn.type = 'button';
    phBtn.title = 'ফোন নম্বর কপি করতে ক্লিক করুন';
    phBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (navigator.clipboard) {
        navigator.clipboard.writeText(conv.lead_phone).then(() => {
          const orig = phBtn.textContent;
          phBtn.textContent = '✓ কপি হয়েছে';
          setTimeout(() => { phBtn.textContent = orig; }, 1400);
        }).catch(() => {});
      }
    });
    sub.appendChild(phBtn);
  }
  if (conv.lead_status && conv.lead_status !== 'new') {
    sub.appendChild(el('span', 'pill status ' + conv.lead_status, STATUS_LABELS[conv.lead_status] || conv.lead_status));
  }
  meta.appendChild(sub);
  identity.appendChild(meta);
}

// ---------- rendering messages (zero-jump diffing) ----------
function mediaUrl(u) { return '/api/media?u=' + encodeURIComponent(u); }

function appendLinkifiedText(parent, text) {
  const urlRe = /(https?:\/\/[^\s<]+)/g;
  let lastIdx = 0;
  let match;
  while ((match = urlRe.exec(text)) !== null) {
    if (match.index > lastIdx) {
      parent.appendChild(document.createTextNode(text.slice(lastIdx, match.index)));
    }
    const a = el('a', null, match[0]);
    a.href = match[0];
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    parent.appendChild(a);
    lastIdx = urlRe.lastIndex;
  }
  if (lastIdx < text.length) {
    parent.appendChild(document.createTextNode(text.slice(lastIdx)));
  }
}

function attachmentNode(att) {
  const wrap = el('div', 'msg-media');
  const mime = (att.mime_type || '').toLowerCase();
  const url =
    (att.image_data && (att.image_data.url || att.image_data.preview_url)) ||
    (att.video_data && (att.video_data.url || att.video_data.preview_url)) ||
    att.file_url ||
    att.url;
  if (!url) {
    wrap.appendChild(el('span', 'muted', '[অ্যাটাচমেন্ট]'));
    return wrap;
  }
  const proxied = mediaUrl(url);
  if (mime.startsWith('image') || att.image_data) {
    const img = el('img', 'chat-img');
    img.src = proxied;
    img.loading = 'lazy';
    img.alt = 'ছবি';
    img.addEventListener('load', () => {
      if (state.pinnedToBottom) scrollThreadBottom(false);
    });
    img.addEventListener('click', () => openLightbox(proxied));
    wrap.appendChild(img);
  } else if (mime.startsWith('audio')) {
    const a = el('audio');
    a.controls = true;
    a.src = proxied;
    wrap.appendChild(a);
  } else if (mime.startsWith('video') || att.video_data) {
    const v = el('video');
    v.controls = true;
    v.src = proxied;
    wrap.appendChild(v);
  } else {
    const link = el('a', 'att-file', '📎 ' + (att.name || 'ফাইল ডাউনলোড'));
    link.href = proxied;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    wrap.appendChild(link);
  }
  return wrap;
}

function isSameGroup(prev, curr) {
  if (!prev || !curr) return false;
  if (Boolean(prev.from_page) !== Boolean(curr.from_page)) return false;
  if (dateKey(prev.created_time) !== dateKey(curr.created_time)) return false;
  const diffMs = Math.abs(new Date(curr.created_time) - new Date(prev.created_time));
  return diffMs < 3 * 60 * 1000; // within 3 minutes
}

function buildMessageRow(m, prevMsg, isNew) {
  const dir = m.from_page ? 'out' : 'in';
  const samePrev = isSameGroup(prevMsg, m);
  let cls = `msg-row ${dir}`;
  if (samePrev) cls += ' same-prev';
  if (isNew) cls += ' is-new';

  const row = el('div', cls);
  row.dataset.mid = m.mid;

  const bubble = el('div', 'msg');

  if (m.attachments && Array.isArray(m.attachments)) {
    for (const att of m.attachments) bubble.appendChild(attachmentNode(att));
  }
  if (m.text) {
    const txt = el('span', 'msg-text');
    appendLinkifiedText(txt, m.text);
    bubble.appendChild(txt);
  }

  const meta = el('div', 'msg-meta');
  meta.appendChild(el('span', null, fmtClock(m.created_time)));
  if (m.from_page) {
    const ticks = el('span', 'msg-ticks');
    ticks.innerHTML = SVG.ticks;
    meta.appendChild(ticks);
  }
  bubble.appendChild(meta);
  row.appendChild(bubble);
  return row;
}

function makeUnreadDivider(label) {
  const div = el('div', 'unread-divider');
  div.appendChild(el('span', null, label));
  return div;
}

function renderFullMessageList(msgs, initialUnreadCount) {
  const box = $('#msgs');
  if (!box) return;

  const frag = document.createDocumentFragment();
  if (!msgs.length) {
    frag.appendChild(el('div', 'msgs-empty', 'এই কথোপকথনে এখনো কোনো মেসেজ নেই।'));
  } else {
    // Locate where the unread divider should appear (before the last N incoming messages if unread > 0)
    let unreadStartIdx = -1;
    if (initialUnreadCount > 0) {
      let remaining = initialUnreadCount;
      for (let i = msgs.length - 1; i >= 0; i--) {
        if (!msgs[i].from_page) {
          unreadStartIdx = i;
          remaining--;
          if (remaining <= 0) break;
        }
      }
    }

    let lastDay = '';
    let prevMsg = null;
    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i];
      const dk = dateKey(m.created_time);
      if (dk && dk !== lastDay) {
        frag.appendChild(el('div', 'date-sep', fmtDateLabel(m.created_time)));
        lastDay = dk;
        prevMsg = null;
      }
      if (i === unreadStartIdx) {
        const label = initialUnreadCount > 1
          ? `${toBnDigits(initialUnreadCount)}টি নতুন মেসেজ`
          : 'নতুন মেসেজ';
        frag.appendChild(makeUnreadDivider(label));
        prevMsg = null;
      }
      frag.appendChild(buildMessageRow(m, prevMsg, false));
      prevMsg = m;
    }
  }

  box.innerHTML = '';
  box.appendChild(frag);
  state.threadMsgs = msgs.slice();
  state.renderedMids = new Set(msgs.map((m) => m.mid));
}

function appendMessagesIncremental(newMsgs, opts = {}) {
  const { forceScrollBottom = false, animateNew = true } = opts;
  const box = $('#msgs');
  if (!box || !newMsgs.length) return;

  const fresh = newMsgs.filter((m) => !state.renderedMids.has(m.mid));
  if (!fresh.length) return;

  const wasAtBottom = isThreadAtBottom(80);
  const emptyNote = box.querySelector('.msgs-empty, .msgs-loading');
  if (emptyNote) emptyNote.remove();

  let prevMsg = state.threadMsgs.length ? state.threadMsgs[state.threadMsgs.length - 1] : null;
  let lastDay = prevMsg ? dateKey(prevMsg.created_time) : '';

  const hasIncoming = fresh.some((m) => !m.from_page);
  const hasOutgoing = fresh.some((m) => m.from_page);
  let incomingAdded = 0;

  const frag = document.createDocumentFragment();
  for (const m of fresh) {
    const dk = dateKey(m.created_time);
    if (dk && dk !== lastDay) {
      frag.appendChild(el('div', 'date-sep', fmtDateLabel(m.created_time)));
      lastDay = dk;
      prevMsg = null;
    }
    // If user is scrolled up reading old messages and a new incoming message arrives, place a clear divider once
    if (!wasAtBottom && !forceScrollBottom && !m.from_page && !state.liveUnreadDividerShown) {
      frag.appendChild(makeUnreadDivider('নতুন মেসেজ'));
      state.liveUnreadDividerShown = true;
      prevMsg = null;
    }
    frag.appendChild(buildMessageRow(m, prevMsg, animateNew));
    prevMsg = m;
    state.threadMsgs.push(m);
    state.renderedMids.add(m.mid);
    if (!m.from_page) incomingAdded++;
  }

  box.appendChild(frag);

  if (forceScrollBottom || wasAtBottom || hasOutgoing) {
    scrollThreadBottom(!forceScrollBottom);
    state.pinnedToBottom = true;
    state.pendingNewCount = 0;
    updateScrollBottomBtn();
    if (hasIncoming && !document.hidden) markRead(state.activeConv);
  } else if (incomingAdded > 0) {
    // User is scrolled up — DO NOT touch scrollTop! Show floating new-message pill instead.
    state.pendingNewCount += incomingAdded;
    updateScrollBottomBtn();
  }
}

async function syncThreadMessages({ initial = false, initialUnreadCount = 0, forceScrollBottom = false } = {}) {
  const id = state.activeConv;
  if (!id) return;

  let msgs = [];
  try {
    const res = await api('/api/conversations/' + encodeURIComponent(id) + '/messages');
    msgs = await res.json();
  } catch { return; }

  // Guard against race if user switched conversations while fetching
  if (state.activeConv !== id) return;

  const box = $('#msgs');
  if (!box) return;

  if (initial || state.renderedMids.size === 0) {
    renderFullMessageList(msgs, initialUnreadCount);
    // Land cleanly at bottom so newest messages are immediately readable
    scrollThreadBottom(false);
    requestAnimationFrame(() => scrollThreadBottom(false));
    state.pinnedToBottom = true;
    state.pendingNewCount = 0;
    updateScrollBottomBtn();
    if (initialUnreadCount > 0) markRead(id);
    return;
  }

  // Find messages not yet rendered
  const newMsgs = msgs.filter((m) => !state.renderedMids.has(m.mid));
  if (!newMsgs.length) return; // Nothing changed — touch ZERO DOM!

  // Check if any newly fetched message is OLDER than our first rendered message (e.g. backfill)
  const firstRenderedTime = state.threadMsgs.length ? new Date(state.threadMsgs[0].created_time).getTime() : Infinity;
  const hasOlder = newMsgs.some((m) => new Date(m.created_time).getTime() < firstRenderedTime);

  if (hasOlder) {
    // Preserve exact visual scroll position when older history is prepended
    const prevScrollHeight = box.scrollHeight;
    const prevScrollTop = box.scrollTop;
    renderFullMessageList(msgs, 0);
    const delta = box.scrollHeight - prevScrollHeight;
    box.scrollTop = prevScrollTop + Math.max(0, delta);
    return;
  }

  // Normal live arrival: append only new messages at the bottom without disturbing reading position
  appendMessagesIncremental(newMsgs, { forceScrollBottom, animateNew: true });
}

function isThreadAtBottom(threshold = 80) {
  const box = $('#msgs');
  if (!box) return true;
  return box.scrollHeight - box.scrollTop - box.clientHeight < threshold;
}

function scrollThreadBottom(smooth = false) {
  const box = $('#msgs');
  if (!box) return;
  if (smooth && box.scrollTo) {
    box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
  } else {
    box.scrollTop = box.scrollHeight;
  }
}

function updateScrollBottomBtn() {
  const btn = $('#scrollBottomBtn');
  const box = $('#msgs');
  if (!btn || !box) return;

  const dist = box.scrollHeight - box.scrollTop - box.clientHeight;
  const show = state.pendingNewCount > 0 || dist > 140;
  btn.classList.toggle('hidden', !show);
  btn.classList.toggle('has-new', state.pendingNewCount > 0);

  if (state.pendingNewCount > 0) {
    const label = state.pendingNewCount === 1
      ? 'নতুন মেসেজ'
      : `${toBnDigits(state.pendingNewCount)}টি নতুন মেসেজ`;
    btn.innerHTML = `${SVG.down}<span>${label}</span>`;
  } else {
    btn.innerHTML = SVG.down;
  }
}

// Mark active thread read when user returns to browser tab while sitting at bottom
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.activeConv && state.activeTab === 'inbox' && isThreadAtBottom(80)) {
    const conv = state.conversations.find((c) => c.id === state.activeConv);
    if (conv && conv.unread > 0) markRead(state.activeConv);
  }
});

// ---------- customer / order quick drawer ----------
function toggleInfoDrawer() {
  state.drawerOpen = !state.drawerOpen;
  const drawer = $('#infoDrawer');
  const btn = $('#infoToggleBtn');
  if (btn) btn.classList.toggle('active', state.drawerOpen);
  if (!state.drawerOpen) {
    drawer.classList.add('hidden');
    return;
  }
  const conv = state.conversations.find((c) => c.id === state.activeConv);
  if (conv) renderInfoDrawer(conv);
}

function closeInfoDrawer() {
  state.drawerOpen = false;
  $('#infoDrawer').classList.add('hidden');
  const btn = $('#infoToggleBtn');
  if (btn) btn.classList.remove('active');
}

function renderInfoDrawer(conv) {
  const drawer = $('#infoDrawer');
  if (!drawer || !conv) return;
  drawer.classList.remove('hidden');
  drawer.innerHTML = '';

  const head = el('div', 'drawer-head');
  head.appendChild(el('span', null, 'কাস্টমার ও অর্ডার তথ্য'));
  const close = el('button', 'icon-btn');
  close.type = 'button';
  close.innerHTML = SVG.close;
  close.addEventListener('click', closeInfoDrawer);
  head.appendChild(close);
  drawer.appendChild(head);

  const prof = el('div', 'drawer-profile');
  prof.appendChild(avatarEl(conv.customer_name, 'lg'));
  prof.appendChild(el('h3', null, conv.customer_name || 'Unknown'));
  if (conv.page_id) prof.appendChild(el('span', 'pill page', pageName(conv.page_id)));
  drawer.appendChild(prof);

  const form = el('form', 'drawer-form');

  const mkField = (label, node) => {
    const f = el('div', 'drawer-field');
    f.appendChild(el('label', null, label));
    f.appendChild(node);
    return f;
  };

  const nameIn = el('input');
  nameIn.value = conv.customer_name || '';

  const phoneIn = el('input');
  phoneIn.value = conv.lead_phone || '';
  phoneIn.placeholder = '01XXXXXXXXX';

  const addrIn = el('textarea');
  addrIn.rows = 3;
  addrIn.value = conv.lead_address || '';
  addrIn.placeholder = 'ডেলিভারি ঠিকানা...';

  const statusSel = el('select');
  for (const [v, lbl] of STATUSES) {
    const o = el('option', null, lbl);
    o.value = v;
    if ((conv.lead_status || 'new') === v) o.selected = true;
    statusSel.appendChild(o);
  }

  const noteIn = el('textarea');
  noteIn.rows = 3;
  noteIn.value = conv.lead_note || '';
  noteIn.placeholder = 'প্রোডাক্ট বা বিশেষ নোট...';

  const saveBtn = el('button', 'drawer-save', 'তথ্য সেভ করুন');
  saveBtn.type = 'submit';
  const statusMsg = el('div', 'drawer-status');

  form.appendChild(mkField('কাস্টমারের নাম', nameIn));
  form.appendChild(mkField('ফোন নম্বর', phoneIn));
  form.appendChild(mkField('ঠিকানা', addrIn));
  form.appendChild(mkField('অর্ডার স্ট্যাটাস', statusSel));
  form.appendChild(mkField('নোট', noteIn));
  form.appendChild(saveBtn);
  form.appendChild(statusMsg);

  if (!conv.lead_id) {
    saveBtn.disabled = true;
    statusMsg.textContent = 'লিড রেকর্ড তৈরি হয়নি';
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!conv.lead_id) return;
    saveBtn.disabled = true;
    statusMsg.textContent = '';
    try {
      const res = await api('/api/leads/' + conv.lead_id, {
        method: 'PATCH',
        body: JSON.stringify({
          customer_name: nameIn.value.trim(),
          phone: phoneIn.value.trim(),
          address: addrIn.value.trim(),
          note: noteIn.value.trim(),
          status: statusSel.value,
        }),
      });
      if (res.ok) {
        conv.lead_phone = phoneIn.value.trim();
        conv.lead_address = addrIn.value.trim();
        conv.lead_note = noteIn.value.trim();
        conv.lead_status = statusSel.value;
        updateThreadHeader(conv);
        state.lastConvSig = '';
        renderConvList();
        statusMsg.textContent = '✔ সেভ হয়েছে';
        setTimeout(() => { statusMsg.textContent = ''; }, 2000);
      }
    } finally {
      saveBtn.disabled = false;
    }
  });

  drawer.appendChild(form);
}

// ---------- orders ----------
$('#statusFilter').addEventListener('change', loadLeads);
$('#refreshLeads').addEventListener('click', loadLeads);

async function loadOrdersSilently() { try { await loadLeads(); } catch {} }

async function loadLeads() {
  const status = $('#statusFilter').value;
  const qs = 'status=' + encodeURIComponent(status) + '&page=' + encodeURIComponent(state.pageFilter);
  $('#exportCsv').href = '/api/leads.csv?' + qs;
  let rows = [];
  try {
    const res = await api('/api/leads?' + qs);
    rows = await res.json();
  } catch { return; }
  $('#leadCount').textContent = toBnDigits(rows.length) + ' টি অর্ডার';
  const tb = $('#leadRows');
  tb.innerHTML = '';
  for (const r of rows) tb.appendChild(leadRow(r));
}

function leadRow(r) {
  const tr = el('tr');
  const name = el('input'); name.value = r.customer_name || '';
  const phone = el('input'); phone.value = r.phone || ''; phone.placeholder = '01…';
  const addr = el('textarea'); addr.rows = 2; addr.value = r.address || '';
  const note = el('textarea'); note.rows = 2; note.value = r.note || '';
  const sel = el('select');
  for (const [v, label] of STATUSES) {
    const o = el('option', null, label); o.value = v;
    if ((r.status || 'new') === v) o.selected = true;
    sel.appendChild(o);
  }
  const tdPage = el('td'); tdPage.appendChild(el('span', 'muted', pageName(r.page_id)));
  const tdName = el('td'); tdName.appendChild(name);
  const tdPhone = el('td'); tdPhone.appendChild(phone);
  const tdAddr = el('td'); tdAddr.appendChild(addr);
  const tdStatus = el('td'); tdStatus.appendChild(sel);
  const tdNote = el('td'); tdNote.appendChild(note);
  const tdLast = el('td'); tdLast.appendChild(el('span', 'muted', fmtListTime(r.last_message_at)));
  const tdSave = el('td', 'save-cell');
  const btn = el('button', 'save', 'সেভ');
  const flash = el('span', 'saved-flash');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      await api('/api/leads/' + r.id, {
        method: 'PATCH',
        body: JSON.stringify({
          customer_name: name.value,
          phone: phone.value,
          address: addr.value,
          note: note.value,
          status: sel.value,
        }),
      });
      flash.textContent = '✔';
      setTimeout(() => (flash.textContent = ''), 1500);
    } finally { btn.disabled = false; }
  });
  tdSave.appendChild(btn); tdSave.appendChild(flash);
  tr.append(tdPage, tdName, tdPhone, tdAddr, tdStatus, tdNote, tdLast, tdSave);
  return tr;
}

// ---------- boot ----------
(async function init() {
  try {
    const res = await fetch('/api/me');
    const d = await res.json();
    if (d.authed) showApp();
    else showLogin();
  } catch { showLogin(); }
})();
