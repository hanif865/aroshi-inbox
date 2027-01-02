// What the bot costs, for the super admin: the totals, and every answer with its tokens.
// Loaded after report.js, whose cards it uses, and before app.js.
const COST_KINDS = {
  reply: 'উত্তর লেখা', picture: 'ছবি, লিংক ও অ্যাড দেখা', voice: 'ভয়েস শোনা', details: 'চ্যাট থেকে অর্ডারের তথ্য পড়া',
  comment: 'কমেন্টের উত্তর', assist: 'টিমের সহকারী', test: 'পরীক্ষা ও প্র্যাকটিস', other: 'অন্যান্য',
};
const UNKNOWN_PRICE = 'জানা যায়নি';
let costDays = 1;
let costRate = 135;

const digits = (n, places) => toBnDigits(n.toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places }));
// Dollars, said in poisha below one taka.
function costText(usd) {
  if (usd === null) return UNKNOWN_PRICE;
  const tk = usd * costRate;
  return tk && tk < 1 ? `${digits(tk * 100, tk < 0.1 ? 1 : 0)} পয়সা` : `${digits(tk, tk && tk < 100 ? 2 : 0)} টাকা`;
}

async function loadCost() {
  const box = $('#costBody');
  const days = costDays;
  if (!box.children.length) box.replaceChildren(el('p', 'muted', 'হিসাব করছি…'));
  try {
    const r = await getCost(days);
    if (days === costDays) renderCost(r);
  } catch {
    const again = el('button', 'ghost', 'আবার চেষ্টা করুন');
    again.type = 'button';
    again.addEventListener('click', loadCost);
    const p = el('p', 'err', 'খরচের হিসাবটা আনা যায়নি। ');
    p.setAttribute('role', 'alert');
    p.appendChild(again);
    box.replaceChildren(p);
  }
}
async function getCost(days, before = '') {
  const res = await api(`/api/cost?days=${days}&before=${before}`);
  if (!res.ok) throw new Error('আনা যায়নি, আবার চেষ্টা করুন।');
  return res.json();
}

function renderCost(r) {
  costRate = r.rate;
  const parts = [tileList([
    ['মোট খরচ', costText(r.usd), r.days === 1 ? 'আজ এখন পর্যন্ত' : `গত ${count(r.days)} দিনে`],
    ['প্রতি উত্তরে', r.per_reply === null ? '–' : costText(r.per_reply), 'গড়ে, ছবি দেখা ও আবার লেখা সহ'],
    ['প্রতি কাস্টমারে', r.per_customer === null ? '–' : costText(r.per_customer), 'গড়ে'],
    ['AI উত্তর', count(r.replies), `${count(r.customers)} জন কাস্টমার`],
  ])];
  if (r.unpriced.length) parts.push(el('p', 'cost-note', `কিছু কাজের দাম জানা যায়নি (${r.unpriced.join(', ')}), তাই মোট খরচ আসলে এর চেয়ে বেশি।`));
  if (r.days > 1) {
    const bars = dayBars('দিনে কত খরচ', r.daily, {
      of: (d) => d.usd, label: costText, empty: 'এই সময়ে কোনো খরচ হয়নি।',
      say: (d) => `${shortDay(d.date)}: ${costText(d.usd)}, ${count(d.replies)}টা উত্তর`,
    });
    bars.classList.add('cost-days');
    parts.push(bars);
  }
  const kinds = r.kinds.filter((k) => k.usd);
  parts.push(rankCard('কোন কাজে কত', kinds.map((k) => [`${COST_KINDS[k.kind] || k.kind} (${count(k.calls)} বার)`, k.usd, costText(k.usd)]), 'এই সময়ে কোনো খরচ হয়নি।'), rateCard(), messagesCard(r));
  $('#costBody').replaceChildren(...parts);
}

function rateCard() {
  const s = card('ডলারের দর');
  const form = el('form', 'desk-ask');
  const input = el('input');
  Object.assign(input, { id: 'costRate', name: 'rate', value: toBnDigits(costRate), required: true, inputMode: 'decimal', autocomplete: 'off', maxLength: 8 });
  const label = el('label', 'muted', 'এক ডলারে কত টাকা। সব হিসাব এই দরে দেখানো হয়।');
  label.htmlFor = input.id;
  const save = el('button', 'btn-primary', 'সেভ করুন');
  save.type = 'submit';
  const err = el('p', 'err');
  err.setAttribute('role', 'alert');
  form.append(input, save);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    save.disabled = true;
    err.textContent = '';
    try { await postJson('/api/cost/rate', { rate: input.value }); await loadCost(); $('#costRate').focus(); } catch (x) { err.textContent = x.message; save.disabled = false; }
  });
  s.append(label, form, err);
  return s;
}

function messagesCard(r) {
  const s = card('প্রতিটা উত্তরের হিসাব');
  s.classList.add('cost-messages');
  if (!r.messages.length) {
    s.appendChild(el('p', 'muted', r.first ? 'এই সময়ে বট AI দিয়ে কোনো উত্তর দেয়নি।' : 'এখনো কিছু জমা হয়নি। বট পরের উত্তরটা দিলেই এখানে দেখাবে।'));
    return s;
  }
  s.appendChild(el('p', 'muted', 'টোকেন মানে শব্দের ছোট টুকরা, বাংলায় ১০০ অক্ষরে প্রায় ৩৩টা। নিয়ম, দোকানের তথ্য আর আগের চ্যাট প্রতিবার পড়তে হয়, একই লেখা আবার পড়লে দাম কম।'));
  const table = el('table', 'cost-table');
  const head = el('tr');
  for (const name of ['উত্তর', 'পড়েছে', 'লিখেছে', 'খরচ']) { const th = el('th', null, name); th.scope = 'col'; head.appendChild(th); }
  const thead = el('thead');
  thead.appendChild(head);
  const body = el('tbody');
  body.append(...r.messages.map(messageRow));
  table.append(thead, body);
  s.appendChild(table);

  const more = el('button', 'ghost', 'আগেরগুলো দেখুন');
  more.type = 'button';
  const err = el('p', 'err');
  err.setAttribute('role', 'alert');
  let last = r.messages.at(-1).id;
  more.hidden = !r.more;
  more.addEventListener('click', async () => {
    more.disabled = true;
    err.textContent = '';
    try {
      const next = await getCost(r.days, last);
      const rows = next.messages.map(messageRow);
      body.append(...rows);
      if (rows.length) { last = next.messages.at(-1).id; rows[0].querySelector('button').focus(); }
      more.hidden = !next.more;
    } catch (x) { err.textContent = x.message; }
    more.disabled = false;
  });
  s.append(more, err);
  return s;
}

function messageRow(m) {
  const tr = el('tr');
  const kinds = m.kinds.split(',').filter((k) => k !== 'reply').map((k) => COST_KINDS[k]);
  if (m.drafts > 1) kinds.unshift(`${count(m.drafts)} বারে লেখা`);
  const who = el('td', 'cost-who');
  const open = el('button', 'cost-open', m.name || 'কাস্টমার');
  open.type = 'button';
  open.title = 'চ্যাটটা খুলুন';
  open.addEventListener('click', () => { switchTab('inbox'); openThread(m.conversation_id); });
  const at = new Date(m.at).toLocaleString('bn-BD', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  who.append(open, el('span', 'muted', at), el('p', null, m.text || '[ছবি]'));
  if (kinds.length) who.appendChild(el('small', 'muted', 'সাথে: ' + kinds.join(', ')));
  const cell = (name, main, note) => {
    const td = el('td', 'cost-n');
    td.dataset.name = name;
    td.appendChild(el('span', null, main));
    if (note) td.appendChild(el('small', 'muted', note));
    return td;
  };
  tr.append(who,
    cell('পড়েছে', `${count(m.input)} টোকেন`, m.cached ? `${count(m.cached)}টা কম দামে` : ''),
    cell('লিখেছে', `${count(m.output)} টোকেন`, m.thinking ? `${count(m.thinking)}টা চিন্তায়` : ''),
    cell('খরচ', costText(m.usd)));
  tr.lastChild.classList.add('cost-price');
  return tr;
}

document.addEventListener('DOMContentLoaded', () => {
  $('#costDays').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    costDays = Number(b.dataset.days);
    for (const c of $('#costDays').children) { c.classList.toggle('active', c === b); c.setAttribute('aria-pressed', c === b); }
    loadCost();
  });
});
