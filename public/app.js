// Aroshi Inbox — frontend (vanilla JS, no build step).
const $ = (s) => document.querySelector(s);
const el = (t, cls, txt) => {
  const e = document.createElement(t);
  if (cls) e.className = cls;
  if (txt != null) e.textContent = txt;
  return e;
};

let state = {
  activeConv: null,
  conversations: [],
  threadTimer: null,
  listTimer: null,
  pages: [],
  pageMap: {},
  pageFilter: 'all',
};

function pageName(id) { return state.pageMap[id] || id || ''; }

const AV_COLORS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#14b8a6', '#ef4444', '#f97316', '#06b6d4'];
function avatarEl(name, small) {
  const n = (name || '?').trim();
  const parts = n.split(/\s+/).filter(Boolean);
  let ini = ((parts[0] ? parts[0][0] : '') + (parts[1] ? parts[1][0] : '')) || '?';
  ini = ini.toUpperCase();
  let h = 0; for (let i = 0; i < n.length; i++) h = (h * 31 + n.charCodeAt(i)) >>> 0;
  const a = el('div', 'avatar' + (small ? ' sm' : ''), ini);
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

// ---------- auth ----------
function showLogin() {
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
    const o = el('option', null, p.name); o.value = p.id; sel.appendChild(o);
  }
  sel.style.display = state.pages.length > 1 ? '' : 'none';
}

$('#pageFilter').addEventListener('change', () => {
  state.pageFilter = $('#pageFilter').value;
  loadConversations();
  loadLeads();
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
document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    const tab = btn.dataset.tab;
    $('#tab-inbox').classList.toggle('hidden', tab !== 'inbox');
    $('#tab-orders').classList.toggle('hidden', tab !== 'orders');
    $('#tab-pages').classList.toggle('hidden', tab !== 'pages');
    if (tab === 'orders') loadLeads();
    if (tab === 'pages') loadPagesAdmin();
  });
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
    const tr = el('tr'); const td = el('td', 'muted', 'এখনো কোনো পেজ যোগ করা হয়নি।');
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
    window.scrollTo(0, 0);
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

// ---------- inbox ----------
function startInbox() {
  loadConversations();
  clearInterval(state.listTimer);
  state.listTimer = setInterval(loadConversations, 5000);
}

function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay
    ? d.toLocaleTimeString('bn-BD', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('bn-BD', { day: '2-digit', month: 'short' });
}

async function loadConversations() {
  try {
    const res = await api('/api/conversations?page=' + encodeURIComponent(state.pageFilter));
    const list = await res.json();
    state.conversations = list;
    renderConvList();
  } catch {}
}

function renderConvList() {
  const box = $('#convList');
  box.innerHTML = '';
  for (const c of state.conversations) {
    let cls = 'conv' + (c.id === state.activeConv ? ' active' : '');
    if (c.unread) cls += ' has-unread';
    const d = el('div', cls);
    d.appendChild(avatarEl(c.customer_name));
    const main = el('div', 'conv-main');
    const row1 = el('div', 'row1');
    row1.appendChild(el('span', 'name', c.customer_name || 'Unknown'));
    row1.appendChild(el('span', 'time', fmtTime(c.last_message_at)));
    main.appendChild(row1);
    const prev = (c.last_from_page ? 'আপনি: ' : '') + (c.last_message_text || '');
    main.appendChild(el('div', 'prev', prev));
    const badges = el('div', 'badges');
    if (state.pages.length > 1 && state.pageFilter === 'all' && c.page_id) {
      badges.appendChild(el('span', 'pill page', pageName(c.page_id)));
    }
    if (c.lead_phone) badges.appendChild(el('span', 'pill phone', '📞 ' + c.lead_phone));
    if (c.unread) badges.appendChild(el('span', 'pill unread', 'নতুন ' + c.unread));
    if (badges.children.length) main.appendChild(badges);
    d.appendChild(main);
    d.addEventListener('click', () => openThread(c.id));
    box.appendChild(d);
  }
}

async function openThread(id) {
  state.activeConv = id;
  renderConvList();
  $('.inbox').classList.add('show-thread');
  await renderThread();
  clearInterval(state.threadTimer);
  state.threadTimer = setInterval(renderThread, 5000);
}

function mediaUrl(u) { return '/api/media?u=' + encodeURIComponent(u); }

function attachmentNode(att) {
  const wrap = document.createDocumentFragment();
  const mime = (att.mime_type || '').toLowerCase();
  const url =
    (att.image_data && (att.image_data.url || att.image_data.preview_url)) ||
    (att.video_data && (att.video_data.url || att.video_data.preview_url)) ||
    att.file_url ||
    att.url;
  if (!url) {
    wrap.appendChild(el('div', null, '[অ্যাটাচমেন্ট]'));
    return wrap;
  }
  if (mime.startsWith('image') || att.image_data) {
    const img = el('img');
    img.src = mediaUrl(url);
    img.loading = 'lazy';
    wrap.appendChild(img);
  } else if (mime.startsWith('audio')) {
    const a = el('audio'); a.controls = true; a.src = mediaUrl(url); wrap.appendChild(a);
  } else if (mime.startsWith('video') || att.video_data) {
    const v = el('video'); v.controls = true; v.src = mediaUrl(url); wrap.appendChild(v);
  } else {
    const link = el('a', null, att.name || 'ফাইল'); link.href = mediaUrl(url); link.target = '_blank';
    wrap.appendChild(link);
  }
  return wrap;
}

async function renderThread() {
  const id = state.activeConv;
  if (!id) return;
  let msgs = [];
  try {
    const res = await api('/api/conversations/' + encodeURIComponent(id) + '/messages');
    msgs = await res.json();
  } catch { return; }
  if (state.activeConv !== id) return;

  const conv = state.conversations.find((c) => c.id === id) || {};
  const thread = $('#thread');
  const atBottom = isThreadAtBottom();
  thread.innerHTML = '';

  const head = el('div', 'thread-head');
  head.appendChild(avatarEl(conv.customer_name, true));
  head.appendChild(el('div', 'h-name', conv.customer_name || 'Unknown'));
  if (state.pages.length > 1 && conv.page_id) head.appendChild(el('span', 'pill page', pageName(conv.page_id)));
  if (conv.lead_phone) head.appendChild(el('span', 'pill phone', '📞 ' + conv.lead_phone));
  head.appendChild(el('div', 'spacer'));
  const bf = el('button', 'ghost', '↻ পুরোনো মেসেজ');
  bf.addEventListener('click', async () => {
    bf.disabled = true;
    try { await api('/api/conversations/' + encodeURIComponent(id) + '/backfill', { method: 'POST' }); await renderThread(); }
    finally { bf.disabled = false; }
  });
  const back = el('button', 'ghost', '← তালিকা');
  back.addEventListener('click', () => { $('.inbox').classList.remove('show-thread'); });
  head.appendChild(bf);
  head.appendChild(back);
  thread.appendChild(head);

  const box = el('div', 'msgs');
  box.id = 'msgs';
  for (const m of msgs) {
    const b = el('div', 'msg ' + (m.from_page ? 'out' : 'in'));
    if (m.text) b.appendChild(document.createTextNode(m.text));
    if (m.attachments && Array.isArray(m.attachments)) {
      for (const att of m.attachments) b.appendChild(attachmentNode(att));
    }
    b.appendChild(el('span', 'mt', fmtTime(m.created_time)));
    box.appendChild(b);
  }
  thread.appendChild(box);

  const comp = el('div', 'composer');
  const ta = el('textarea');
  ta.placeholder = 'উত্তর লিখুন... (Enter = পাঠান, Shift+Enter = নতুন লাইন)';
  const sendBtn = el('button', null, 'পাঠান');
  const doSend = async () => {
    const text = ta.value.trim();
    if (!text) return;
    sendBtn.disabled = true;
    try {
      const res = await api('/api/conversations/' + encodeURIComponent(id) + '/send', {
        method: 'POST', body: JSON.stringify({ text }),
      });
      if (res.ok) { ta.value = ''; await renderThread(); scrollThreadBottom(); }
      else { const d = await res.json().catch(() => ({})); alert('পাঠানো যায়নি: ' + (d.error || '')); }
    } finally { sendBtn.disabled = false; }
  };
  sendBtn.addEventListener('click', doSend);
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); doSend(); }
  });
  comp.appendChild(ta);
  comp.appendChild(sendBtn);
  thread.appendChild(comp);

  if (atBottom) scrollThreadBottom();
}

function isThreadAtBottom() {
  const box = $('#msgs');
  if (!box) return true;
  return box.scrollHeight - box.scrollTop - box.clientHeight < 80;
}
function scrollThreadBottom() {
  const box = $('#msgs');
  if (box) box.scrollTop = box.scrollHeight;
}

// ---------- orders ----------
const STATUSES = [
  ['new', 'নতুন'], ['contacted', 'কল করা হয়েছে'], ['confirmed', 'কনফার্মড'],
  ['done', 'সম্পন্ন'], ['cancelled', 'বাতিল'],
];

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
  $('#leadCount').textContent = rows.length + ' টি';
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
  const tdLast = el('td'); tdLast.appendChild(el('span', 'muted', fmtTime(r.last_message_at)));
  const tdSave = el('td', 'save-cell');
  const btn = el('button', 'save', 'সেভ');
  const flash = el('span', 'saved-flash');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      await api('/api/leads/' + r.id, {
        method: 'PATCH',
        body: JSON.stringify({
          customer_name: name.value, phone: phone.value, address: addr.value,
          note: note.value, status: sel.value,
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
