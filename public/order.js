// The customer's order form. Opened from the chat, so it has to work on slow phones.
const $ = (s) => document.querySelector(s);
const bn = (n) => String(n).replace(/\d/g, (d) => '০১২৩৪৫৬৭৮৯'[d]);
const money = (n) => bn(n) + '৳';
const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const url = '/api/o/' + encodeURIComponent(location.pathname.split('/').pop());
let memo = null;

// ---- prices, worked out exactly as the server does; it checks the total again ----
function totals() {
  const byProduct = new Map();
  for (const i of memo.items) byProduct.set(i.product_id, { i, qty: (byProduct.get(i.product_id)?.qty || 0) + i.qty });
  const subtotal = [...byProduct.values()].reduce((n, { i, qty }) => n + (i.bundles[qty] ?? i.price * qty), 0);
  const { dhaka, outside } = memo.delivery;
  const delivery = dhaka === outside ? dhaka : memo.zone ? memo.delivery[memo.zone] : null;
  return { subtotal, delivery, total: subtotal + (delivery || 0) };
}
const left = (i, size = i.size, color = i.color) => i.stock[`${size}|${color}`] ?? 99;

function drawSums() {
  const t = totals();
  $('#subtotal').textContent = money(t.subtotal);
  $('#delivery').textContent = t.delivery == null ? 'এলাকা বাছলে জানাচ্ছি' : t.delivery ? money(t.delivery) : 'ফ্রি';
  $('#total').textContent = money(t.total);
  for (const i of memo.items) {
    const alone = memo.items.filter((x) => x.product_id === i.product_id).length === 1;
    const now = alone ? i.bundles[i.qty] ?? i.price * i.qty : i.price * i.qty;
    i.view.sum.textContent = money(now);
    i.view.qty.textContent = bn(i.qty);
    i.view.less.disabled = i.qty <= 1;
    i.view.plus.disabled = i.qty >= Math.min(99, left(i));
    const saved = i.price * i.qty - now;
    const next = Object.keys(i.bundles).map(Number).filter((q) => q > i.qty && q <= left(i)).sort((a, b) => a - b)[0];
    i.view.saving.textContent = saved > 0 ? `${money(saved)} কম লাগছে` : alone && next ? `${bn(next)}টা নিলে ${money(i.bundles[next])}` : '';
  }
}

function choices(item, n, field, title, values, off) {
  const set = make('fieldset', 'picks');
  set.dataset.field = `${field}-${n}`;
  set.appendChild(make('legend', null, title));
  const row = make('div', 'row');
  for (const v of values) {
    const lab = make('label', 'pick');
    const inp = make('input');
    inp.type = 'radio'; inp.name = `${field}-${n}`; inp.value = v; inp.checked = item[field] === v; inp.disabled = off(v);
    inp.addEventListener('change', () => { item[field] = v; item.qty = Math.min(item.qty, Math.max(1, left(item))); drawItems(); $(`[name="${field}-${n}"]:checked`)?.focus(); });
    lab.append(inp, make('span', null, v));
    row.appendChild(lab);
  }
  set.append(row, make('p', 'err'));
  return set;
}

function drawItems() {
  const list = $('#items');
  list.textContent = '';
  memo.items.forEach((i, n) => {
    const li = make('li', 'item');
    const src = i.photos[i.color] || i.photo;
    const pic = make(src ? 'img' : 'div', src ? '' : 'nopic');
    if (src) { pic.src = src; pic.alt = ''; pic.width = 64; pic.height = 80; }
    const step = make('div', 'step');
    const button = (sign, label, by) => {
      const b = make('button', null, sign);
      b.type = 'button'; b.setAttribute('aria-label', `${i.name} ${label}`);
      b.addEventListener('click', () => { i.qty += by; drawSums(); });
      return b;
    };
    i.view = { sum: make('span', 'sum'), qty: make('output'), saving: make('span', 'saving'), less: button('−', 'একটা কমান', -1), plus: button('+', 'একটা বাড়ান', 1) };
    step.append(i.view.less, i.view.qty, i.view.plus, i.view.saving);
    li.append(pic, make('h2', null, i.name), i.view.sum, step);
    if (i.colors.length) li.appendChild(choices(i, n, 'color', 'রং', i.colors, (c) => i.sizes.length ? i.sizes.every((s) => left(i, s, c) === 0) : left(i, '', c) === 0));
    if (i.sizes.length) {
      const gone = (s) => (i.color || !i.colors.length ? left(i, s, i.color) === 0 : i.colors.every((c) => left(i, s, c) === 0));
      if (i.size && gone(i.size)) i.size = '';
      li.appendChild(choices(i, n, 'size', 'সাইজ', i.sizes, gone));
    }
    list.appendChild(li);
  });
  drawSums();
}

// ---- mistakes ----
function setError(field, text) {
  const box = $(`[data-field="${field}"]`);
  if (!box) return null;
  box.classList.toggle('bad', !!text);
  box.querySelector('.err').textContent = text || '';
  box.querySelectorAll('input, textarea').forEach((e) => e.setAttribute('aria-invalid', text ? 'true' : 'false'));
  return text ? box : null;
}
function showErrors(errors) {
  const boxes = ['name', 'phone', 'address', 'zone'].map((f) => setError(f, errors[f]));
  memo.items.forEach((i, n) => {
    if (i.colors.length) boxes.push(setError(`color-${n}`, !i.color && errors.color));
    if (i.sizes.length) boxes.push(setError(`size-${n}`, !i.size && errors.size));
  });
  const first = boxes.filter(Boolean).sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))[0];
  if (first) { first.scrollIntoView({ block: 'center' }); first.querySelector('input:not(:disabled), textarea')?.focus({ preventScroll: true }); }
}
function notice(text) {
  $('#notice').textContent = text || '';
  $('#notice').hidden = !text;
  if (text) $('#notice').scrollIntoView({ block: 'center' });
}

// ---- screens ----
function showState(text, again) {
  $('#memo').setAttribute('aria-busy', 'false');
  $('#form').hidden = true;
  $('#state').hidden = false;
  $('#state').textContent = text;
  $('#stateActions').textContent = '';
  if (again) { const b = make('button', 'again', 'আবার চেষ্টা করুন'); b.type = 'button'; b.addEventListener('click', load); $('#stateActions').appendChild(b); }
}

const STAGES = [['placed', 'অর্ডার নেওয়া হয়েছে'], ['confirmed', 'কনফার্ম, প্যাক হচ্ছে'], ['shipped', 'কুরিয়ারে, পথে আছে'], ['delivered', 'পৌঁছে গেছে']];
function showDone(v) {
  $('#state').hidden = true;
  $('#form').hidden = true;
  $('#doneShop').textContent = v.shop;
  $('#number').textContent = `মেমো নং ${bn(v.number.replace('#', ''))}`;
  const cancelled = v.stage === 'cancelled';
  if (cancelled) $('.stamp b').textContent = 'অর্ডারটা বাতিল হয়েছে';
  const at = STAGES.findIndex(([key]) => key === v.stage);
  $('#steps').hidden = cancelled;
  $('#steps').replaceChildren(...STAGES.map(([, label], i) => {
    const li = document.createElement('li');
    li.textContent = label;
    if (i <= at) li.className = 'past';
    if (i === at) li.setAttribute('aria-current', 'step');
    return li;
  }));
  $('#done').hidden = false;
  scrollTo(0, 0);
  $('#done').focus();
}

// `typed`: what the customer has already filled in survives a refresh of the prices.
function showForm(v, typed) {
  if (!v || !v.items.length) return showState('এই অর্ডারের পণ্যটা এখন আর নেই। চ্যাটে ফিরে অন্য কিছু বেছে নিন।');
  memo = { ...v, ...typed };
  document.title = `অর্ডার – ${v.shop}`;
  $('#shop').textContent = v.shop;
  $('#date').textContent = new Date().toLocaleDateString('bn-BD', { day: 'numeric', month: 'long', year: 'numeric' });
  for (const f of ['name', 'phone', 'address', 'note']) $('#' + f).value = memo[f] || '';
  if (memo.note) $('#more').open = true;
  const same = v.delivery.dhaka === v.delivery.outside;
  $('#zones').hidden = same;
  for (const z of ['dhaka', 'outside']) {
    $(`[name=zone][value=${z}]`).checked = memo.zone === z;
    $('#z-' + z).textContent = [v.delivery[z] ? money(v.delivery[z]) : 'ডেলিভারি ফ্রি', v.times[z]].filter(Boolean).join(', ');
  }
  $('#payment').textContent = v.payment || '';
  drawItems();
  $('#state').hidden = true;
  $('#stateActions').textContent = '';
  $('#form').hidden = false;
  $('#memo').setAttribute('aria-busy', 'false');
}
const typed = () => ({ name: $('#name').value, phone: $('#phone').value, address: $('#address').value, note: $('#note').value, zone: memo.zone });

async function load() {
  showState('মেমোটা খুলছে…');
  try {
    const res = await fetch(url);
    const v = await res.json();
    if (!res.ok) return showState(v.error);
    if (v.done) showDone(v); else showForm(v);
  } catch { showState('ইন্টারনেট পাওয়া যাচ্ছে না।', true); }
}

async function send(e) {
  e.preventDefault();
  if ($('#send').disabled) return;
  notice('');
  $('#send').disabled = true;
  $('#send').textContent = 'পাঠানো হচ্ছে…';
  try {
    const res = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...typed(), total: totals().total, items: memo.items.map(({ product_id, qty, size, color }) => ({ product_id, qty, size, color })) }),
    });
    const data = await res.json();
    if (res.ok) return showDone(data);
    if (data.errors) return showErrors(data.errors);
    if (data.view && !data.view.done) showForm(data.view, typed());
    if (res.status === 404) return showState(data.error);
    notice(data.error || 'পাঠানো গেল না, আবার চাপুন।');
  } catch { notice('ইন্টারনেট পাওয়া যাচ্ছে না, তাই অর্ডারটা যায়নি। আবার চাপুন।'); } finally {
    $('#send').disabled = false;
    $('#send').textContent = 'অর্ডার করুন';
  }
}

$('#form').addEventListener('submit', send);
$('#form').addEventListener('input', (e) => { if (['name', 'phone', 'address'].includes(e.target.id)) setError(e.target.id, ''); });
document.querySelectorAll('[name=zone]').forEach((r) => r.addEventListener('change', () => { memo.zone = r.value; setError('zone', ''); drawSums(); }));
load();
