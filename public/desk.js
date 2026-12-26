// The tools above the message box: send products, let the AI draft or summarise, put a chat
// away for later or finish it. Also the search that looks inside every message.
// Loaded before app.js; it uses app.js helpers ($, el, api, state …) only when called.

const activeChat = () => state.conversations.find((c) => c.id === state.activeConv);
const chatPath = (id, end) => `/api/conversations/${encodeURIComponent(id)}/${end}`;

function deskButton(label, onClick, cls = '') {
  const b = el('button', 'desk-btn ' + cls, label);
  b.type = 'button';
  b.addEventListener('click', () => onClick(b));
  return b;
}

function deskTools() {
  const wrap = el('div', 'desk');
  wrap.id = 'desk';
  const panel = el('div', 'desk-panel hidden');
  panel.id = 'deskPanel';
  const row = el('div', 'desk-row');
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', 'চ্যাটের কাজ');
  row.append(
    deskButton('🛍 পণ্য পাঠান', openPicker),
    deskButton('✨ উত্তর লিখে দাও', draftReply),
    deskButton('📋 সারাংশ', openSummary),
    deskButton('⏰ পরে দেখব', openLater),
    deskButton('✓ কাজ শেষ', finishChat, 'desk-done'),
  );
  wrap.append(panel, row);
  return wrap;
}

// The finish button turns into "bring back" once a chat is put away.
function updateDesk(conv) {
  const wrap = $('#desk');
  if (!wrap) return;
  wrap.classList.toggle('hidden', conv.channel === 'practice');
  const away = conv.folder === 'done' || conv.folder === 'later';
  wrap.querySelector('.desk-done').textContent = away ? '↩ ইনবক্সে ফেরান' : '✓ কাজ শেষ';
}

// ---- the panel ----
let deskOpener = null;
function openPanel(title, body, opener) {
  const panel = $('#deskPanel');
  const head = el('div', 'desk-head');
  head.appendChild(el('strong', null, title));
  const close = el('button', 'icon-btn', '×');
  close.type = 'button';
  close.setAttribute('aria-label', 'বন্ধ করুন');
  close.addEventListener('click', closePanel);
  head.appendChild(close);
  panel.replaceChildren(head, body);
  panel.classList.remove('hidden');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', title);
  deskOpener = opener || deskOpener;
}
function closePanel() {
  const panel = $('#deskPanel');
  if (!panel || panel.classList.contains('hidden')) return;
  panel.classList.add('hidden');
  if (deskOpener) deskOpener.focus();
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePanel(); });

const deskNote = (text, bad) => {
  const p = el('p', bad ? 'err' : 'muted', text);
  p.setAttribute('role', bad ? 'alert' : 'status');
  return p;
};

// ---- products ----
async function openPicker(opener) {
  const conv = activeChat();
  if (!conv) return;
  if (!shopState.products.length) await loadShop();
  if (state.activeConv !== conv.id) return; // another chat was opened meanwhile
  const list = shopState.products.filter((p) => p.active && (!p.page_ids.length || p.page_ids.includes(conv.page_id)));
  const body = el('div', 'desk-body');
  if (!list.length) {
    body.appendChild(deskNote('এই চ্যানেলের জন্য কোনো প্রোডাক্ট নেই। প্রোডাক্ট ট্যাব থেকে যোগ করুন।'));
    return openPanel('পণ্য পাঠান', body, opener);
  }
  const chosen = new Set();
  const send = el('button', 'btn-primary', 'পাঠান');
  send.type = 'button';
  send.disabled = true;
  const find = el('input', 'desk-find');
  find.type = 'search';
  find.placeholder = 'পণ্যের নাম দিয়ে খুঁজুন';
  find.setAttribute('aria-label', find.placeholder);
  const grid = el('div', 'desk-grid');
  const draw = () => {
    const q = find.value.trim().toLowerCase();
    const seen = list.filter((p) => (p.name + ' ' + (p.code || '')).toLowerCase().includes(q));
    grid.replaceChildren(...(seen.length ? seen.map((p) => {
      const b = el('button', 'desk-card' + (chosen.has(p.id) ? ' on' : ''));
      b.type = 'button';
      b.setAttribute('aria-pressed', chosen.has(p.id));
      const photo = p.files.find((f) => !isClip(f));
      if (photo) {
        const img = el('img');
        img.src = productFile(photo);
        img.alt = '';
        img.loading = 'lazy';
        b.appendChild(img);
      }
      b.append(el('span', 'desk-card-name', p.name), el('span', 'desk-card-price', p.price ? taka(p.price) : ''));
      b.addEventListener('click', () => {
        if (chosen.has(p.id)) chosen.delete(p.id); else if (chosen.size < 10) chosen.add(p.id);
        b.classList.toggle('on', chosen.has(p.id));
        b.setAttribute('aria-pressed', chosen.has(p.id));
        send.disabled = !chosen.size;
        send.textContent = chosen.size ? `${toBnDigits(chosen.size)}টা পাঠান` : 'পাঠান';
      });
      return b;
    }) : [deskNote('এই নামে কোনো পণ্য নেই।')]));
  };
  find.addEventListener('input', draw);
  const status = el('div');
  send.addEventListener('click', async () => {
    send.disabled = true;
    status.replaceChildren(deskNote('পাঠানো হচ্ছে…'));
    try {
      await postJson(chatPath(conv.id, 'send-products'), { product_ids: [...chosen] });
      closePanel();
      loadConversations();
    } catch (e) { status.replaceChildren(deskNote(e.message, true)); send.disabled = false; }
  });
  const foot = el('div', 'desk-foot');
  foot.append(el('span', 'muted', 'ক্রেতা ছবি, দাম আর অর্ডারের বাটন পাবেন।'), send);
  draw();
  body.append(find, grid, status, foot);
  openPanel('পণ্য পাঠান', body, opener);
  find.focus();
}

// ---- AI help ----
async function draftReply(btn) {
  const conv = activeChat();
  const box = $('#replyInput');
  if (!conv || (box.value.trim() && !confirm('লেখার ঘরে যা আছে তা বদলে যাবে। বদলাব?'))) return;
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = '✨ লিখছি…';
  try {
    const { text } = await postJson(chatPath(conv.id, 'assist'), { kind: 'draft' });
    state.drafts[conv.id] = text;
    if (state.activeConv === conv.id) {
      const ta = $('#replyInput');
      ta.value = text;
      ta.dispatchEvent(new Event('input'));
      ta.focus();
    }
  } catch (e) {
    const body = el('div', 'desk-body');
    body.appendChild(deskNote(e.message, true));
    openPanel('উত্তর লেখা যায়নি', body, btn);
  } finally { btn.disabled = false; btn.textContent = label; }
}

function openSummary(opener) {
  const conv = activeChat();
  if (!conv) return;
  const out = el('div', 'desk-answer');
  out.setAttribute('aria-live', 'polite');
  const run = async (body) => {
    out.replaceChildren(deskNote('চ্যাটটা পড়ছি…'));
    ask.disabled = true;
    try { out.replaceChildren(el('p', null, (await postJson(chatPath(conv.id, 'assist'), body)).text)); }
    catch (e) { out.replaceChildren(deskNote(e.message, true)); }
    finally { ask.disabled = false; }
  };
  const form = el('form', 'desk-ask');
  const input = el('input');
  input.placeholder = 'এই চ্যাট নিয়ে কিছু জানতে চান?';
  input.setAttribute('aria-label', input.placeholder);
  const ask = el('button', 'btn-primary', 'জিজ্ঞেস করুন');
  ask.type = 'submit';
  form.append(input, ask);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (input.value.trim()) run({ kind: 'ask', question: input.value.trim() });
  });
  const body = el('div', 'desk-body');
  body.append(out, form);
  openPanel('চ্যাটের সারাংশ', body, opener);
  run({ kind: 'summary' });
}

// ---- done / later ----
async function moveChat(folder, remindAt) {
  const conv = activeChat();
  if (!conv) return;
  await postJson(chatPath(conv.id, 'folder'), { folder, remind_at: remindAt && remindAt.toISOString() });
  conv.folder = folder;
  conv.remind_at = remindAt ? remindAt.toISOString() : null;
  state.lastConvSig = '';
  closePanel();
  renderConvList();
  updateDesk(conv);
}

function finishChat(btn) {
  const conv = activeChat();
  if (!conv) return;
  const away = conv.folder === 'done' || conv.folder === 'later';
  btn.disabled = true;
  moveChat(away ? 'open' : 'done').catch((e) => alert(e.message)).finally(() => { btn.disabled = false; });
}

function openLater(opener) {
  const at = (days, hour) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(hour, 0, 0, 0); return d; };
  const choices = [['১ ঘণ্টা পরে', new Date(Date.now() + 3600_000)], ['আজ সন্ধ্যা ৭টায়', at(0, 19)], ['কাল সকাল ১০টায়', at(1, 10)], ['৩ দিন পরে', at(3, 10)]]
    .filter(([, d]) => d > Date.now());
  const err = el('div');
  const go = (d) => moveChat('later', d).catch((e) => err.replaceChildren(deskNote(e.message, true)));
  const body = el('div', 'desk-body');
  const row = el('div', 'desk-times');
  row.append(...choices.map(([label, d]) => deskButton(label, () => go(d))));
  const form = el('form', 'desk-ask');
  const input = el('input');
  input.type = 'datetime-local';
  input.required = true;
  input.setAttribute('aria-label', 'নিজের পছন্দের সময়');
  const ok = el('button', 'btn-primary', 'ঠিক আছে');
  ok.type = 'submit';
  form.append(input, ok);
  form.addEventListener('submit', (e) => { e.preventDefault(); go(new Date(input.value)); });
  body.append(deskNote('সময় হলে চ্যাটটা সবার উপরে চলে আসবে। তার আগে ক্রেতা লিখলে তখনই ফিরবে।'), row, form, err);
  openPanel('কখন মনে করাব?', body, opener);
  row.firstChild.focus();
}

// ---- search inside every message ----
let searchTimer = null;
function searchEverywhere(q) {
  clearTimeout(searchTimer);
  state.searchHits = new Map();
  if ([...q].length < 2) return;
  searchTimer = setTimeout(async () => {
    try {
      const hits = await (await api('/api/search?q=' + encodeURIComponent(q))).json();
      if (state.searchQuery !== q) return; // typed on meanwhile
      state.searchHits = new Map(hits.map((h) => [h.id, h.snippet]));
      state.lastConvSig = '';
      renderConvList();
    } catch {}
  }, 250);
}

// Put-away chats stay out of the ordinary list, but a search looks everywhere.
function inFolder(c) {
  if (state.convFilter === 'later' || state.convFilter === 'done') return c.folder === state.convFilter;
  return !!state.searchQuery || !['later', 'done'].includes(c.folder);
}
