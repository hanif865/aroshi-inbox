// The report tab: what came in, what was sold, where orders stop and what the bot could not
// answer. Loaded before app.js; it uses app.js helpers only when called.
const STEP_NAMES = { items: 'পণ্য বাছার আগেই', variant: 'সাইজ বা রং বাছার সময়', qty: 'কয়টা নেবেন, সেখানে', details: 'নাম, ফোন, ঠিকানা দেওয়ার সময়', confirm: 'সব দিয়ে শেষ কনফার্মে' };
let reportDays = 7;

const shortDay = (date) => new Date(date + 'T12:00:00').toLocaleDateString('bn-BD', { day: 'numeric', month: 'short' });
const count = (n) => toBnDigits(Number(n).toLocaleString('en-US'));

async function loadReport() {
  const box = $('#reportBody');
  if (!box.children.length) box.replaceChildren(el('p', 'muted', 'হিসাব করছি…'));
  const days = reportDays;
  try {
    const res = await api('/api/report?days=' + days);
    if (!res.ok) throw new Error();
    const r = await res.json();
    if (days === reportDays) renderReport(r);
  } catch {
    const again = el('button', 'ghost', 'আবার চেষ্টা করুন');
    again.type = 'button';
    again.addEventListener('click', loadReport);
    const p = el('p', 'err', 'হিসাবটা আনা যায়নি। ');
    p.appendChild(again);
    box.replaceChildren(p);
  }
}

function renderReport(r) {
  $('#reportBody').replaceChildren(tiles(r), dailyChart(r), rankCard('কোন পণ্য বেশি যাচ্ছে', r.products.map((p) => [p.name, p.pieces, `${count(p.pieces)} পিস`]), 'এই সময়ে চ্যাট থেকে কোনো অর্ডার হয়নি।'),
    rankCard('অর্ডার কোথায় থেমে আছে', r.unfinished.map((s) => [STEP_NAMES[s.step], s.count, `${count(s.count)} জন`]), 'অর্ধেক করে থেমে থাকা কোনো অর্ডার নেই।'),
    questionsCard(r.questions), answersCard(r.answers));
}

function tiles(r) {
  const answered = r.replies.bot + r.replies.admin;
  return tileList([
    ['বিক্রি', taka(r.sales), r.orders ? `গড়ে ${taka(r.average)} প্রতি অর্ডার` : 'চ্যাট থেকে নেওয়া অর্ডার'],
    ['অর্ডার', count(r.orders), r.customers ? `${count(Math.round((r.orders / r.customers) * 100))}% ক্রেতা অর্ডার করেছেন` : ''],
    ['লিখেছেন', `${count(r.customers)} জন`, 'সব চ্যানেল মিলিয়ে'],
    ['বট উত্তর দিয়েছে', answered ? `${count(Math.round((r.replies.bot / answered) * 100))}%` : '–', `বট ${count(r.replies.bot)}টা, টিম ${count(r.replies.admin)}টা`],
  ]);
}

// Figures side by side: [name, value, note].
function tileList(list) {
  const wrap = el('dl', 'report-tiles');
  for (const [name, value, note] of list) {
    const d = el('div', 'report-tile');
    d.append(el('dt', null, name), el('dd', 'report-value', value), el('dd', 'report-note', note));
    wrap.appendChild(d);
  }
  return wrap;
}

function card(title) {
  const s = el('section', 'channel-section report-card');
  s.appendChild(el('h3', null, title));
  return s;
}

function dailyChart(r) {
  return dayBars('দিনে কয়টা অর্ডার', r.daily, {
    of: (d) => d.orders, label: count, empty: 'এই সময়ে চ্যাট থেকে কোনো অর্ডার হয়নি।',
    say: (d) => `${shortDay(d.date)}: ${count(d.orders)}টা অর্ডার, ${taka(d.sales)}`,
  });
}

// A bar for each day; the line above tells the numbers of the one pointed at.
function dayBars(title, daily, { of, label, say, empty }) {
  const s = card(title);
  const top = Math.max(...daily.map(of));
  if (!top) { s.appendChild(el('p', 'muted', empty)); return s; }
  const tip = el('p', 'report-tip', say(daily.filter(of).at(-1)));
  const plot = el('div', 'report-plot');
  for (const d of daily) {
    const col = el('button', 'report-col');
    col.type = 'button';
    col.setAttribute('aria-label', say(d));
    const bar = el('span', 'report-bar');
    bar.style.height = of(d) ? `max(4px, ${(of(d) / top) * 100}%)` : '0';
    col.appendChild(bar);
    if (of(d) === top) bar.appendChild(el('span', 'report-top', label(top)));
    for (const ev of ['pointerenter', 'focus', 'click']) col.addEventListener(ev, () => { tip.textContent = say(d); });
    plot.appendChild(col);
  }
  const axis = el('div', 'report-axis');
  axis.append(el('span', null, shortDay(daily[0].date)), el('span', null, 'আজ'));
  s.append(tip, plot, axis);
  return s;
}

// A ranking: the name, its bar and the number written out.
function rankCard(title, rows, empty) {
  const s = card(title);
  if (!rows.length) { s.appendChild(el('p', 'muted', empty)); return s; }
  const top = Math.max(...rows.map((x) => x[1]));
  const list = el('ul', 'report-rank');
  for (const [name, n, label] of rows) {
    const li = el('li');
    const track = el('span', 'report-track');
    const bar = el('span', 'report-hbar');
    bar.style.width = (n / top) * 100 + '%';
    track.appendChild(bar);
    li.append(el('span', 'report-name', name), el('span', 'report-n', label), track);
    list.appendChild(li);
  }
  s.appendChild(list);
  return s;
}

function questionsCard(list) {
  const s = card('বট যেগুলোর উত্তর জানত না');
  if (!list.length) { s.appendChild(el('p', 'muted', 'এমন কোনো প্রশ্ন আসেনি।')); return s; }
  s.appendChild(el('p', 'muted', 'উত্তরটা একবার লিখে দিন, পরের বার বট নিজেই বলবে।'));
  const ul = el('ul', 'report-questions');
  for (const q of list) {
    const b = el('button');
    b.type = 'button';
    b.append(el('span', null, q.text || 'প্রশ্নটা চ্যাটে দেখুন'), el('small', 'muted', `${q.name || 'ক্রেতা'}, ${shortDay(q.at.slice(0, 10))}`));
    b.addEventListener('click', () => { switchTab('inbox'); openThread(q.id); });
    const li = el('li', 'report-question');
    li.append(b, teachForm(q));
    ul.appendChild(li);
  }
  s.appendChild(ul);
  return s;
}

// A new answer to a question, or with `taught` a change to one already given.
function teachForm(q, taught) {
  const form = el('form', 'desk-ask');
  const input = el('input');
  input.placeholder = 'উত্তরটা লিখুন';
  input.maxLength = 600;
  input.required = true;
  input.setAttribute('aria-label', 'উত্তর: ' + q.text);
  if (taught) input.value = taught.answer;
  const save = el('button', 'btn-primary', taught ? 'সেভ করুন' : 'শিখিয়ে দিন');
  save.type = 'submit';
  form.append(input, save);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    save.disabled = true;
    try { await postJson('/api/answers', { id: taught && taught.id, question: q.text || 'আগের প্রশ্ন', answer: input.value, mid: q.mid }); await loadReport(); }
    catch (err) { alert(err.message); save.disabled = false; }
  });
  return form;
}

function answersCard(list) {
  const s = card('বটকে যা শেখানো হয়েছে');
  if (!list.length) { s.appendChild(el('p', 'muted', 'এখনো কিছু শেখানো হয়নি।')); return s; }
  const ul = el('ul', 'report-questions');
  for (const a of list) {
    const li = el('li', 'report-taught');
    const words = el('div');
    words.append(el('strong', null, a.question), el('p', null, a.answer));
    const change = el('button', 'ghost', 'বদলান');
    change.type = 'button';
    change.setAttribute('aria-label', 'বদলান: ' + a.question);
    change.addEventListener('click', () => {
      const form = teachForm({ text: a.question }, a);
      words.lastChild.replaceWith(form);
      change.remove();
      form.elements[0].focus();
    });
    const del = el('button', 'ghost danger', 'মুছুন');
    del.type = 'button';
    del.setAttribute('aria-label', 'মুছুন: ' + a.question);
    del.addEventListener('click', async () => {
      if (!confirm('এই উত্তরটা মুছবেন? বট আর এটা বলবে না।')) return;
      await postJson('/api/answers/' + a.id, {}, 'DELETE').catch((e) => alert(e.message));
      loadReport();
    });
    li.append(words, change, del);
    ul.appendChild(li);
  }
  s.appendChild(ul);
  return s;
}

document.addEventListener('DOMContentLoaded', () => {
  $('#reportDays').addEventListener('click', (e) => {
    const b = e.target.closest('[data-days]');
    if (!b) return;
    reportDays = Number(b.dataset.days);
    for (const c of $('#reportDays').children) { c.classList.toggle('active', c === b); c.setAttribute('aria-pressed', c === b); }
    loadReport();
  });
});
