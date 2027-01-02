// Products tab, practice chat, and how product cards / buttons / orders look in a chat.
// Loaded before app.js; it uses app.js helpers ($, el, api, state …) only when called.
const shopState = { shop: null, products: [], editing: null, files: [] };

const AGENT_MODES = [
  ['off', 'বন্ধ', 'এখনকার বট আগের মতোই সবাইকে উত্তর দেয়।'],
  ['practice', 'প্র্যাকটিস', 'এজেন্ট শুধু টেস্ট চ্যাটে উত্তর দেয়। বাকি সবাইকে এখনকার বট।'],
  ['live', 'লাইভ', 'এজেন্ট সব কাস্টমারকে উত্তর দেয়, যে চ্যানেলে প্রোডাক্ট আছে।'],
];

// Sends JSON and returns the answer, or throws with the server's own message.
async function postJson(url, body, method = 'POST') {
  const res = await api(url, { method, body: JSON.stringify(body || {}) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'কাজটা হয়নি, আবার চেষ্টা করুন');
  return data;
}

const productFile = (f) => '/pub/products/' + encodeURIComponent(f);
const isClip = (f) => f.endsWith('.mp4');
const taka = (n) => toBnDigits(Number(n).toLocaleString('en-US')) + '৳';

async function loadShop() {
  try {
    const data = await (await api('/api/shop')).json();
    shopState.shop = data.shop;
    shopState.products = data.products;
  } catch { return; }
  renderAgentModes();
  fillShopForm();
  renderProducts();
}

function renderModeCards(box, modes, current, onPick) {
  box.innerHTML = '';
  for (const [mode, title, help] of modes) {
    const b = el('button', 'mode-card' + (current === mode ? ' on ' + mode : ''));
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(current === mode));
    b.appendChild(el('strong', null, title));
    b.appendChild(el('span', null, help));
    b.addEventListener('click', () => onPick(mode));
    box.appendChild(b);
  }
}

function renderAgentModes() {
  const { shop } = shopState;
  renderModeCards($('#agentModes'), AGENT_MODES, shop.agent_mode, setAgentMode);
  const miss = $('#agentMissing');
  miss.classList.toggle('hidden', !shop.missing.length);
  miss.textContent = shop.missing.length ? 'এজেন্ট চালু করার আগে দরকার: ' + shop.missing.join(', ') : '';
}

async function setAgentMode(mode) {
  if (mode === shopState.shop.agent_mode) return;
  if (mode === 'live' && !confirm('এজেন্ট এখন থেকে আসল কাস্টমারদের উত্তর দেবে ও অর্ডার নেবে। চালু করব?')) return;
  $('#agentModeErr').textContent = '';
  try {
    shopState.shop = (await postJson('/api/shop', { agent_mode: mode, public_url: location.origin })).shop;
    renderAgentModes();
  } catch (e) { $('#agentModeErr').textContent = e.message; }
}

const SHOP_FIELDS = {
  'shop-name': 'shop_name', 'shop-d1': 'delivery_dhaka', 'shop-d2': 'delivery_outside',
  'shop-t1': 'time_dhaka', 'shop-t2': 'time_outside', 'shop-pay': 'payment_text',
};
function fillShopForm() {
  for (const [id, key] of Object.entries(SHOP_FIELDS)) $('#' + id).value = shopState.shop[key] ?? '';
}

// ---------- product list + form ----------
function renderProducts() {
  const list = $('#productList');
  list.innerHTML = '';
  const { products } = shopState;
  $('#productCount').textContent = products.length ? `${toBnDigits(products.length)}টি প্রোডাক্ট` : '';
  if (!products.length) {
    list.appendChild(el('p', 'muted', 'এখনো কোনো প্রোডাক্ট নেই। "+ নতুন প্রোডাক্ট" চাপলে CRM ট্যাবের পণ্যটা দিয়ে ফর্ম ভরে আসবে, ছবি আর বিবরণ যোগ করে সেভ করুন।'));
    return;
  }
  for (const p of products) {
    const row = el('div', 'product-row' + (p.active ? '' : ' inactive'));
    const photo = p.files.find((f) => !isClip(f));
    if (photo) {
      const img = el('img', 'product-pic');
      img.src = productFile(photo); img.alt = p.name; img.loading = 'lazy';
      row.appendChild(img);
    } else row.appendChild(el('div', 'product-pic none', 'ছবি নেই'));

    const info = el('div', 'product-info');
    info.appendChild(el('strong', null, p.name));
    const bundles = [...String(p.qty_prices || '').matchAll(/(\d+)\s*=\s*(\d+)/g)].map((m) => `${toBnDigits(m[1])} পিস ${taka(m[2])}`);
    info.appendChild(el('span', null, [`১ পিস ${taka(p.price)}`, ...bundles].join(' · ')));
    const extra = [p.sizes.length && 'সাইজ ' + p.sizes.join(', '), p.colors.length && 'রং ' + p.colors.join(', '), p.code && 'কোড ' + p.code].filter(Boolean);
    if (extra.length) info.appendChild(el('span', 'muted', extra.join(' · ')));
    const tags = el('div', 'badges');
    const sold = Object.entries(p.stock || {}).filter(([, n]) => n === 0).map(([k]) => k.split('|').filter(Boolean).join(' '));
    if (p.in_stock && sold.length) tags.appendChild(el('span', 'pill out', 'শেষ: ' + (sold.filter(Boolean).join(', ') || 'সব')));
    if (!p.in_stock) tags.appendChild(el('span', 'pill out', 'স্টক শেষ'));
    if (!p.active) tags.appendChild(el('span', 'pill', 'বন্ধ'));
    if (!p.code) tags.appendChild(el('span', 'pill out', 'CRM কোড নেই'));
    for (const id of p.page_ids) tags.appendChild(el('span', 'pill page', pageName(id)));
    if (tags.children.length) info.appendChild(tags);
    row.appendChild(info);

    const acts = el('div', 'product-acts');
    const stock = el('button', 'ghost', p.in_stock ? 'স্টক শেষ করুন' : 'স্টকে আনুন');
    stock.type = 'button';
    stock.addEventListener('click', () => saveAndReload({ ...p, stock: undefined, in_stock: !p.in_stock }));
    const edit = el('button', 'ghost', 'এডিট');
    edit.type = 'button';
    edit.addEventListener('click', () => openProductForm(p));
    const del = el('button', 'ghost danger', 'মুছুন');
    del.type = 'button';
    del.addEventListener('click', async () => {
      if (!confirm(`"${p.name}" মুছে ফেলবেন? এটা ফেরানো যাবে না।`)) return;
      try { await postJson('/api/products/' + p.id, {}, 'DELETE'); await loadShop(); } catch (e) { alert(e.message); }
    });
    acts.append(stock, edit, del);
    row.appendChild(acts);
    list.appendChild(row);
  }
}

async function saveAndReload(p) {
  try { await postJson('/api/products', p); await loadShop(); } catch (e) { alert(e.message); }
}

function openProductForm(p) {
  shopState.editing = p && p.id ? p.id : null;
  const v = p || {};
  shopState.files = [...(v.files || [])];
  shopState.photoColors = { ...(v.photo_colors || {}) };
  shopState.stock = { ...(v.stock || {}) };
  shopState.stockChanges = {}; // only what is typed is sent, orders may arrive meanwhile
  $('#productFormTitle').textContent = shopState.editing ? 'প্রোডাক্ট এডিট' : 'নতুন প্রোডাক্ট';
  $('#pr-name').value = v.name || '';
  $('#pr-code').value = v.code || '';
  $('#pr-price').value = v.price ?? '';
  $('#pr-bundles').value = v.qty_prices || '';
  $('#pr-sizes').value = (v.sizes || []).join(', ');
  $('#pr-colors').value = (v.colors || []).join(', ');
  $('#pr-desc').value = v.description || '';
  $('#pr-keys').value = v.keywords || '';
  $('#pr-guide').value = v.guide || '';
  $('#pr-video').value = v.video_url || '';
  $('#pr-stock').checked = v.in_stock !== false;
  $('#pr-active').checked = v.active !== false;
  $('#productErr').textContent = '';
  const pages = $('#pr-pages');
  pages.innerHTML = '';
  for (const pg of state.pages) {
    const lab = el('label');
    const box = el('input');
    box.type = 'checkbox'; box.value = pg.id; box.checked = (v.page_ids || []).includes(pg.id);
    lab.append(box, ' ' + pg.name);
    pages.appendChild(lab);
  }
  const related = $('#pr-related');
  related.innerHTML = '';
  const others = shopState.products.filter((x) => x.id !== shopState.editing);
  for (const x of others) related.appendChild(checkbox(x.name, x.id, (v.related || []).includes(x.id)));
  if (!others.length) related.appendChild(el('span', 'muted', 'আরেকটা প্রোডাক্ট যোগ করলে এখানে বাছতে পারবেন।'));
  if (!state.pages.length) pages.appendChild(el('span', 'muted', 'এখনো কোনো চ্যানেল যোগ করা হয়নি।'));
  $('#pr-stockBox').open = Object.keys(shopState.stock).length > 0;
  renderVariants();
  $('#productForm').classList.remove('hidden');
  $('#productForm').scrollIntoView({ block: 'nearest' });
  $('#pr-name').focus();
}

// ---- sizes and colours: which photo shows which colour, and how many are left ----
const listIn = (id) => [...new Set($(id).value.split(/[,،]/).map((x) => x.trim().normalize('NFC')).filter(Boolean))].slice(0, 12);

function renderVariants() {
  renderThumbs();
  const grid = $('#pr-stockGrid');
  grid.innerHTML = '';
  const [sizes, colors] = [listIn('#pr-sizes'), listIn('#pr-colors')];
  for (const color of colors.length ? colors : ['']) {
    for (const size of sizes.length ? sizes : ['']) {
      const key = `${size}|${color}`;
      const lab = el('label', null, [size, color].filter(Boolean).join(', ') || 'মোট');
      const inp = el('input');
      inp.type = 'text'; inp.inputMode = 'numeric'; inp.maxLength = 5; inp.placeholder = '–';
      inp.value = shopState.stock[key] ?? '';
      inp.addEventListener('input', () => { shopState.stock[key] = shopState.stockChanges[key] = inp.value.trim(); });
      lab.appendChild(inp);
      grid.appendChild(lab);
    }
  }
}

function colorPicker(file, colors, n) {
  const s = el('select');
  s.setAttribute('aria-label', `ছবি ${toBnDigits(n)}-এর রং`);
  s.appendChild(new Option('রং?', ''));
  for (const c of colors) s.appendChild(new Option(c, c));
  s.value = colors.includes(shopState.photoColors[file]) ? shopState.photoColors[file] : '';
  s.addEventListener('change', () => { if (s.value) shopState.photoColors[file] = s.value; else delete shopState.photoColors[file]; });
  return s;
}

function renderThumbs() {
  const colors = listIn('#pr-colors');
  $('#pr-colorHint').classList.toggle('hidden', !colors.length);
  const box = $('#pr-thumbs');
  box.innerHTML = '';
  shopState.files.forEach((f, i) => {
    const t = el('div', 'pr-thumb');
    const pic = el(isClip(f) ? 'video' : 'img');
    pic.src = productFile(f);
    if (!isClip(f)) pic.alt = `ছবি ${toBnDigits(i + 1)}`;
    const x = el('button', null, '×');
    x.type = 'button';
    x.setAttribute('aria-label', 'ছবিটা বাদ দিন');
    x.addEventListener('click', () => { shopState.files.splice(i, 1); renderThumbs(); });
    t.append(pic, x);
    if (!isClip(f) && colors.length) t.appendChild(colorPicker(f, colors, i + 1));
    box.appendChild(t);
  });
}

// Phone photos are far bigger than a card needs, and very big ones cannot be compared with
// what customers send. Anything the browser cannot read goes up unchanged.
async function shrinkPhoto(file) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return file;
  try {
    const pic = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(pic.width, pic.height));
    if (scale === 1 && file.size < 1024 * 1024) return file;
    const c = document.createElement('canvas');
    c.width = Math.round(pic.width * scale); c.height = Math.round(pic.height * scale);
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(pic, 0, 0, c.width, c.height);
    return await new Promise((done) => c.toBlob((b) => done(b || file), 'image/jpeg', 0.88));
  } catch { return file; }
}

async function uploadProductFiles(fileList) {
  const err = $('#productErr');
  err.textContent = '';
  $('#pr-save').disabled = true;
  try {
    for (const file of fileList) {
      if (shopState.files.length >= 10) { err.textContent = 'সর্বোচ্চ ১০টা ফাইল রাখা যায়।'; break; }
      if (file.size > 20 * 1024 * 1024) { err.textContent = `${file.name} ২০ MB-র বেশি বড়।`; continue; }
      const res = await api('/api/products/files', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: await shrinkPhoto(file) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { err.textContent = `${file.name}: ${data.error || 'আপলোড হয়নি'}`; continue; }
      shopState.files.push(data.file);
      renderThumbs();
    }
  } finally { $('#pr-save').disabled = false; }
}

async function newProduct() {
  // The first product starts from what the CRM tab already knows.
  if (shopState.products.length) return openProductForm(null);
  let crm = {};
  try { crm = await (await api('/api/crm/settings')).json(); } catch { /* an empty form is fine */ }
  openProductForm({ name: crm.product_name, code: crm.product_code, price: crm.unit_price, qty_prices: crm.qty_prices });
}

async function openPractice(reset) {
  try {
    const { conversation_id } = await postJson('/api/practice', { reset });
    await loadConversations();
    switchTab('inbox');
    await openThread(conversation_id);
  } catch (e) { alert(e.message); }
}

document.addEventListener('DOMContentLoaded', () => {
  $('#practiceBtn').addEventListener('click', () => openPractice(false));
  $('#newProductBtn').addEventListener('click', newProduct);
  $('#pr-cancel').addEventListener('click', () => $('#productForm').classList.add('hidden'));
  for (const id of ['#pr-sizes', '#pr-colors']) $(id).addEventListener('change', renderVariants);
  $('#pr-files').addEventListener('change', async (e) => { await uploadProductFiles([...e.target.files]); e.target.value = ''; });

  $('#shopForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#shopErr').textContent = '';
    const body = { public_url: location.origin };
    for (const [id, key] of Object.entries(SHOP_FIELDS)) body[key] = $('#' + id).value;
    try {
      shopState.shop = (await postJson('/api/shop', body)).shop;
      renderAgentModes();
      fillShopForm();
      $('#shopSaved').textContent = '✔ সেভ হয়েছে';
      setTimeout(() => { $('#shopSaved').textContent = ''; }, 2200);
    } catch (err) { $('#shopErr').textContent = err.message; }
  });

  $('#productForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#productErr').textContent = '';
    $('#pr-save').disabled = true;
    try {
      await postJson('/api/products', {
        id: shopState.editing,
        name: $('#pr-name').value, code: $('#pr-code').value, price: $('#pr-price').value, qty_prices: $('#pr-bundles').value,
        sizes: $('#pr-sizes').value, colors: $('#pr-colors').value, description: $('#pr-desc').value, keywords: $('#pr-keys').value,
        guide: $('#pr-guide').value, video_url: $('#pr-video').value, files: shopState.files,
        photo_colors: shopState.photoColors, stock_changes: shopState.stockChanges,
        related: [...document.querySelectorAll('#pr-related input:checked')].map((x) => x.value),
        page_ids: [...document.querySelectorAll('#pr-pages input:checked')].map((x) => x.value),
        in_stock: $('#pr-stock').checked, active: $('#pr-active').checked,
      });
      $('#productForm').classList.add('hidden');
      await loadShop();
    } catch (err) { $('#productErr').textContent = err.message; } finally { $('#pr-save').disabled = false; }
  });
});

// ---------- inside a chat ----------
// What the agent made of a voice message or picture, so staff need not open the file.
function understoodNode(u) {
  if (u.kind === 'link' && u.state !== 'open') {
    return u.state === 'unknown'
      ? el('div', 'msg-understood warn', `⚠️ ফেসবুকের বাইরের লিংক${u.host ? ` (${u.host})` : ''}, বট খোলেনি। চেনা না হলে আপনিও খুলবেন না।`)
      : el('div', 'msg-understood', '🔗 ফেসবুকের লিংক, লগইন ছাড়া দেখা যায় না');
  }
  const names = (u.refs || []).map((r) => (shopState.products.find((p) => 'P' + p.id === r) || {}).name || r).join(', ');
  const text = u.kind === 'voice'
    ? '🎙️ ' + (u.text || 'কথা বোঝা যায়নি')
    : u.kind === 'link' && !u.match
    ? '🔗 ' + (u.ours ? 'আমাদের পেজ: ' : u.lookalike ? '⚠️ আমাদের নামে অন্য পেজ হতে পারে: ' : 'ফেসবুক: ') + u.title
    : (u.kind === 'link' ? `🔗 ${u.ours ? 'আমাদের পোস্ট' : 'ফেসবুক পোস্ট'}: ${u.title}. ` : '👁️ ') + (u.match === 'exact' ? 'মিলেছে: ' + names : u.match === 'similar' ? 'কাছাকাছি: ' + names : 'কোনো পণ্যের সাথে মেলেনি') + (u.seen ? ` (${u.seen})` : '');
  return el('div', 'msg-understood', text);
}

function quoteNode(q) {
  const b = el('button', 'msg-quote', q.text || '[মেসেজ]');
  b.type = 'button';
  b.title = 'যে মেসেজের উত্তরে লেখা';
  b.addEventListener('click', () => {
    const row = [...document.querySelectorAll('#msgs .msg-row')].find((r) => r.dataset.mid === q.mid);
    if (row) row.scrollIntoView({ block: 'center', behavior: 'smooth' });
  });
  return b;
}

const inPractice = () => state.activeConv === 'practice_chat';

// In the practice chat a button does what it does for a customer; elsewhere it only shows
// staff what the customer sees.
function tapButton(label, message, payload) {
  const b = el('button', null, label);
  b.type = 'button';
  b.disabled = !inPractice();
  b.addEventListener('click', async () => {
    b.disabled = true;
    try {
      const data = await postJson('/api/conversations/practice_chat/send', { text: message, payload });
      appendMessagesIncremental([data.message], { forceScrollBottom: true, animateNew: true });
    } catch (e) { alert(e.message); } finally { b.disabled = false; }
  });
  return b;
}

function productCardsNode(att) {
  const wrap = el('div', 'chat-cards');
  for (const c of att.cards || []) {
    const card = el('div', 'chat-card');
    if (c.image) {
      const img = el('img');
      img.src = c.image; img.alt = c.title; img.loading = 'lazy';
      card.appendChild(img);
    }
    card.appendChild(el('strong', null, c.title));
    card.appendChild(el('span', null, c.subtitle));
    for (const b of c.buttons || []) card.appendChild(tapButton(b.title, `${b.title}: ${c.title}`, b.payload));
    wrap.appendChild(card);
  }
  return wrap;
}

function optionsNode(att) {
  const wrap = el('div', 'chat-options');
  (att.options || []).forEach((o, i) => wrap.appendChild(tapButton(o, o, (att.payloads || [])[i])));
  return wrap;
}

// Staff can open the same form, to fill it in for someone on the phone.
function orderFormNode(att) {
  const wrap = el('div', 'chat-options');
  const a = el('a', 'form-link', att.title);
  a.href = att.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
  wrap.appendChild(a);
  return wrap;
}

// ---------- order box in the customer drawer ----------
function orderPanelNode(conv) {
  const box = el('div', 'order-panel');
  box.id = 'orderPanel';
  box.dataset.conv = conv.id;
  fillOrderPanel(box, conv.id);
  return box;
}

function refreshOrderPanel() {
  const box = $('#orderPanel');
  if (box) fillOrderPanel(box, box.dataset.conv);
}

async function fillOrderPanel(box, convId) {
  let data;
  try { data = await (await api('/api/conversations/' + encodeURIComponent(convId) + '/order')).json(); } catch { return; }
  if (!box.isConnected || box.dataset.conv !== convId) return;
  box.innerHTML = '';
  if (data.draft) box.appendChild(orderCard(data.draft, '🛒 চলমান অর্ডার'));
  if (data.confirmed) box.appendChild(orderCard(data.confirmed, '✅ কনফার্ম হওয়া অর্ডার ' + toBnDigits(data.confirmed.number)));

  if (convId === 'practice_chat') {
    const b = el('button', 'ghost', '🔄 টেস্ট চ্যাট নতুন করে শুরু');
    b.type = 'button';
    b.addEventListener('click', () => openPractice(true));
    box.appendChild(b);
    return;
  }
  const conv = state.conversations.find((c) => c.id === convId);
  const lab = el('label', 'test-toggle');
  const chk = el('input');
  chk.type = 'checkbox';
  chk.checked = !!(conv && conv.is_test);
  chk.addEventListener('change', async () => {
    try {
      await postJson('/api/conversations/' + encodeURIComponent(convId) + '/test', { on: chk.checked });
      loadConversations();
    } catch (e) { chk.checked = !chk.checked; alert(e.message); }
  });
  lab.append(chk, ' 🧪 এটা আমার টেস্ট চ্যাট (প্র্যাকটিস মোডে এজেন্ট এখানে উত্তর দেবে, অর্ডার CRM-এ যাবে না)');
  box.appendChild(lab);
}

function orderCard(o, title) {
  const card = el('div', 'order-card');
  card.appendChild(el('strong', null, title));
  for (const i of o.items) {
    card.appendChild(el('span', null, `${i.name} × ${toBnDigits(i.qty)}${[i.size, i.color].filter(Boolean).map((x) => ' · ' + x).join('')}`));
  }
  const delivery = o.delivery == null ? 'এলাকা জানা বাকি' : o.delivery ? taka(o.delivery) : 'ফ্রি';
  card.appendChild(el('span', 'muted', `ডেলিভারি ${delivery}`));
  if (o.items.length) card.appendChild(el('span', 'order-total', 'মোট ' + taka(o.total)));
  for (const v of [o.phone, o.address, o.note]) if (v) card.appendChild(el('span', 'muted', v));
  return card;
}
