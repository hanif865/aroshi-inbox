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
  bolt: `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`,
  attach: `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>`,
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
  searchHits: new Map(), // chat id -> the words found in it
  convFilter: 'all', // 'all' | 'unread' | 'phone'
  threadTimer: null,
  listTimer: null,
  pages: [],
  pageMap: {},
  pageChannelMap: {},
  waAccounts: [],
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
  // Super-fast chat features: SSE, Quick Replies, Media Upload, 24h Window
  sse: null,
  sseConnected: false,
  windowTimer: null,
  quickReplies: [],
  qrPopupOpen: false,
  qrMode: 'button', // 'button' | 'slash'
  qrSlashStart: -1,
  qrFiltered: [],
  qrSelectedIdx: 0,
  pendingFile: null,
  pendingPreviewUrl: null,
  // AI auto-reply state
  aiSettings: null,
  aiChannelMap: {},
};

// How each channel is named and coloured everywhere in the app.
const CHANNELS = {
  messenger: { name: 'Messenger', letter: 'M', dot: 'fb', pill: 'pill page', emoji: '🔵' },
  whatsapp: { name: 'WhatsApp', letter: 'W', dot: 'wa', pill: 'pill wa', emoji: '🟢' },
  tiktok: { name: 'TikTok', letter: 'k', dot: 'tt', pill: 'pill tt', emoji: '⚫' },
  practice: { name: 'টেস্ট চ্যাট', letter: 'T', dot: 'fb', pill: 'pill page', emoji: '🧪' },
};
// "TikTok • Sunnah Shop"; Messenger is the usual case, so only its page name is shown.
function channelPill(channel, pageId) {
  const c = CHANNELS[channel] || CHANNELS.messenger;
  const named = channel === 'whatsapp' || channel === 'tiktok';
  return el('span', c.pill, named ? [c.name, pageName(pageId)].filter(Boolean).join(' • ') : pageName(pageId) || c.name);
}

function avatarWithChannel(name, channel, size) {
  const wrap = el('div', 'avatar-wrap');
  wrap.appendChild(avatarEl(name, size));
  const c = CHANNELS[channel] || CHANNELS.messenger;
  const dot = el('span', 'ch-dot ' + c.dot, c.letter);
  dot.title = c.name;
  wrap.appendChild(dot);
  return wrap;
}

function pageName(id) { return id === 'practice' ? '🧪 টেস্ট' : state.pageMap[id] || id || ''; }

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
  clearInterval(state.windowTimer);
  disconnectSSE();
  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
  $('#pw').value = '';
}

async function showApp(user) {
  // Somebody else signed in on this screen: start clean, without the last person's chats.
  if (state.me && state.me.id !== user.id) { location.reload(); return; }
  showMe(user);
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  await Promise.all([loadPages(), loadQuickReplies(), loadAiSettings()]);
  startInbox();
  connectSSE();
  loadComments(); // the badge, and the product names shown under customers' pictures
  clearInterval(state.windowTimer);
  state.windowTimer = setInterval(() => {
    if (state.activeConv) {
      const active = state.conversations.find((c) => c.id === state.activeConv);
      if (active) updateThreadHeader(active);
    }
  }, 60000);
}

// ---------- realtime SSE ----------
function setLiveStatus(connected) {
  state.sseConnected = connected;
  const pill = $('#liveIndicator');
  if (!pill) return;
  pill.classList.remove('hidden');
  pill.classList.toggle('offline', !connected);
  const txt = pill.querySelector('.live-txt');
  if (txt) txt.textContent = connected ? 'লাইভ' : 'সিঙ্ক হচ্ছে';
  pill.title = connected ? 'রিয়েল-টাইম কানেকশন চালু আছে' : 'পুনঃসংযোগ হচ্ছে (পোলিং সচল)';
}

function disconnectSSE() {
  if (state.sse) {
    try { state.sse.close(); } catch {}
    state.sse = null;
  }
  state.sseConnected = false;
  const pill = $('#liveIndicator');
  if (pill) pill.classList.add('hidden');
}

function connectSSE() {
  if (typeof EventSource === 'undefined') return;
  disconnectSSE();
  try {
    const es = new EventSource('/api/events');
    state.sse = es;

    es.addEventListener('connected', () => {
      setLiveStatus(true);
    });
    es.onopen = () => {
      setLiveStatus(true);
    };
    es.onerror = () => {
      setLiveStatus(false);
    };

    es.addEventListener('message', (e) => {
      let data;
      try { data = JSON.parse(e.data); } catch { return; }
      if (data.conversation_id && data.conversation_id === state.activeConv && Array.isArray(data.messages)) {
        // Instantly append new messages with zero latency and zero scroll jump!
        appendMessagesIncremental(data.messages, { animateNew: true });
        const incoming = data.messages.filter((m) => !m.from_page);
        if (incoming.length) {
          const conv = state.conversations.find((c) => c.id === state.activeConv);
          if (conv) {
            const latestIn = incoming[incoming.length - 1];
            if (!conv.last_customer_at || latestIn.created_time > conv.last_customer_at) {
              conv.last_customer_at = latestIn.created_time;
              updateThreadHeader(conv);
            }
          }
        }
      }
      loadConversations();
    });

    es.addEventListener('message_update', (e) => {
      let data;
      try { data = JSON.parse(e.data); } catch { return; }
      if (data.conversation_id !== state.activeConv) return;
      const i = state.threadMsgs.findIndex((m) => m.mid === data.mid);
      const row = [...document.querySelectorAll('#msgs .msg-row')].find((r) => r.dataset.mid === data.mid);
      if (i < 0 || !row) return;
      Object.assign(state.threadMsgs[i], data);
      row.replaceWith(buildMessageRow(state.threadMsgs[i], state.threadMsgs[i - 1], false));
      if (state.pinnedToBottom) scrollThreadBottom(false);
    });

    es.addEventListener('comment', () => loadComments());

    es.addEventListener('read', () => {
      loadConversations();
    });

    es.addEventListener('lead', () => {
      loadConversations();
      refreshOrderPanel();
      if (state.activeTab === 'orders') refreshLeads();
    });

    es.addEventListener('wa_status', (e) => {
      let data;
      try { data = JSON.parse(e.data); } catch { return; }
      const idx = state.waAccounts.findIndex((a) => a.id === data.id);
      if (idx >= 0) state.waAccounts[idx] = { ...state.waAccounts[idx], ...data };
      else state.waAccounts.push(data);
      if (state.activeTab === 'pages') renderWaAccounts();
      if (data.status === 'connected') loadPages();
    });

    es.addEventListener('ai_state', (e) => {
      let data = {};
      try { data = JSON.parse(e.data); } catch {}
      // Per-conversation status push: update just that thread live (no full reload)
      if (data.conversation_id) {
        const c = state.conversations.find((x) => x.id === data.conversation_id);
        if (c) {
          if ('ai_status' in data) { c.ai_status = data.ai_status; c.ai_status_at = data.ai_status_at || new Date().toISOString(); }
          if ('ai_paused_until' in data) c.ai_paused_until = data.ai_paused_until;
          if ('ai_paused' in data) c.ai_paused = data.ai_paused ? 1 : 0;
          if (state.activeConv === data.conversation_id) updateThreadHeader(c);
          return;
        }
      }
      // Settings-level change (global/channel toggle) or unknown thread: full refresh
      loadAiSettings().then(() => loadConversations());
    });
  } catch {
    setLiveStatus(false);
  }
}

// ---------- 24-hour messaging window helper ----------
function compute24hWindow(conv) {
  let lastCust = conv && conv.last_customer_at;
  if (!lastCust && state.activeConv && conv && conv.id === state.activeConv && state.threadMsgs.length) {
    for (let i = state.threadMsgs.length - 1; i >= 0; i--) {
      if (!state.threadMsgs[i].from_page) {
        lastCust = state.threadMsgs[i].created_time;
        break;
      }
    }
  }
  if (!lastCust) return null;
  const ts = new Date(lastCust).getTime();
  if (isNaN(ts)) return null;
  const leftMs = (ts + 24 * 3600 * 1000) - Date.now();
  if (leftMs <= 0) {
    return { status: 'expired', label: '২৪ ঘণ্টা পার' };
  }
  const totalMins = Math.floor(leftMs / 60000);
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  const timeStr = hrs > 0
    ? `${toBnDigits(hrs)} ঘঃ ${toBnDigits(mins)} মিঃ বাকি`
    : `${toBnDigits(Math.max(1, mins))} মিঃ বাকি`;
  return {
    status: hrs < 4 ? 'warn' : 'ok',
    label: timeStr,
  };
}

// ---------- live AI status strip ----------
const AI_STATUS = {
  waiting:           { icon: '⏳', text: 'উত্তরের জন্য অপেক্ষা করছে', cls: 'wait' },
  generating:        { icon: '✍️', text: 'উত্তর লিখছে…', cls: 'wait' },
  replied:           { icon: '✅', text: 'উত্তর দিয়েছে', cls: 'ok' },
  idle:              { icon: '➖', text: 'অপেক্ষায় (শেষ মেসেজ আমাদের দিক থেকে)', cls: 'idle' },
  skipped_trivial:   { icon: '⏭️', text: 'তুচ্ছ মেসেজ — উত্তর দেয়নি', cls: 'idle' },
  handover_active:   { icon: '⏸', text: 'স্টাফ রিপ্লাই দেওয়ায় AI চুপ', cls: 'pause' },
  complaint_handoff: { icon: '🙋', text: 'অভিযোগ — স্টাফের কাছে হস্তান্তর', cls: 'pause' },
  conv_paused:       { icon: '⏸', text: 'এই চ্যাটে AI ম্যানুয়ালি বন্ধ', cls: 'pause' },
  channel_off:       { icon: '🚫', text: 'এই চ্যানেলে AI অফ', cls: 'off' },
  global_off:        { icon: '🚫', text: 'গ্লোবাল AI অফ', cls: 'off' },
  missing_api_key:   { icon: '⚠️', text: 'AI API key সেট নেই', cls: 'off' },
  ready:             { icon: '🤖', text: 'AI চালু — নতুন মেসেজের অপেক্ষায়', cls: 'ready' },
  price_unsure:      { icon: '⚠️', text: 'দাম শপ-তথ্যে নেই — স্টাফ দাম জানিয়ে দিন', cls: 'pause' },
  agent_unsure: { icon: '❓', text: 'উত্তর জানে না — টিমের দেখা দরকার', cls: 'pause' },
  error:             { icon: '❌', text: 'ত্রুটি — উত্তর পাঠানো যায়নি', cls: 'off' },
};

function fmtAgoBn(iso) {
  if (!iso) return '';
  const ms = Date.now() - new Date(iso).getTime();
  if (isNaN(ms) || ms < 0) return 'এইমাত্র';
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return 'এইমাত্র';
  if (mins < 60) return `${toBnDigits(mins)} মিঃ আগে`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${toBnDigits(hrs)} ঘঃ আগে`;
  return `${toBnDigits(Math.floor(hrs / 24))} দিন আগে`;
}

function fmtLeftBn(iso) {
  if (!iso) return '';
  const ms = new Date(iso).getTime() - Date.now();
  if (isNaN(ms) || ms <= 0) return '';
  const mins = Math.ceil(ms / 60000);
  if (mins < 60) return `আরও ${toBnDigits(mins)} মিঃ বাকি`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  if (hrs < 24) return `আরও ${toBnDigits(hrs)} ঘঃ ${toBnDigits(rem)} মিঃ বাকি`;
  return `আরও ${toBnDigits(Math.floor(hrs / 24))} দিন বাকি`;
}

function renderAiStatusBar(conv) {
  const bar = $('#chatAiStatus');
  if (!bar) return;
  // Switches and pauses as they are right now win over the last recorded decision,
  // which may predate the AI being turned on or a hand-over ending.
  const recorded = conv && conv.ai_status;
  const paused = !!(conv && conv.ai_paused);
  const pausedUntil = !paused && conv && conv.ai_paused_until && new Date(conv.ai_paused_until).getTime() > Date.now();
  const practice = !!conv && conv.channel === 'practice';
  const globalOn = practice || !!(state.aiSettings && state.aiSettings.enabled);
  const chOn = practice || !!(conv && state.aiChannelMap && state.aiChannelMap[conv.page_id] && state.aiChannelMap[conv.page_id].enabled);
  const blockers = ['conv_paused', 'handover_active', 'complaint_handoff', 'channel_off', 'global_off'];
  let key;
  if (!globalOn) key = 'global_off';
  else if (!chOn) key = 'channel_off';
  else if (paused) key = 'conv_paused';
  else if (pausedUntil) key = recorded === 'complaint_handoff' ? recorded : 'handover_active';
  else key = AI_STATUS[recorded] && !blockers.includes(recorded) ? recorded : 'ready';
  const info = AI_STATUS[key];

  const ago = key === recorded ? fmtAgoBn(conv.ai_status_at) : '';
  const left = (key === 'handover_active' || key === 'complaint_handoff')
    ? fmtLeftBn(conv && conv.ai_paused_until) : '';
  let timing = '';
  if (left) timing = ago ? `${ago} থেকে · ${left}` : left;
  else if (ago) timing = ago;

  bar.className = 'ai-status-bar ' + (info.cls || '');
  bar.innerHTML = '';
  bar.appendChild(el('span', 'ai-status-label', 'AI'));
  bar.appendChild(el('span', 'ai-status-text', timing ? `${info.icon} ${info.text}  ·  ${timing}` : `${info.icon} ${info.text}`));
}

// Tick the open thread's AI status every 15s so "since/until" times stay current
setInterval(() => {
  if (!state.activeConv) return;
  const c = state.conversations.find((x) => x.id === state.activeConv);
  if (c) renderAiStatusBar(c);
}, 15000);

// ---------- quick replies ----------
async function loadQuickReplies() {
  try {
    const res = await api('/api/quick-replies');
    state.quickReplies = await res.json();
  } catch {
    state.quickReplies = [];
  }
}

function resetQrForm() {
  $('#qr-id').value = '';
  $('#qr-shortcut').value = '';
  $('#qr-title').value = '';
  $('#qr-body').value = '';
  $('#qr-cancel').classList.add('hidden');
  $('#qr-save').textContent = 'সেভ করুন';
  $('#qrFormErr').textContent = '';
}

function renderQrManagerList() {
  const box = $('#qrList');
  if (!box) return;
  box.innerHTML = '';
  if (!state.quickReplies.length) {
    box.appendChild(el('div', 'qr-popup-empty', 'এখনো কোনো টেমপ্লেট সেভ করা হয়নি।'));
    return;
  }
  for (const r of state.quickReplies) {
    const card = el('div', 'qr-card');
    const main = el('div', 'qr-card-main');
    const top = el('div', 'qr-popup-top');
    top.appendChild(el('span', 'qr-shortcut-tag', '/' + r.shortcut));
    top.appendChild(el('span', 'qr-item-title', r.title || r.shortcut));
    main.appendChild(top);
    main.appendChild(el('div', 'qr-card-body', r.body));

    const acts = el('div', 'qr-card-acts');
    const editBtn = el('button', 'ghost', 'এডিট');
    editBtn.type = 'button';
    editBtn.addEventListener('click', () => {
      $('#qr-id').value = String(r.id);
      $('#qr-shortcut').value = r.shortcut;
      $('#qr-title').value = r.title || '';
      $('#qr-body').value = r.body;
      $('#qr-cancel').classList.remove('hidden');
      $('#qr-save').textContent = 'আপডেট করুন';
      $('#qrFormErr').textContent = '';
      $('#qr-shortcut').focus();
    });
    const delBtn = el('button', 'ghost danger', 'মুছুন');
    delBtn.type = 'button';
    delBtn.addEventListener('click', async () => {
      if (!confirm(`"/${r.shortcut}" টেমপ্লেটটি মুছে ফেলবেন?`)) return;
      try { await api('/api/quick-replies/' + r.id, { method: 'DELETE' }); } catch {}
      await loadQuickReplies();
      renderQrManagerList();
    });
    acts.appendChild(editBtn);
    acts.appendChild(delBtn);

    card.appendChild(main);
    card.appendChild(acts);
    box.appendChild(card);
  }
}

function openQrModal() {
  closeQrPopup();
  resetQrForm();
  renderQrManagerList();
  $('#qrModal').classList.remove('hidden');
  $('#qr-shortcut').focus();
}

function closeQrModal() {
  $('#qrModal').classList.add('hidden');
}

$('#qrModalClose').addEventListener('click', closeQrModal);
$('#qrModal').addEventListener('click', (e) => {
  if (e.target === $('#qrModal')) closeQrModal();
});
$('#qr-cancel').addEventListener('click', resetQrForm);

$('#qrForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#qrFormErr').textContent = '';
  const body = {
    id: $('#qr-id').value ? Number($('#qr-id').value) : undefined,
    shortcut: $('#qr-shortcut').value.trim(),
    title: $('#qr-title').value.trim(),
    body: $('#qr-body').value.trim(),
  };
  if (!body.shortcut) { $('#qrFormErr').textContent = 'শর্টকাট দিন'; return; }
  if (!body.body) { $('#qrFormErr').textContent = 'মেসেজ টেক্সট দিন'; return; }
  const btn = $('#qr-save');
  btn.disabled = true;
  try {
    const res = await api('/api/quick-replies', { method: 'POST', body: JSON.stringify(body) });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      $('#qrFormErr').textContent = d.error || 'সেভ করা যায়নি';
      return;
    }
    resetQrForm();
    await loadQuickReplies();
    renderQrManagerList();
  } finally {
    btn.disabled = false;
  }
});

function closeQrPopup() {
  state.qrPopupOpen = false;
  state.qrSlashStart = -1;
  state.qrFiltered = [];
  const pop = $('#qrPopup');
  if (pop) pop.classList.add('hidden');
  const btn = $('#qrToggleBtn');
  if (btn) btn.classList.remove('active');
}

function renderQrPopup(query, mode, slashStart) {
  const pop = $('#qrPopup');
  const listEl = $('#qrPopupList');
  if (!pop || !listEl) return;

  const q = (query || '').trim().toLowerCase();
  const matches = state.quickReplies.filter((r) => {
    if (!q) return true;
    return (
      (r.shortcut || '').toLowerCase().includes(q) ||
      (r.title || '').toLowerCase().includes(q) ||
      (r.body || '').toLowerCase().includes(q)
    );
  });

  state.qrPopupOpen = true;
  state.qrMode = mode;
  state.qrSlashStart = slashStart;
  state.qrFiltered = matches;
  if (state.qrSelectedIdx >= matches.length) state.qrSelectedIdx = 0;

  listEl.innerHTML = '';
  if (!matches.length) {
    listEl.appendChild(el('div', 'qr-popup-empty', q ? `"/${query}" নামে কোনো টেমপ্লেট নেই।` : 'কোনো টেমপ্লেট নেই — "ম্যানেজ করুন" থেকে যোগ করুন।'));
  } else {
    matches.forEach((r, idx) => {
      const item = el('div', 'qr-popup-item' + (idx === state.qrSelectedIdx ? ' selected' : ''));
      const top = el('div', 'qr-popup-top');
      top.appendChild(el('span', 'qr-shortcut-tag', '/' + r.shortcut));
      top.appendChild(el('span', 'qr-item-title', r.title || r.shortcut));
      item.appendChild(top);
      item.appendChild(el('div', 'qr-item-body', r.body));
      item.addEventListener('mousedown', (e) => {
        e.preventDefault();
        applyQuickReply(r);
      });
      listEl.appendChild(item);
    });
  }

  pop.classList.remove('hidden');
  const btn = $('#qrToggleBtn');
  if (btn) btn.classList.toggle('active', mode === 'button');
}

function applyQuickReply(r) {
  const ta = $('#replyInput');
  if (!ta || !r) return;
  const val = ta.value;
  if (state.qrMode === 'slash' && state.qrSlashStart >= 0) {
    const caret = ta.selectionStart || val.length;
    const before = val.slice(0, state.qrSlashStart);
    const after = val.slice(caret);
    ta.value = before + r.body + after;
    const nextPos = before.length + r.body.length;
    ta.setSelectionRange(nextPos, nextPos);
  } else {
    const sep = val && !/\s$/.test(val) ? '\n' : '';
    ta.value = val + sep + r.body;
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }
  closeQrPopup();
  ta.dispatchEvent(new Event('input'));
  ta.focus();
}

// ---------- pending file attachment helpers ----------
function formatBytes(bytes) {
  if (!bytes) return '';
  if (bytes < 1024) return toBnDigits(bytes) + ' B';
  if (bytes < 1024 * 1024) return toBnDigits((bytes / 1024).toFixed(1)) + ' KB';
  return toBnDigits((bytes / (1024 * 1024)).toFixed(1)) + ' MB';
}

function clearPendingFile() {
  if (state.pendingPreviewUrl) {
    URL.revokeObjectURL(state.pendingPreviewUrl);
    state.pendingPreviewUrl = null;
  }
  state.pendingFile = null;
  const bar = $('#mediaPreviewBar');
  if (bar) {
    bar.innerHTML = '';
    bar.classList.add('hidden');
  }
  const fi = $('#fileInput');
  if (fi) fi.value = '';
  syncSendButtonState();
}

function setPendingFile(file) {
  if (!file) return;
  if (file.size > 15 * 1024 * 1024) {
    alert('ফাইলের সাইজ ১৫ MB-এর কম হতে হবে।');
    return;
  }
  clearPendingFile();
  state.pendingFile = file;

  const bar = $('#mediaPreviewBar');
  if (!bar) return;
  bar.innerHTML = '';

  if ((file.type || '').startsWith('image/')) {
    const url = URL.createObjectURL(file);
    state.pendingPreviewUrl = url;
    const img = el('img', 'media-preview-thumb');
    img.src = url;
    img.alt = file.name || 'ছবি';
    bar.appendChild(img);
  } else {
    const icon = el('div', 'media-preview-icon', (file.type || '').startsWith('video/') ? '🎬' : (file.type || '').startsWith('audio/') ? '🎵' : '📎');
    bar.appendChild(icon);
  }

  const info = el('div', 'media-preview-info');
  info.appendChild(el('div', 'media-preview-name', file.name || 'ফাইল'));
  info.appendChild(el('div', 'media-preview-size', formatBytes(file.size) + ' • পাঠাতে Enter বা সেন্ড চাপুন'));
  bar.appendChild(info);

  const rm = el('button', 'icon-btn');
  rm.type = 'button';
  rm.title = 'বাতিল করুন';
  rm.innerHTML = SVG.close;
  rm.addEventListener('click', clearPendingFile);
  bar.appendChild(rm);

  bar.classList.remove('hidden');
  syncSendButtonState();
  const ta = $('#replyInput');
  if (ta) ta.focus();
}

function syncSendButtonState() {
  const sendBtn = $('#sendBtn');
  const ta = $('#replyInput');
  if (!sendBtn || !ta) return;
  sendBtn.disabled = !ta.value.trim() && !state.pendingFile;
}

async function loadPages() {
  try {
    const res = await api('/api/pages');
    state.pages = await res.json();
  } catch { state.pages = []; }
  state.pageMap = {};
  state.pageChannelMap = {};
  for (const p of state.pages) {
    state.pageMap[p.id] = p.name;
    state.pageChannelMap[p.id] = p.channel || 'messenger';
  }
  const sel = $('#pageFilter');
  sel.innerHTML = '';
  const all = el('option', null, state.pages.length > 1 ? 'সব চ্যানেল' : 'চ্যানেল');
  all.value = 'all';
  sel.appendChild(all);
  for (const p of state.pages) {
    const prefix = (CHANNELS[p.channel] || CHANNELS.messenger).emoji + ' ';
    const o = el('option', null, prefix + p.name);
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
    body: JSON.stringify({ username: $('#un').value, password: $('#pw').value }),
  });
  if (res.ok) { await showApp((await res.json()).user); loadOrdersSilently(); }
  else { const d = await res.json().catch(() => ({})); $('#loginErr').textContent = d.error || 'লগইন ব্যর্থ'; }
});

$('#logout').addEventListener('click', async () => {
  await fetch('/api/logout', { method: 'POST' });
  location.reload();
});

// ---------- tabs ----------
function switchTab(tab) {
  if (!isAdmin() && document.querySelector(`.tab[data-tab="${tab}"][data-admin]`)) tab = 'inbox';
  if (!isSuper() && tab === 'cost') tab = 'inbox';
  state.activeTab = tab;
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  $('#tab-inbox').classList.toggle('hidden', tab !== 'inbox');
  $('#tab-orders').classList.toggle('hidden', tab !== 'orders');
  $('#tab-pages').classList.toggle('hidden', tab !== 'pages');
  $('#tab-ai').classList.toggle('hidden', tab !== 'ai');
  $('#tab-crm').classList.toggle('hidden', tab !== 'crm');
  $('#tab-products').classList.toggle('hidden', tab !== 'products');
  $('#tab-comments').classList.toggle('hidden', tab !== 'comments');
  $('#tab-report').classList.toggle('hidden', tab !== 'report');
  $('#tab-cost').classList.toggle('hidden', tab !== 'cost');
  $('#tab-account').classList.toggle('hidden', tab !== 'account');
  $('#meBtn').classList.toggle('active', tab === 'account');
  if (tab === 'account') loadAccount();
  if (tab === 'report') loadReport();
  if (tab === 'cost') loadCost();
  if (tab === 'orders') loadLeads();
  if (tab === 'pages') { loadWaAccounts(); loadTiktok().catch(() => {}); loadPagesAdmin(); }
  if (tab === 'ai') { loadPages().then(() => loadAiSettings(true)); loadNudgeSettings(); }
  if (tab === 'crm') loadCrmSettings();
  if (tab === 'products') loadShop();
  if (tab === 'comments') loadComments();
}

document.querySelectorAll('.tab').forEach((btn) => {
  btn.title = btn.querySelector('.tl').textContent; // the menu shows only icons on narrow screens
  btn.setAttribute('aria-label', btn.title);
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
  if (e.key === 'Escape') {
    if (!$('#lightbox').classList.contains('hidden')) closeLightbox();
    else if (!$('#qrModal').classList.contains('hidden')) closeQrModal();
    else if (state.qrPopupOpen) closeQrPopup();
  }
});
document.addEventListener('click', (e) => {
  if (!state.qrPopupOpen) return;
  const pop = $('#qrPopup');
  const btn = $('#qrToggleBtn');
  if (pop && !pop.contains(e.target) && btn && !btn.contains(e.target) && e.target !== $('#replyInput')) {
    closeQrPopup();
  }
});

// ---------- AI auto-reply settings & controls ----------
function updateMasterAiPill() {
  const btn = $('#aiMasterToggle');
  if (!btn || !state.aiSettings) return;
  const on = !!state.aiSettings.enabled;
  btn.classList.remove('hidden');
  btn.classList.toggle('on', on);
  btn.textContent = on ? '🤖 AI চালু' : '🤖 AI বন্ধ';
  btn.title = on ? 'AI অটো-রিপ্লাই চালু আছে (বন্ধ করতে ক্লিক করুন)' : 'AI অটো-রিপ্লাই বন্ধ আছে (চালু করতে ক্লিক করুন)';
}

$('#aiMasterToggle').addEventListener('click', async () => {
  if (!state.aiSettings) return;
  const next = !state.aiSettings.enabled;
  const btn = $('#aiMasterToggle');
  btn.disabled = true;
  try {
    const res = await api('/api/ai/settings', {
      method: 'POST',
      body: JSON.stringify({ enabled: next }),
    });
    if (res.ok) {
      const d = await res.json();
      state.aiSettings = d.settings;
      updateMasterAiPill();
      if (state.activeTab === 'ai') populateAiForm();
      if (state.activeConv) {
        const active = state.conversations.find((c) => c.id === state.activeConv);
        if (active) updateThreadHeader(active);
      }
    }
  } finally { btn.disabled = false; }
});

async function loadAiSettings(fillForm = false) {
  try {
    const res = await api('/api/ai/settings');
    const data = await res.json();
    state.aiSettings = data.settings || null;
    state.aiChannelMap = {};
    for (const c of (data.channels || [])) state.aiChannelMap[c.channel_id] = c;
    updateMasterAiPill();
    if (fillForm || state.activeTab === 'ai') {
      loadWebhookStatus();
      populateAiForm();
      renderAiChannelsList();
    }
    if (state.activeConv) {
      const active = state.conversations.find((c) => c.id === state.activeConv);
      if (active) updateThreadHeader(active);
    }
  } catch {}
}

function populateAiForm() {
  const s = state.aiSettings;
  if (!s) return;
  $('#ai-enabled').checked = !!s.enabled;
  $('#ai-enabled-text').textContent = s.enabled ? 'AI চালু আছে' : 'AI বন্ধ আছে';
  $('#ai-provider').value = s.provider || 'gemini';
  $('#ai-gemini-model').value = s.gemini_model || 'gemini-4-hydrogen';
  $('#ai-openai-model').value = s.openai_model || 'gpt-4o-mini';
  $('#ai-gemini-key').value = '';
  $('#ai-gemini-key').placeholder = s.has_gemini_key ? 'কী সেভ আছে — বদলাতে নতুন কী দিন' : 'AIza… কী পেস্ট করুন';
  $('#ai-gemini-hint').textContent = s.has_gemini_key ? `(বর্তমান: ${s.gemini_key_hint})` : '(সেট করা নেই)';
  $('#ai-openai-key').value = '';
  $('#ai-openai-key').placeholder = s.has_openai_key ? 'কী সেভ আছে — বদলাতে নতুন কী দিন' : 'sk-… কী পেস্ট করুন';
  $('#ai-openai-hint').textContent = s.has_openai_key ? `(বর্তমান: ${s.openai_key_hint})` : '(সেট করা নেই)';
  $('#ai-handover').value = String(s.handover_minutes ?? 15);
  $('#ai-reply-new').value = String(s.reply_delay_new ?? 12);
  $('#ai-reply-low').value = String(s.reply_delay_low ?? 240);
  $('#ai-prompt').value = s.system_prompt || '';

  const refUrl = `${location.origin}/api/webhook/referral`;
  $('#refUrl').textContent = refUrl;
  $('#refSecret').textContent = s.referral_secret || '';

  $('#whUrl').textContent = `${location.origin}/api/webhook/messenger`;
  $('#whToken').textContent = s.webhook_verify_token || '';
  $('#ai-webhook-secret').value = '';
  $('#ai-webhook-secret').placeholder = s.has_webhook_secret ? 'সিক্রেট সেভ আছে — বদলাতে নতুন দিন' : 'এখানে পেস্ট করুন';
  $('#whSecretWarn').classList.toggle('hidden', !!s.has_webhook_secret);
  $('#ai-webhook-secret-hint').textContent = s.has_webhook_secret ? `(বর্তমান: ${s.webhook_secret_hint})` : '';
}

// ---------- webhook health ----------
function renderWebhookStatus(s) {
  const box = $('#whStatus');
  box.innerHTML = '';
  const line = (text) => box.appendChild(el('div', null, text));
  line(s.received
    ? `✅ ওয়েবহুকে ${toBnDigits(s.received)} টি ইভেন্ট এসেছে — শেষটি ${fmtAgoBn(s.last_at)}`
    : `⚠️ সার্ভার চালুর পর (${fmtAgoBn(s.since)}) ওয়েবহুকে কোনো ইভেন্ট আসেনি`);
  if (s.rejected) line(`❌ ${toBnDigits(s.rejected)} টি ইভেন্ট বাতিল — App Secret মিলছে না (শেষ: ${fmtAgoBn(s.last_rejected_at)})`);
  if (s.last_error) line(`❌ শেষ ত্রুটি: ${s.last_error} (${fmtAgoBn(s.last_error_at)})`);
  const p = s.poller || {};
  line(!p.enabled ? '⏹ ব্যাকআপ পোলার বন্ধ'
    : p.last_error ? `❌ ব্যাকআপ পোলার ত্রুটি: ${p.last_error}`
    : `🔄 ব্যাকআপ পোলার চালু${p.last_at ? ' — শেষ চেক ' + fmtAgoBn(p.last_at) : ''}`);
  for (const pg of (s.pages || [])) {
    if (pg.error) line(`❌ ${pg.name}: ${pg.error}`);
    else if (!pg.apps.length) line(`❌ ${pg.name}: কোনো অ্যাপে সাবস্ক্রাইব করা নেই — তাই ইভেন্ট আসবে না`);
    else for (const a of pg.apps) {
      line(a.missing.length
        ? `⚠️ ${pg.name} → ${a.name}: এই ফিল্ডগুলো বাকি: ${a.missing.join(', ')}`
        : `✅ ${pg.name} → ${a.name}: সব ফিল্ড সাবস্ক্রাইব করা`);
    }
  }
}

async function loadWebhookStatus(check = false) {
  try {
    const res = await api('/api/webhook/status' + (check ? '?check=1' : ''));
    if (res.ok) renderWebhookStatus(await res.json());
  } catch {}
}

$('#whCheckBtn').addEventListener('click', async () => {
  const btn = $('#whCheckBtn');
  btn.disabled = true;
  try { await loadWebhookStatus(true); } finally { btn.disabled = false; }
});

$('#ai-enabled').addEventListener('change', async () => {
  const checked = $('#ai-enabled').checked;
  $('#ai-enabled-text').textContent = checked ? 'AI চালু আছে' : 'AI বন্ধ আছে';
  try {
    const res = await api('/api/ai/settings', {
      method: 'POST',
      body: JSON.stringify({ enabled: checked }),
    });
    if (res.ok) {
      const d = await res.json();
      state.aiSettings = d.settings;
      updateMasterAiPill();
    }
  } catch {}
});

$('#aiSettingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#aiFormErr').textContent = '';
  $('#aiSaveStatus').textContent = '';
  const btn = $('#ai-save');
  btn.disabled = true;
  try {
    const res = await api('/api/ai/settings', {
      method: 'POST',
      body: JSON.stringify({
        enabled: $('#ai-enabled').checked,
        provider: $('#ai-provider').value,
        gemini_api_key: $('#ai-gemini-key').value.trim(),
        gemini_model: $('#ai-gemini-model').value,
        openai_api_key: $('#ai-openai-key').value.trim(),
        openai_model: $('#ai-openai-model').value,
        handover_minutes: Number($('#ai-handover').value),
        reply_delay_new: Number($('#ai-reply-new').value),
        reply_delay_low: Number($('#ai-reply-low').value),
        webhook_app_secret: $('#ai-webhook-secret').value.trim(),
        system_prompt: $('#ai-prompt').value,
      }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      $('#aiFormErr').textContent = d.error || 'সেভ করা যায়নি';
      return;
    }
    state.aiSettings = d.settings;
    populateAiForm();
    updateMasterAiPill();
    $('#aiSaveStatus').textContent = '✔ সেভ হয়েছে';
    setTimeout(() => { $('#aiSaveStatus').textContent = ''; }, 2200);
  } finally { btn.disabled = false; }
});

// ---------- CRM (SafeCommerce) settings ----------
async function loadCrmSettings() {
  try {
    const res = await api('/api/crm/settings');
    const s = await res.json();
    state.crmSettings = s;
    populateCrmForm();
  } catch {}
}

function populateCrmForm() {
  const s = state.crmSettings;
  if (!s) return;
  $('#crm-enabled').checked = !!s.enabled;
  $('#crm-auto').checked = !!s.auto_create;
  $('#crm-source').value = s.default_source || 'messenger';
  $('#crm-api-url').value = s.api_url || '';
  $('#crm-store-id').value = s.store_id || '';
  $('#crm-auth-header').value = s.auth_header || 'Authorization';
  $('#crm-api-key').value = '';
  $('#crm-api-key').placeholder = s.has_api_key ? 'টোকেন সেভ আছে — বদলাতে নতুন দিন' : 'টোকেন পেস্ট করুন (যেমন: Bearer xxxx)';
  $('#crm-key-hint').textContent = s.has_api_key ? `(বর্তমান: ${s.api_key_hint})` : '(সেট করা নেই)';
  $('#crm-product-code').value = s.product_code || 'beltv1';
  $('#crm-product-name').value = s.product_name || 'Slimming Belt';
  $('#crm-unit-price').value = String(s.unit_price ?? 350);
  $('#crm-qty-prices').value = s.qty_prices || '';

  const scUrl = `${location.origin}/api/webhook/safecommerce`;
  $('#scWebhookUrl').textContent = scUrl;
  $('#scWebhookSecret').textContent = s.sc_webhook_secret || '';
  $('#scLastEvent').textContent = s.sc_last_event_at ? '✅ CRM থেকে শেষ খবর এসেছে: ' + new Date(s.sc_last_event_at).toLocaleString('bn-BD') : '⏳ CRM থেকে এখনো কোনো খবর আসেনি।';
  $('#crm-notify').checked = !!s.notify_customer;
}

for (const b of document.querySelectorAll('[data-copy]')) {
  const label = b.textContent;
  b.addEventListener('click', () => {
    if (!navigator.clipboard) return;
    navigator.clipboard.writeText($('#' + b.dataset.copy).textContent).then(() => {
      b.textContent = '✓ কপি হয়েছে';
      setTimeout(() => { b.textContent = label; }, 1800);
    }).catch(() => {});
  });
}
$('#crm-notify').addEventListener('change', async (e) => {
  const want = e.target.checked;
  const res = await api('/api/crm/settings', { method: 'POST', body: JSON.stringify({ notify_customer: want }) }).catch(() => null);
  if (!res || !res.ok) e.target.checked = !want;
});

// ---------- Re-engage nudge settings ----------
async function loadNudgeSettings() {
  try {
    const res = await api('/api/nudge/settings');
    const s = await res.json();
    state.nudgeSettings = s;
    populateNudgeForm();
  } catch {}
}

function populateNudgeForm() {
  const s = state.nudgeSettings;
  if (!s) return;
  $('#nudge-enabled').checked = !!s.enabled;
  $('#nudge-min').value = String(s.min_minutes ?? 12);
  $('#nudge-max').value = String(s.max_hours ?? 6);
  $('#nudge-interval').value = String(s.interval_minutes ?? 5);
  $('#nudge-templates').value = s.templates || '';
}

$('#nudge-enabled').addEventListener('change', async () => {
  try {
    const res = await api('/api/nudge/settings', { method: 'POST', body: JSON.stringify({ enabled: $('#nudge-enabled').checked }) });
    if (res.ok) { const d = await res.json(); state.nudgeSettings = d.settings; }
  } catch {}
});

$('#nudgeForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#nudgeFormErr').textContent = '';
  $('#nudgeSaveStatus').textContent = '';
  const btn = $('#nudge-save');
  btn.disabled = true;
  try {
    const res = await api('/api/nudge/settings', {
      method: 'POST',
      body: JSON.stringify({
        enabled: $('#nudge-enabled').checked,
        min_minutes: Number($('#nudge-min').value),
        max_hours: Number($('#nudge-max').value),
        interval_minutes: Number($('#nudge-interval').value),
        templates: $('#nudge-templates').value,
      }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { $('#nudgeFormErr').textContent = d.error || 'সেভ করা যায়নি'; return; }
    state.nudgeSettings = d.settings;
    populateNudgeForm();
    $('#nudgeSaveStatus').textContent = '✔ সেভ হয়েছে';
    setTimeout(() => { $('#nudgeSaveStatus').textContent = ''; }, 2200);
  } finally { btn.disabled = false; }
});

$('#crmForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#crmFormErr').textContent = '';
  $('#crmSaveStatus').textContent = '';
  const btn = $('#crm-save');
  btn.disabled = true;
  try {
    const res = await api('/api/crm/settings', {
      method: 'POST',
      body: JSON.stringify({
        enabled: $('#crm-enabled').checked,
        auto_create: $('#crm-auto').checked,
        default_source: $('#crm-source').value.trim(),
        api_url: $('#crm-api-url').value.trim(),
        store_id: $('#crm-store-id').value.trim(),
        auth_header: $('#crm-auth-header').value.trim(),
        api_key: $('#crm-api-key').value.trim(),
        product_code: $('#crm-product-code').value.trim(),
        product_name: $('#crm-product-name').value.trim(),
        unit_price: Number($('#crm-unit-price').value),
        qty_prices: $('#crm-qty-prices').value.trim(),
      }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { $('#crmFormErr').textContent = d.error || 'সেভ করা যায়নি'; return; }
    state.crmSettings = d.settings;
    populateCrmForm();
    $('#crmSaveStatus').textContent = '✔ সেভ হয়েছে';
    setTimeout(() => { $('#crmSaveStatus').textContent = ''; }, 2200);
  } finally { btn.disabled = false; }
});

function renderAiChannelsList() {
  const box = $('#aiChannelsList');
  if (!box) return;
  box.innerHTML = '';
  if (!state.pages.length) {
    box.appendChild(el('div', 'wa-empty', 'এখনো কোনো Facebook পেজ বা WhatsApp নম্বর যুক্ত করা হয়নি। আগে ⚙️ চ্যানেল ট্যাব থেকে যোগ করুন।'));
    return;
  }
  for (const ch of state.pages) {
    const cfg = state.aiChannelMap[ch.id] || { channel_id: ch.id, enabled: 0, provider: '', system_prompt: '' };
    const card = el('div', 'ai-ch-card');

    const top = el('div', 'ai-ch-top');
    const nameWrap = el('div', 'ai-ch-name');
    const kind = CHANNELS[ch.channel] || CHANNELS.messenger;
    nameWrap.appendChild(el('span', kind.pill, kind.name));
    nameWrap.appendChild(el('span', null, ch.name));
    top.appendChild(nameWrap);

    const swLbl = el('label', 'switch-label');
    const swIn = el('input');
    swIn.type = 'checkbox';
    swIn.checked = !!cfg.enabled;
    const swTxt = el('span', 'switch-text', cfg.enabled ? 'চালু' : 'বন্ধ');
    swLbl.appendChild(swIn);
    swLbl.appendChild(el('span', 'switch-track'));
    swLbl.appendChild(swTxt);
    top.appendChild(swLbl);
    card.appendChild(top);

    const controls = el('div', 'ai-ch-controls');
    const provField = el('div', 'ai-field');
    provField.appendChild(el('label', null, 'প্রোভাইডার'));
    const provSel = el('select');
    for (const [val, lbl] of [['', 'ডিফল্ট প্রোভাইডার'], ['gemini', 'Gemini'], ['openai', 'OpenAI (ChatGPT)']]) {
      const o = el('option', null, lbl); o.value = val;
      if ((cfg.provider || '') === val) o.selected = true;
      provSel.appendChild(o);
    }
    provField.appendChild(provSel);

    const prField = el('div', 'ai-field');
    prField.appendChild(el('label', null, 'আলাদা প্রম্পট (ঐচ্ছিক — ফাঁকা রাখলে ডিফল্ট ব্যবহার হবে)'));
    const prIn = el('input');
    prIn.type = 'text';
    prIn.value = cfg.system_prompt || '';
    prIn.placeholder = 'এই পেজ/নম্বরের আলাদা প্রোডাক্ট বা দাম...';
    prField.appendChild(prIn);

    const saveBtn = el('button', 'ghost', 'সেভ');
    saveBtn.type = 'button';

    const persistChannel = async () => {
      saveBtn.disabled = true;
      try {
        const res = await api('/api/ai/channel', {
          method: 'POST',
          body: JSON.stringify({
            channel_id: ch.id,
            enabled: swIn.checked,
            provider: provSel.value,
            system_prompt: prIn.value.trim(),
          }),
        });
        if (res.ok) {
          const d = await res.json();
          state.aiChannelMap[ch.id] = d.channel;
          swTxt.textContent = swIn.checked ? 'চালু' : 'বন্ধ';
          saveBtn.textContent = '✔ সেভড';
          setTimeout(() => { saveBtn.textContent = 'সেভ'; }, 1500);
        }
      } finally { saveBtn.disabled = false; }
    };

    swIn.addEventListener('change', () => {
      swTxt.textContent = swIn.checked ? 'চালু' : 'বন্ধ';
      persistChannel();
    });
    saveBtn.addEventListener('click', persistChannel);

    controls.appendChild(provField);
    controls.appendChild(prField);
    controls.appendChild(saveBtn);
    card.appendChild(controls);
    box.appendChild(card);
  }
}

$('#ai-test-btn').addEventListener('click', async () => {
  const input = $('#ai-test-input');
  const out = $('#ai-test-output');
  const btn = $('#ai-test-btn');
  const msg = input.value.trim() || 'আসসালামু আলাইকুম, দাম কত?';
  btn.disabled = true;
  out.classList.remove('hidden');
  out.textContent = 'AI উত্তর তৈরি করছে...';
  try {
    const res = await api('/api/ai/test', {
      method: 'POST',
      body: JSON.stringify({
        message: msg,
        provider: $('#ai-provider').value,
        model: $('#ai-provider').value === 'openai' ? $('#ai-openai-model').value : $('#ai-gemini-model').value,
        system_prompt: $('#ai-prompt').value,
      }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      out.textContent = '❌ ' + (d.error || 'টেস্ট ব্যর্থ');
      return;
    }
    out.textContent = `🤖 (${d.provider} / ${d.model}):\n${d.reply}`;
  } finally { btn.disabled = false; }
});

$('#copyRefBtn').addEventListener('click', () => {
  const url = $('#refUrl').textContent;
  const sec = $('#refSecret').textContent;
  const snippet = `URL: ${url}\nHeader: X-Webhook-Secret: ${sec}`;
  if (navigator.clipboard) {
    navigator.clipboard.writeText(snippet).then(() => {
      const b = $('#copyRefBtn');
      b.textContent = '✓ কপি হয়েছে!';
      setTimeout(() => { b.textContent = '📋 URL ও সিক্রেট কপি করুন'; }, 1800);
    }).catch(() => {});
  }
});

$('#copyWhBtn').addEventListener('click', () => {
  const url = $('#whUrl').textContent;
  const tok = $('#whToken').textContent;
  const snippet = `Callback URL: ${url}\nVerify Token: ${tok}`;
  if (navigator.clipboard) {
    navigator.clipboard.writeText(snippet).then(() => {
      const b = $('#copyWhBtn');
      b.textContent = '✓ কপি হয়েছে!';
      setTimeout(() => { b.textContent = '📋 URL ও টোকেন কপি করুন'; }, 1800);
    }).catch(() => {});
  }
});

// ---------- WhatsApp accounts (Baileys) ----------
const WA_STATUS_LABELS = {
  connected: '🟢 সংযুক্ত',
  qr: '📱 QR স্ক্যান করুন',
  connecting: '⏳ সংযোগ হচ্ছে...',
  disconnected: '⚪ বিচ্ছিন্ন',
  logged_out: '🔴 লগআউট',
};

async function loadWaAccounts() {
  try {
    const res = await api('/api/whatsapp');
    state.waAccounts = await res.json();
    renderWaAccounts();
  } catch {}
}

function renderWaAccounts() {
  const box = $('#waList');
  if (!box) return;
  box.innerHTML = '';
  if (!state.waAccounts.length) {
    box.appendChild(el('div', 'wa-empty', 'এখনো কোনো WhatsApp নম্বর যুক্ত করা হয়নি। উপরে নাম লিখে "+ WhatsApp যোগ করুন" চাপুন।'));
    return;
  }
  for (const w of state.waAccounts) {
    const card = el('div', 'wa-card');

    const top = el('div', 'wa-card-top');
    const info = el('div');
    info.appendChild(el('div', 'wa-card-title', w.name || w.id));
    info.appendChild(el('div', 'wa-card-phone', w.phone ? '📞 ' + w.phone : 'নম্বর এখনো যুক্ত হয়নি'));
    top.appendChild(info);
    top.appendChild(el('span', 'wa-status-pill ' + (w.status || 'disconnected'), WA_STATUS_LABELS[w.status] || w.status));
    card.appendChild(top);

    if (w.status === 'qr' && w.qrDataUrl) {
      const qrBox = el('div', 'wa-qr-box');
      const img = el('img');
      img.src = w.qrDataUrl;
      img.alt = 'WhatsApp QR কোড';
      qrBox.appendChild(img);
      qrBox.appendChild(el('div', 'wa-qr-hint', 'ফোনে WhatsApp খুলুন → Linked Devices → Link a Device → এই QR কোড স্ক্যান করুন।'));
      card.appendChild(qrBox);
    }

    if (w.lastError) {
      card.appendChild(el('div', 'wa-card-err', w.lastError));
    }

    const acts = el('div', 'wa-card-actions');
    if (w.status !== 'connected') {
      const connBtn = el('button', 'ghost', w.status === 'qr' ? '↻ নতুন QR' : '🔗 কানেক্ট / QR');
      connBtn.type = 'button';
      connBtn.addEventListener('click', async () => {
        connBtn.disabled = true;
        try {
          await api('/api/whatsapp/' + encodeURIComponent(w.id) + '/connect', { method: 'POST' });
          await loadWaAccounts();
        } finally { connBtn.disabled = false; }
      });
      acts.appendChild(connBtn);
    } else {
      const loBtn = el('button', 'ghost', 'লগআউট');
      loBtn.type = 'button';
      loBtn.addEventListener('click', async () => {
        if (!confirm(`"${w.name}" WhatsApp থেকে লগআউট করবেন?`)) return;
        loBtn.disabled = true;
        try {
          await api('/api/whatsapp/' + encodeURIComponent(w.id) + '/disconnect', {
            method: 'POST',
            body: JSON.stringify({ logout: true }),
          });
          await loadWaAccounts();
          await loadPages();
        } finally { loBtn.disabled = false; }
      });
      acts.appendChild(loBtn);
    }

    const delBtn = el('button', 'ghost danger', 'ডিলিট');
    delBtn.type = 'button';
    delBtn.addEventListener('click', async () => {
      if (!confirm(`"${w.name}" WhatsApp অ্যাকাউন্টটি মুছে ফেলবেন?`)) return;
      delBtn.disabled = true;
      try {
        await api('/api/whatsapp/' + encodeURIComponent(w.id), { method: 'DELETE' });
        await loadWaAccounts();
        await loadPages();
      } finally { delBtn.disabled = false; }
    });
    acts.appendChild(delBtn);

    card.appendChild(acts);
    box.appendChild(card);
  }
}

$('#waAddForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#waFormErr').textContent = '';
  const name = $('#wa-name').value.trim();
  if (!name) { $('#waFormErr').textContent = 'WhatsApp অ্যাকাউন্টের একটা নাম দিন (যেমন: Aroshi WhatsApp)'; return; }
  const btn = $('#wa-add-btn');
  btn.disabled = true;
  try {
    const res = await api('/api/whatsapp', {
      method: 'POST',
      body: JSON.stringify({ name, active: true }),
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      $('#waFormErr').textContent = d.error || 'যুক্ত করা যায়নি';
      return;
    }
    $('#wa-name').value = '';
    await loadWaAccounts();
    await loadPages();
  } finally { btn.disabled = false; }
});

// ---------- TikTok ----------
async function loadTiktok() {
  const t = await (await api('/api/tiktok')).json();
  $('#tt-app').value = t.app_id;
  $('#tt-secret').placeholder = t.has_secret ? 'সেভ আছে, বদলাতে হলে নতুন দিন' : 'এখানে পেস্ট করুন';
  $('#ttRedirect').textContent = t.redirect_url;
  $('#ttHook').textContent = t.webhook_url;
  $('#ttConnect').classList.toggle('hidden', !(t.app_id && t.has_secret));
  const list = $('#ttList');
  list.innerHTML = '';
  if (!t.accounts.length) list.appendChild(el('div', 'wa-empty', 'এখনো কোনো TikTok অ্যাকাউন্ট যুক্ত হয়নি।'));
  for (const a of t.accounts) {
    const card = el('div', 'wa-card');
    card.appendChild(el('div', 'wa-card-title', a.name));
    card.appendChild(el('div', 'wa-card-phone', a.username ? '@' + a.username : ''));
    if (a.problem) card.appendChild(el('div', 'wa-card-err', a.problem === 'login' ? 'TikTok-এর অনুমতি হয়তো শেষ হয়ে গেছে। উপরের বাটনে আবার যুক্ত করুন।' : 'মেসেজ আসার সংযোগ বসেনি। অ্যাপের অনুমতি দেখে উপরের বাটনে আবার যুক্ত করুন।'));
    const del = el('button', 'ghost danger', 'সরিয়ে দিন');
    del.type = 'button';
    del.addEventListener('click', async () => {
      if (!confirm(`"${a.name}" সরাবেন? পুরোনো মেসেজগুলো থাকবে, নতুন মেসেজ আর আসবে না।`)) return;
      await api('/api/tiktok/' + encodeURIComponent(a.id), { method: 'DELETE' });
      await Promise.all([loadTiktok(), loadPages()]);
    });
    const acts = el('div', 'wa-card-actions');
    acts.appendChild(del);
    card.appendChild(acts);
    list.appendChild(card);
  }
}

$('#ttForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#ttErr').textContent = '';
  try {
    await postJson('/api/tiktok/app', { app_id: $('#tt-app').value.trim(), app_secret: $('#tt-secret').value.trim() });
    $('#tt-secret').value = '';
    await loadTiktok();
  } catch (err) { $('#ttErr').textContent = err.message; }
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
  searchEverywhere(state.searchQuery);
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
  // With SSE connected, keep a gentle 15s fallback sync; if offline, poll every 5s
  state.listTimer = setInterval(() => {
    if (!state.sseConnected || document.visibilityState === 'visible') {
      loadConversations();
    }
  }, 15000);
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
  const list = state.conversations.filter((c) => {
    if (!inFolder(c)) return false;
    if (state.convFilter === 'unread' && !(c.unread > 0)) return false;
    if (state.convFilter === 'phone' && !c.lead_phone) return false;
    if (['whatsapp', 'tiktok'].includes(state.convFilter) && c.channel !== state.convFilter) return false;
    if (state.convFilter === 'messenger' && (c.channel || 'messenger') !== 'messenger') return false;
    if (q) {
      const hay = [
        c.customer_name,
        c.lead_phone,
        c.last_message_text,
        pageName(c.page_id),
        c.channel,
      ].join(' ').toLowerCase();
      if (!hay.includes(q) && !state.searchHits.has(c.id)) return false;
    }
    return true;
  });
  // Reminders whose time has come go first.
  return [...list.filter((c) => c.folder === 'due'), ...list.filter((c) => c.folder !== 'due')];
}

function renderConvList() {
  const box = $('#convList');
  if (!box) return;
  const items = getFilteredConversations();

  const sig = JSON.stringify([
    state.activeConv,
    state.pageFilter,
    state.pages.length,
    items.map((c) => [c.id, c.channel, c.customer_name, c.last_message_at, c.last_message_text, c.last_from_page, c.unread, c.lead_phone, c.lead_status, c.ad_title, c.ai_paused, c.is_test, c.folder, state.searchHits.get(c.id)]),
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
          : state.convFilter === 'later'
            ? 'পরে দেখার জন্য কিছু রাখা নেই। চ্যাট খুলে "পরে দেখব" চাপলে এখানে আসবে।'
          : state.convFilter === 'done'
            ? 'এখনো কোনো চ্যাট শেষ করা হয়নি।'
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
      const ch = c.channel || 'messenger';
      d.appendChild(avatarWithChannel(c.customer_name, ch));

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
      const hit = state.searchQuery && state.searchHits.get(c.id);
      prev.appendChild(document.createTextNode(hit ? '🔎 ' + hit : c.last_message_text || 'কোনো মেসেজ নেই'));
      row2.appendChild(prev);

      if (isUnread) {
        row2.appendChild(el('span', 'unread-dot-badge', toBnDigits(c.unread)));
      }
      main.appendChild(row2);

      const badges = el('div', 'badges');
      if (c.page_id && (state.pages.length > 1 || ch === 'whatsapp' || ch === 'tiktok')) {
        badges.appendChild(channelPill(ch, c.page_id));
      }
      if (c.folder === 'due') badges.appendChild(el('span', 'pill due', '⏰ সময় হয়েছে'));
      if (c.folder === 'later') badges.appendChild(el('span', 'pill due', '⏰ ' + new Date(c.remind_at).toLocaleString('bn-BD', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })));
      if (c.folder === 'done') badges.appendChild(el('span', 'pill', '✓ শেষ'));
      if (c.is_test) badges.appendChild(el('span', 'pill test', '🧪 টেস্ট'));
      if (c.lead_phone) {
        badges.appendChild(el('span', 'pill phone', '📞 ' + c.lead_phone));
      }
      if (c.ad_title || c.ad_id) {
        badges.appendChild(el('span', 'pill ad', '📢 ' + (c.ad_title || ('Ad #' + c.ad_id))));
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
  }, 10000);
}

function buildThreadShell(conv) {
  const thread = $('#thread');
  clearPendingFile();
  closeQrPopup();
  thread.innerHTML = '';

  // Drag-and-drop overlay for instant image/file drop
  const dropOverlay = el('div', 'drop-overlay hidden');
  dropOverlay.id = 'dropOverlay';
  dropOverlay.innerHTML = `<div class="drop-overlay-box">📎 এখানে ছবি বা ফাইল ছেড়ে দিন</div>`;
  thread.appendChild(dropOverlay);

  let dragDepth = 0;
  thread.ondragenter = (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    dragDepth++;
    dropOverlay.classList.remove('hidden');
  };
  thread.ondragover = (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
  };
  thread.ondragleave = () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOverlay.classList.add('hidden');
  };
  thread.ondrop = (e) => {
    e.preventDefault();
    dragDepth = 0;
    dropOverlay.classList.add('hidden');
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) setPendingFile(file);
  };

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

  const chatAiBtn = el('button', 'chat-ai-btn');
  chatAiBtn.type = 'button';
  chatAiBtn.id = 'chatAiBtn';
  chatAiBtn.addEventListener('click', async () => {
    const id = state.activeConv;
    if (!id) return;
    const c = state.conversations.find((x) => x.id === id);
    if (!c) return;
    const currentlyPaused = !!c.ai_paused || (c.ai_paused_until && new Date(c.ai_paused_until).getTime() > Date.now());
    const nextPaused = !currentlyPaused;
    chatAiBtn.disabled = true;
    try {
      const res = await api('/api/conversations/' + encodeURIComponent(id) + '/ai', {
        method: 'POST',
        body: JSON.stringify({ paused: nextPaused }),
      });
      if (res.ok) {
        c.ai_paused = nextPaused ? 1 : 0;
        if (!nextPaused) c.ai_paused_until = null;
        c.ai_status = nextPaused ? 'conv_paused' : null;
        c.ai_status_at = new Date().toISOString();
        updateThreadHeader(c);
      }
    } finally { chatAiBtn.disabled = false; }
  });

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

  actions.appendChild(chatAiBtn);
  actions.appendChild(bf);
  actions.appendChild(infoBtn);
  head.appendChild(actions);
  thread.appendChild(head);

  // Live AI status strip — shows why the bot is (or isn't) replying, and since when
  const aiStatusBar = el('div', 'ai-status-bar hidden');
  aiStatusBar.id = 'chatAiStatus';
  thread.appendChild(aiStatusBar);

  // Ad referral attribution banner (shown automatically when customer clicked a Facebook/WhatsApp Ad)
  const adBanner = el('div', 'ad-banner hidden');
  adBanner.id = 'adBanner';
  thread.appendChild(adBanner);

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
      if (state.liveUnreadDividerShown) {
        state.liveUnreadDividerShown = false;
      }
    }
    updateScrollBottomBtn();
  }, { passive: true });

  wrap.appendChild(box);
  wrap.appendChild(scrollBtn);
  thread.appendChild(wrap);

  // 24h expired notice banner (toggled dynamically by updateThreadHeader)
  const winBanner = el('div', 'window-banner hidden');
  winBanner.id = 'windowBanner';
  winBanner.textContent = '⚠️ কাস্টমারের শেষ মেসেজের ২৪ ঘণ্টা পার হয়েছে — ফেসবুক সাধারণ মেসেজ আটকাতে পারে।';
  thread.appendChild(winBanner);

  // Composer Area (Quick Reply Popup + Media Preview + Composer Bar)
  const compArea = el('div', 'composer-area');

  // Floating Quick Replies Popup
  const qrPop = el('div', 'qr-popup hidden');
  qrPop.id = 'qrPopup';
  const qrHead = el('div', 'qr-popup-head');
  qrHead.appendChild(el('span', null, '⚡ Quick Replies (↑↓ বেছে নিন, Enter = বসান)'));
  const qrManage = el('button', 'qr-popup-manage', 'ম্যানেজ করুন');
  qrManage.type = 'button';
  qrManage.addEventListener('mousedown', (e) => { e.preventDefault(); openQrModal(); });
  qrHead.appendChild(qrManage);
  const qrPopList = el('div', 'qr-popup-list');
  qrPopList.id = 'qrPopupList';
  qrPop.appendChild(qrHead);
  qrPop.appendChild(qrPopList);
  compArea.appendChild(qrPop);

  // Pending Media Preview Bar
  const previewBar = el('div', 'media-preview-bar hidden');
  previewBar.id = 'mediaPreviewBar';
  compArea.appendChild(previewBar);

  // Composer (never destroyed during polling!)
  const comp = el('div', 'composer');

  const fileInput = el('input');
  fileInput.type = 'file';
  fileInput.id = 'fileInput';
  fileInput.className = 'hidden';
  fileInput.accept = 'image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.zip';
  fileInput.addEventListener('change', () => {
    const f = fileInput.files && fileInput.files[0];
    if (f) setPendingFile(f);
  });

  const attachBtn = el('button', 'composer-tool-btn');
  attachBtn.type = 'button';
  attachBtn.title = 'ছবি বা ফাইল পাঠান (অথবা পেস্ট/ড্র্যাগ করুন)';
  attachBtn.innerHTML = SVG.attach;
  attachBtn.addEventListener('click', () => fileInput.click());

  const qrBtn = el('button', 'composer-tool-btn');
  qrBtn.type = 'button';
  qrBtn.id = 'qrToggleBtn';
  qrBtn.title = 'Quick Replies / রেডিমেড উত্তর (অথবা / লিখুন)';
  qrBtn.innerHTML = SVG.bolt;
  qrBtn.addEventListener('click', () => {
    if (state.qrPopupOpen && state.qrMode === 'button') closeQrPopup();
    else {
      state.qrSelectedIdx = 0;
      renderQrPopup('', 'button', -1);
    }
  });

  const ta = el('textarea');
  ta.id = 'replyInput';
  ta.rows = 1;
  ta.placeholder = window.innerWidth < 600 ? 'মেসেজ লিখুন' : 'মেসেজ লিখুন... (/ = কুইক রিপ্লাই, ছবি পেস্ট করুন)';
  ta.value = state.drafts[conv.id] || '';

  const sendBtn = el('button', 'send-btn');
  sendBtn.id = 'sendBtn';
  sendBtn.type = 'button';
  sendBtn.title = 'পাঠান';
  sendBtn.innerHTML = SVG.send;

  const resizeTa = () => {
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 132) + 'px';
  };
  resizeTa();

  // Check if user is typing a /shortcut token
  const checkSlashTrigger = () => {
    const pos = ta.selectionStart || 0;
    const before = ta.value.slice(0, pos);
    const m = before.match(/(?:^|\s)\/([^\s]*)$/);
    if (m) {
      const slashStart = before.lastIndexOf('/');
      state.qrSelectedIdx = 0;
      renderQrPopup(m[1], 'slash', slashStart);
    } else if (state.qrPopupOpen && state.qrMode === 'slash') {
      closeQrPopup();
    }
  };

  ta.addEventListener('input', () => {
    if (state.activeConv) state.drafts[state.activeConv] = ta.value;
    syncSendButtonState();
    resizeTa();
    checkSlashTrigger();
  });

  ta.addEventListener('paste', (e) => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (const item of items) {
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          setPendingFile(file);
          break;
        }
      }
    }
  });

  ta.addEventListener('blur', () => {
    setTimeout(() => {
      if (state.qrPopupOpen && state.qrMode === 'slash') closeQrPopup();
    }, 150);
  });

  const doSend = async () => {
    const id = state.activeConv;
    const text = ta.value.trim();
    const file = state.pendingFile;
    if (!id || (!text && !file)) return;

    closeQrPopup();
    sendBtn.disabled = true;
    try {
      // 1. If a media file is attached, upload & send it first
      if (file) {
        const res = await fetch('/api/conversations/' + encodeURIComponent(id) + '/send-media', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-File-Type': file.type || 'application/octet-stream',
            'X-File-Name': encodeURIComponent(file.name || 'attachment'),
          },
          body: file,
        });
        if (res.status === 401) { showLogin(); return; }
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          alert('ফাইল পাঠানো যায়নি: ' + (data.error || 'অজানা ত্রুটি'));
          return;
        }
        clearPendingFile();
        if (data.message && state.activeConv === id) {
          appendMessagesIncremental([data.message], { forceScrollBottom: true, animateNew: true });
        }
      }

      // 2. If text (or caption) is present, send text message
      if (text) {
        const res = await api('/api/conversations/' + encodeURIComponent(id) + '/send', {
          method: 'POST',
          body: JSON.stringify({ text }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
          ta.value = '';
          state.drafts[id] = '';
          resizeTa();
          if (data.message && state.activeConv === id) {
            appendMessagesIncremental([data.message], { forceScrollBottom: true, animateNew: true });
          } else {
            await syncThreadMessages({ initial: false, forceScrollBottom: true });
          }
        } else {
          alert('পাঠানো যায়নি: ' + (data.error || 'অজানা ত্রুটি'));
        }
      }
      loadConversations();
    } finally {
      syncSendButtonState();
      ta.focus();
    }
  };

  sendBtn.addEventListener('click', doSend);
  ta.addEventListener('keydown', (e) => {
    if (state.qrPopupOpen && state.qrFiltered.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        state.qrSelectedIdx = (state.qrSelectedIdx + 1) % state.qrFiltered.length;
        renderQrPopup(
          state.qrMode === 'slash' ? ta.value.slice(state.qrSlashStart + 1, ta.selectionStart) : '',
          state.qrMode,
          state.qrSlashStart
        );
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        state.qrSelectedIdx = (state.qrSelectedIdx - 1 + state.qrFiltered.length) % state.qrFiltered.length;
        renderQrPopup(
          state.qrMode === 'slash' ? ta.value.slice(state.qrSlashStart + 1, ta.selectionStart) : '',
          state.qrMode,
          state.qrSlashStart
        );
        return;
      }
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
        e.preventDefault();
        applyQuickReply(state.qrFiltered[state.qrSelectedIdx]);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      doSend();
    }
  });

  comp.appendChild(fileInput);
  comp.appendChild(attachBtn);
  comp.appendChild(qrBtn);
  comp.appendChild(ta);
  comp.appendChild(sendBtn);
  compArea.appendChild(deskTools());
  compArea.appendChild(comp);
  thread.appendChild(compArea);

  syncSendButtonState();
  updateThreadHeader(conv);
}

function updateThreadHeader(conv) {
  const identity = $('#headIdentity');
  if (!identity) return;
  const ch = conv.channel || 'messenger';

  identity.innerHTML = '';
  identity.appendChild(avatarWithChannel(conv.customer_name, ch, 'sm'));

  const meta = el('div', 'head-meta');
  meta.appendChild(el('div', 'h-name', conv.customer_name || 'Unknown'));

  const sub = el('div', 'h-sub');
  sub.appendChild(channelPill(ch, conv.page_id));

  if (conv.lead_phone) {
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

  // 24-hour messaging window pill (Facebook Messenger only; WhatsApp has no 24h cap)
  const win = ch !== 'messenger' ? null : compute24hWindow(conv);
  if (win) {
    const icon = win.status === 'ok' ? '🟢' : win.status === 'warn' ? '🟡' : '🔴';
    const wp = el('span', 'window-pill ' + win.status, `${icon} ${win.label}`);
    wp.title = win.status === 'expired'
      ? 'কাস্টমারের শেষ মেসেজের ২৪ ঘণ্টা পার হয়ে গেছে'
      : 'ফেসবুকের ২৪-ঘণ্টা ফ্রি-রিপ্লাই উইন্ডো';
    sub.appendChild(wp);
  }

  const winBanner = $('#windowBanner');
  if (winBanner) {
    winBanner.classList.toggle('hidden', !(win && win.status === 'expired'));
  }

  const bfBtn = $('#backfillBtn');
  if (bfBtn) {
    bfBtn.classList.toggle('hidden', ch !== 'messenger');
  }

  // Update per-conversation AI toggle button
  const chatAiBtn = $('#chatAiBtn');
  if (chatAiBtn) {
    const globalOn = ch === 'practice' || !!(state.aiSettings && state.aiSettings.enabled);
    const chOn = ch === 'practice' || !!(state.aiChannelMap[conv.page_id] && state.aiChannelMap[conv.page_id].enabled);
    const handoverLeftMs = conv.ai_paused_until ? new Date(conv.ai_paused_until).getTime() - Date.now() : 0;
    const isPaused = !!conv.ai_paused;
    const inHandover = !isPaused && handoverLeftMs > 0;

    chatAiBtn.classList.remove('active', 'paused');
    if (isPaused) {
      chatAiBtn.classList.add('paused');
      chatAiBtn.textContent = '⏸ AI বন্ধ';
      chatAiBtn.title = 'এই চ্যাটে AI বন্ধ করা আছে (চালু করতে ক্লিক করুন)';
    } else if (inHandover) {
      const minsLeft = Math.max(1, Math.ceil(handoverLeftMs / 60000));
      chatAiBtn.classList.add('paused');
      chatAiBtn.textContent = `⏸ AI (${toBnDigits(minsLeft)} মিঃ)`;
      chatAiBtn.title = 'স্টাফ রিপ্লাই দেওয়ায় AI সাময়িক চুপ আছে (এখনই চালু করতে ক্লিক করুন)';
    } else if (globalOn && chOn) {
      chatAiBtn.classList.add('active');
      chatAiBtn.textContent = '🤖 AI চালু';
      chatAiBtn.title = 'এই চ্যাটে AI অটো-রিপ্লাই চালু আছে (বন্ধ করতে ক্লিক করুন)';
    } else {
      chatAiBtn.textContent = '🤖 AI নিষ্ক্রিয়';
      chatAiBtn.title = 'এই চ্যানেল বা গ্লোবাল AI সেটিংস বন্ধ আছে (AI বট ট্যাব থেকে চালু করুন)';
    }
  }

  updateDesk(conv);
  renderAiStatusBar(conv);

  // Update Ad Attribution Banner
  const adBanner = $('#adBanner');
  if (adBanner) {
    if (conv.ad_title || conv.ad_id || conv.ad_url) {
      adBanner.innerHTML = '';
      if (conv.ad_photo) {
        const img = el('img');
        img.src = mediaUrl(conv.ad_photo);
        img.alt = 'অ্যাড';
        adBanner.appendChild(img);
      }
      const info = el('div', 'ad-banner-info');
      info.appendChild(el('div', 'ad-banner-title', '📢 অ্যাড থেকে নক করেছে: ' + (conv.ad_title || 'Facebook/WhatsApp Ad')));
      const metaParts = [];
      if (conv.ad_id) metaParts.push('Ad ID: ' + conv.ad_id);
      if (conv.ad_source) metaParts.push(conv.ad_source === 'ctwa' ? 'Click-to-WhatsApp Ad' : conv.ad_source === 'ctm_webhook' ? 'Click-to-Messenger Ad' : 'Ad / Post Share');
      if (metaParts.length) info.appendChild(el('div', 'ad-banner-meta', metaParts.join(' • ')));
      adBanner.appendChild(info);
      if (conv.ad_url && /^https?:\/\//i.test(conv.ad_url)) {
        const a = el('a', null, 'অ্যাড দেখুন ↗');
        a.href = conv.ad_url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        adBanner.appendChild(a);
      }
      adBanner.classList.remove('hidden');
    } else {
      adBanner.classList.add('hidden');
    }
  }

  meta.appendChild(sub);
  identity.appendChild(meta);
}

// ---------- rendering messages (zero-jump diffing) ----------
function mediaUrl(u) {
  if (!u) return '';
  if (u.startsWith('/api/') || u.startsWith('/pub/')) return u;
  return '/api/media?u=' + encodeURIComponent(u);
}

const isFacebookUrl = (url) => { try { return /^(?:(?:www|m|web|business)\.)?(?:facebook|messenger)\.com$|^fb\.watch$/.test(new URL(url).hostname); } catch { return false; } };
const hostOf = (url) => { try { return new URL(url).hostname; } catch { return url; } };
// `fromCustomer`: a stranger sent it, so leaving for an unknown site takes a second look.
function appendLinkifiedText(parent, text, fromCustomer) {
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
    if (fromCustomer && !isFacebookUrl(a.href)) {
      a.addEventListener('click', (e) => {
        if (!confirm(`এই লিংকটা ফেসবুকের নয়: ${hostOf(a.href)}\n\nচেনা না হলে খুলবেন না, আর সেখানে কখনো পাসওয়ার্ড বা কোড দেবেন না। তবু খুলবেন?`)) e.preventDefault();
      });
    }
    parent.appendChild(a);
    lastIdx = urlRe.lastIndex;
  }
  if (lastIdx < text.length) {
    parent.appendChild(document.createTextNode(text.slice(lastIdx)));
  }
}

function attachmentNode(att) {
  if (att.type === 'product_cards') return productCardsNode(att);
  if (att.type === 'options') return optionsNode(att);
  if (att.type === 'order_form') return orderFormNode(att);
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
  } else if (mime.startsWith('audio') || /^audioclip/i.test(att.name || '')) {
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
    link.href = att.name && proxied.startsWith('/api/media') ? `${proxied}&name=${encodeURIComponent(att.name)}` : proxied;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    wrap.appendChild(link);
  }
  return wrap;
}

function isSameGroup(prev, curr) {
  if (!prev || !curr) return false;
  if (Boolean(prev.from_page) !== Boolean(curr.from_page)) return false;
  if ((prev.sender_type || '') !== (curr.sender_type || '') || (prev.staff || '') !== (curr.staff || '')) return false;
  if (dateKey(prev.created_time) !== dateKey(curr.created_time)) return false;
  const diffMs = Math.abs(new Date(curr.created_time) - new Date(prev.created_time));
  return diffMs < 3 * 60 * 1000; // within 3 minutes
}

const TAG_LABEL = { bot: '🤖 বট', admin: '👤 এডমিন', nudge: '🔔 অটো' };
// Facebook system notices + automation notes that land page-side but aren't human replies.
const SYSTEM_MSG_RE = /\breplied to (an|your) ad\b|\bfollowed your Page\b|would like to send you messages|564030381383143|Auto-label added|Lead stage set to/i;

function buildMessageRow(m, prevMsg, isNew) {
  const isSystemStory = m.sender_type === 'system'
    || (m.from_page && SYSTEM_MSG_RE.test(m.text || ''));
  if (isSystemStory) {
    const note = el('div', 'msg-row system');
    note.dataset.mid = m.mid;
    note.appendChild(el('span', 'sys-note', 'ℹ️ ' + (m.text || 'সিস্টেম নোটিশ')));
    return note;
  }
  const dir = m.from_page ? 'out' : 'in';
  const samePrev = isSameGroup(prevMsg, m);
  let cls = `msg-row ${dir}`;
  if (samePrev) cls += ' same-prev';
  if (isNew) cls += ' is-new';

  const row = el('div', cls);
  row.dataset.mid = m.mid;

  const bubble = el('div', 'msg');

  if (m.from_page && !samePrev && TAG_LABEL[m.sender_type]) {
    bubble.appendChild(el('div', 'msg-tag ' + m.sender_type, m.staff ? '👤 ' + m.staff : TAG_LABEL[m.sender_type]));
  }

  const atts = Array.isArray(m.attachments) ? m.attachments : [];
  if (m.quoted) bubble.appendChild(quoteNode(m.quoted));
  for (const att of atts) if (att.type !== 'options' && att.type !== 'order_form') bubble.appendChild(attachmentNode(att));
  for (const u of m.understood || []) bubble.appendChild(understoodNode(u));
  if (m.text) {
    const txt = el('span', 'msg-text');
    appendLinkifiedText(txt, m.text, !m.from_page);
    bubble.appendChild(txt);
  }
  for (const att of atts) if (att.type === 'options' || att.type === 'order_form') bubble.appendChild(attachmentNode(att));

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
    const active = state.conversations.find((c) => c.id === id);
    if (active) updateThreadHeader(active);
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
  const ch = conv.channel || 'messenger';
  prof.appendChild(avatarWithChannel(conv.customer_name, ch, 'lg'));
  prof.appendChild(el('h3', null, conv.customer_name || 'Unknown'));
  if (conv.page_id) {
    prof.appendChild(channelPill(ch, conv.page_id));
  }
  drawer.appendChild(prof);
  drawer.appendChild(orderPanelNode(conv));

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

  const drawerValues = () => ({
    customer_name: nameIn.value.trim(),
    phone: phoneIn.value.trim(),
    address: addrIn.value.trim(),
    note: noteIn.value.trim(),
    status: statusSel.value,
  });
  let opened = drawerValues();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!conv.lead_id) return;
    saveBtn.disabled = true;
    statusMsg.textContent = '';
    // Only what was edited here: the agent may have filled the rest in since this opened.
    const now = drawerValues();
    const changed = Object.fromEntries(Object.entries(now).filter(([k, v]) => v !== opened[k]));
    try {
      const res = await api('/api/leads/' + conv.lead_id, { method: 'PATCH', body: JSON.stringify(changed) });
      if (res.ok) {
        opened = now;
        if ('phone' in changed) conv.lead_phone = now.phone;
        if ('address' in changed) conv.lead_address = now.address;
        if ('note' in changed) conv.lead_note = now.note;
        if ('status' in changed) conv.lead_status = now.status;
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

// Full conversation export (all history). Slow — give the user feedback while it runs.
const exportConvosBtn = $('#exportConvos');
if (exportConvosBtn) {
  exportConvosBtn.addEventListener('click', () => {
    if (exportConvosBtn.dataset.busy === '1') return;
    const label = exportConvosBtn.textContent;
    exportConvosBtn.dataset.busy = '1';
    exportConvosBtn.textContent = '⏳ তৈরি হচ্ছে… একটু সময় লাগবে';
    setTimeout(() => {
      exportConvosBtn.textContent = label;
      exportConvosBtn.dataset.busy = '';
    }, 10000);
  });
}

async function loadOrdersSilently() { try { await loadLeads(); } catch {} }

// News must not wipe what someone is typing: the list waits for them to leave the field,
// and a row with changes not saved yet stays as it is.
let leadsWaiting = false;
const typingInLeads = () => $('#leadRows').contains(document.activeElement) && document.activeElement.matches('input, textarea, select');
function refreshLeads() {
  if (typingInLeads()) leadsWaiting = true;
  else loadLeads();
}
$('#leadRows').addEventListener('focusout', () => setTimeout(() => { if (leadsWaiting && !typingInLeads()) loadLeads(); }));
$('#leadRows').addEventListener('input', (e) => { e.target.closest('tr').dataset.unsaved = '1'; });

async function loadLeads() {
  leadsWaiting = false;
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
  const unsaved = new Map([...tb.children].filter((tr) => tr.dataset.unsaved).map((tr) => [tr.dataset.id, tr]));
  tb.replaceChildren(...rows.map((r) => unsaved.get(String(r.id)) || leadRow(r)));
}

const CRM_STAGES = { placed: '', confirmed: '✅ কনফার্ম', shipped: '🚚 কুরিয়ারে', delivered: '📦 ডেলিভার্ড', cancelled: '❌ বাতিল' };
function leadRow(r) {
  const tr = el('tr');
  tr.dataset.id = r.id;
  const whose = r.customer_name || 'ক্রেতা';
  const name = el('input'); name.value = r.customer_name || ''; name.setAttribute('aria-label', 'নাম: ' + whose);
  const phone = el('input'); phone.value = r.phone || ''; phone.placeholder = '01…'; phone.setAttribute('aria-label', 'ফোন: ' + whose);
  const addr = el('textarea'); addr.rows = 2; addr.value = r.address || ''; addr.setAttribute('aria-label', 'ঠিকানা: ' + whose);
  const note = el('textarea'); note.rows = 2; note.value = r.note || ''; note.setAttribute('aria-label', 'নোট: ' + whose);
  const qty = el('input'); qty.type = 'number'; qty.min = '1'; qty.value = r.qty || 1; qty.title = 'কয় পিস'; qty.style.width = '64px';
  const size = el('input'); size.value = r.size || ''; size.placeholder = 'সাইজ'; size.title = size.value; size.style.width = '64px'; size.style.marginTop = '4px';
  const sel = el('select'); sel.setAttribute('aria-label', 'অর্ডারের অবস্থা: ' + whose);
  for (const [v, label] of STATUSES) {
    const o = el('option', null, label); o.value = v;
    if ((r.status || 'new') === v) o.selected = true;
    sel.appendChild(o);
  }
  const tdPage = el('td'); tdPage.appendChild(el('span', 'muted', pageName(r.page_id)));
  const tdName = el('td');
  const who = el('div', 'lead-who');
  who.appendChild(avatarEl(r.customer_name, 'sm'));
  who.appendChild(name);
  tdName.appendChild(who);
  const tdPhone = el('td'); tdPhone.appendChild(phone);
  const tdAddr = el('td'); tdAddr.appendChild(addr);
  const tdQty = el('td', 'qty-cell'); tdQty.append(qty, size);
  const tdAd = el('td');
  if (r.ad_title || r.ad_id) {
    tdAd.appendChild(el('span', 'pill ad', '📢 ' + (r.ad_title || ('Ad #' + r.ad_id))));
  } else {
    tdAd.appendChild(el('span', 'muted', '—'));
  }
  const tdStatus = el('td', 'st st-' + (r.status || 'new')); tdStatus.appendChild(sel);
  sel.addEventListener('change', () => { tdStatus.className = 'st st-' + sel.value; });
  const tdNote = el('td'); tdNote.appendChild(note);
  const tdLast = el('td'); tdLast.appendChild(el('span', 'muted', fmtListTime(r.last_message_at)));
  const tdSave = el('td', 'save-cell');
  const btn = el('button', 'save', 'সেভ');
  const flash = el('span', 'saved-flash');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      const res = await api('/api/leads/' + r.id, {
        method: 'PATCH',
        body: JSON.stringify({
          customer_name: name.value,
          phone: phone.value,
          address: addr.value,
          qty: Math.max(1, Math.floor(Number(qty.value)) || 1),
          size: size.value.trim(),
          note: note.value,
          status: sel.value,
        }),
      });
      if (!res.ok) { alert((await res.json().catch(() => ({}))).error || 'সেভ করা যায়নি'); return; }
      delete tr.dataset.unsaved;
      flash.textContent = '✔';
      setTimeout(() => (flash.textContent = ''), 1500);
    } finally { btn.disabled = false; }
  });
  tdSave.appendChild(btn); tdSave.appendChild(flash);

  // CRM order status + manual push
  const crmWrap = el('div', 'crm-cell');
  const crmStatus = el('span', 'crm-status');
  const renderCrm = () => {
    const stage = CRM_STAGES[r.crm_stage] ?? r.crm_status;
    crmStatus.textContent = (r.order_id ? '🧾 #' + String(r.order_id).slice(-8) + (stage ? ' ' + stage : '') : '')
      + (r.crm_error ? (r.crm_due ? ' ⏳ CRM-এ যায়নি, আবার চেষ্টা হবে' : ' ⚠️ CRM-এ যায়নি') : '');
    crmStatus.title = r.crm_error || (r.order_id ? ('CRM অর্ডার: ' + r.order_id + (r.crm_amount ? ' • ' + r.crm_amount + '৳' : '')) : '');
  };
  renderCrm();
  const crmBtn = el('button', 'ghost crm-sync', r.order_id ? '↻ CRM সিংক' : '🧾 CRM-এ পাঠাও');
  crmBtn.addEventListener('click', async () => {
    crmBtn.disabled = true;
    const old = crmBtn.textContent;
    crmBtn.textContent = '⏳…';
    try {
      const res = await api('/api/leads/' + r.id + '/sync', { method: 'POST', body: JSON.stringify({}) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { flash.textContent = ''; crmBtn.textContent = old; alert(d.error || 'CRM-এ পাঠানো যায়নি'); return; }
      r.order_id = d.orderId || r.order_id;
      if (d.amount != null) r.crm_amount = d.amount;
      r.crm_error = null;
      renderCrm();
      crmBtn.textContent = '↻ CRM সিংক';
      flash.textContent = '✔ CRM';
      setTimeout(() => (flash.textContent = ''), 1800);
    } finally { crmBtn.disabled = false; }
  });
  crmWrap.appendChild(crmStatus);
  crmWrap.appendChild(crmBtn);
  tdSave.appendChild(crmWrap);

  tr.append(tdPage, tdName, tdPhone, tdAddr, tdQty, tdAd, tdStatus, tdNote, tdLast, tdSave);
  return tr;
}

// ---------- boot ----------
(async function init() {
  try {
    const res = await fetch('/api/me');
    const d = await res.json();
    // TikTok's login comes back to the tab it was started from.
    if (d.authed) showApp(d.user).then(() => { if (new URLSearchParams(location.search).get('tab') === 'pages') { history.replaceState(null, '', '/'); switchTab('pages'); } });
    else showLogin();
  } catch { showLogin(); }
})();
