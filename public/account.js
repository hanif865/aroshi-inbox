// The account page: one's own name and password, and for admins the staff accounts.
// Loaded before app.js; it uses app.js helpers only when called.
const ROLES = { super: 'সুপার অ্যাডমিন', admin: 'অ্যাডমিন', staff: 'স্টাফ' };
const ROLE_NOTES = {
  staff: 'ইনবক্স, অর্ডার আর কমেন্টের কাজ করতে পারবে। সেটিংস, টোকেন, রিপোর্ট বা ডেটা ডাউনলোড পাবে না।',
  admin: 'সবকিছু দেখতে ও বদলাতে পারবে, নতুন স্টাফও যোগ করতে পারবে।',
};
const isSuper = () => !!state.me && state.me.role === 'super';
const isAdmin = () => isSuper() || (!!state.me && state.me.role === 'admin');

function showMe(user) {
  state.me = user;
  $('#app').classList.toggle('staff', !isAdmin());
  $('#app').classList.toggle('super', isSuper());
  $('#meBtn').replaceChildren(avatarEl(user.name, 'sm'), el('span', 'me-name', user.name));
  $('#meBtn').title = `${user.name}, আমার অ্যাকাউন্ট`;
  $('#meBtn').setAttribute('aria-label', $('#meBtn').title);
}

function loadAccount() {
  const { name, username, role } = state.me;
  $('#meCard').replaceChildren(avatarEl(name, 'lg'), personText(name, `@${username}`, ROLES[role]));
  if (isAdmin()) loadStaff();
}

function personText(name, ...notes) {
  const box = el('div', 'person-text');
  box.append(el('strong', null, name), el('span', 'muted', notes.filter(Boolean).join(', ')));
  return box;
}

async function loadStaff() {
  const list = $('#staffList');
  if (!list.children.length) list.replaceChildren(el('p', 'muted', 'আনা হচ্ছে…'));
  try {
    const res = await api('/api/staff');
    if (!res.ok) throw new Error();
    const { staff } = await res.json();
    list.replaceChildren(...staff.map(staffRow));
    if (staff.length < 2) list.appendChild(el('p', 'muted', 'এখনো কোনো স্টাফ নেই। উপরের বাটন চেপে প্রথম স্টাফ যোগ করুন।'));
  } catch {
    const again = el('button', 'ghost', 'আবার চেষ্টা করুন');
    again.type = 'button';
    again.addEventListener('click', loadStaff);
    const p = el('p', 'err', 'স্টাফের তালিকা আনা যায়নি। ');
    p.appendChild(again);
    list.replaceChildren(p);
  }
}

function staffRow(u) {
  const row = el('article', 'staff-row' + (u.active ? '' : ' off'));
  const top = el('div', 'staff-top');
  const mine = u.id === state.me.id;
  const seen = !u.active ? '' : u.last_login_at ? `শেষ লগইন ${fmtAgoBn(u.last_login_at)}` : 'এখনো লগইন করেনি';
  top.append(avatarEl(u.name), personText(u.name + (mine ? ' (আপনি)' : ''), `@${u.username}`, seen));
  top.appendChild(el('span', 'pill ' + (!u.active ? 'out' : u.role !== 'staff' ? 'ok' : ''), u.active ? (u.owner ? 'মূল অ্যাডমিন' : ROLES[u.role]) : 'বন্ধ'));
  row.appendChild(top);
  if (u.owner && !mine) return row; // only the owner changes that account
  const edit = el('button', 'ghost', 'বদলান');
  edit.type = 'button';
  edit.setAttribute('aria-label', `${u.name}-এর অ্যাকাউন্ট বদলান`);
  edit.setAttribute('aria-expanded', 'false');
  edit.addEventListener('click', () => {
    const open = row.querySelector('form');
    if (open) open.remove(); else { row.appendChild(staffForm(u)); row.querySelector('input').focus(); }
    edit.setAttribute('aria-expanded', String(!open));
  });
  top.appendChild(edit);
  return row;
}

let fieldNo = 0;
function field(label, input, note) {
  const box = el('div', 'ai-field');
  const lab = el('label', null, label);
  input.id = 'acc-' + ++fieldNo;
  lab.htmlFor = input.id;
  box.append(lab, input);
  if (note) {
    const n = el('small', 'ai-hint', note);
    n.id = input.id + '-note';
    input.setAttribute('aria-describedby', n.id);
    box.appendChild(n);
  }
  return box;
}
function textInput(value, attrs) {
  const i = el('input');
  Object.assign(i, { type: 'text', autocomplete: 'off', value, ...attrs });
  return i;
}

// For a new account (no `u`) or one that exists.
function staffForm(u) {
  const mine = !!u && u.id === state.me.id;
  const form = el('form', 'ai-form staff-form');
  const grid = el('div', 'ai-grid-2');
  const name = textInput(u ? u.name : '', { required: true, maxLength: 60 });
  const username = textInput(u ? u.username : '', { required: true, minLength: 3, maxLength: 30, spellcheck: false, autocapitalize: 'none' });
  grid.append(field('নাম', name, 'কাস্টমারের চ্যাটে টিমের সবাই এই নাম দেখবে, কাস্টমার দেখবে না।'), field('ইউজারনেম', username, 'ইংরেজি অক্ষর বা সংখ্যা, যেমন rima'));
  let role; let password;
  if (!mine) {
    role = el('select');
    for (const r of ['staff', 'admin']) role.appendChild(Object.assign(el('option', null, ROLES[r]), { value: r }));
    role.value = u ? u.role : 'staff';
    const box = field('কাজ', role, ROLE_NOTES[role.value]);
    role.addEventListener('change', () => { box.querySelector('small').textContent = ROLE_NOTES[role.value]; });
    // Shown as typed: it has to be handed over to the person.
    password = textInput('', { required: !u, minLength: 8, maxLength: 200, autocomplete: 'new-password', spellcheck: false, autocapitalize: 'none' });
    grid.append(box, field(u ? 'নতুন পাসওয়ার্ড' : 'পাসওয়ার্ড', password, u ? 'ভুলে গেলে এখানে নতুন একটা দিন। না বদলালে ফাঁকা রাখুন।' : 'অন্তত ৮ অক্ষর। লিখে স্টাফকে দিন, পরে আর দেখা যাবে না।'));
  }
  form.appendChild(grid);

  const err = el('div', 'err');
  err.setAttribute('role', 'alert');
  const acts = el('div', 'ai-form-actions');
  const save = el('button', 'btn-primary', u ? 'সেভ করুন' : 'অ্যাকাউন্ট তৈরি করুন');
  save.type = 'submit';
  acts.appendChild(save);
  const send = async (btn, job, done) => {
    btn.disabled = true;
    err.textContent = '';
    try {
      const { user } = await job();
      if (mine) { showMe({ ...state.me, name: user.name, username: user.username }); loadAccount(); } else await loadStaff();
      if (!u) closeNewStaff();
      $('#staffMsg').textContent = done;
    } catch (e) { err.textContent = e.message; btn.disabled = false; }
  };
  if (u && !mine) {
    const off = el('button', 'ghost' + (u.active ? ' danger' : ''), u.active ? 'অ্যাকাউন্ট বন্ধ করুন' : 'আবার চালু করুন');
    off.type = 'button';
    off.addEventListener('click', () => {
      if (u.active && !confirm(`${u.name} এখনই লগআউট হয়ে যাবে, আর ঢুকতে পারবে না। পুরোনো মেসেজ থাকবে। বন্ধ করবেন?`)) return;
      send(off, () => postJson('/api/staff/' + u.id, { active: !u.active }, 'PATCH'), u.active ? `${u.name}-এর অ্যাকাউন্ট বন্ধ হয়েছে।` : `${u.name} আবার ঢুকতে পারবে।`);
    });
    acts.appendChild(off);
  }
  if (!u) {
    const cancel = el('button', 'ghost', 'বাতিল');
    cancel.type = 'button';
    cancel.addEventListener('click', closeNewStaff);
    acts.appendChild(cancel);
  }
  form.append(acts, err);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const b = { name: name.value, username: username.value };
    if (role) b.role = role.value;
    if (password && password.value) b.password = password.value;
    if (u) send(save, () => postJson('/api/staff/' + u.id, b, 'PATCH'), b.password || (role && b.role !== u.role) ? 'সেভ হয়েছে। তাকে আবার লগইন করতে হবে।' : 'সেভ হয়েছে।');
    else send(save, () => postJson('/api/staff', b), `${b.name.trim()}-এর অ্যাকাউন্ট তৈরি। ইউজারনেম আর পাসওয়ার্ডটা তাকে দিন।`);
  });
  return form;
}

function closeNewStaff() {
  $('#staffNew').replaceChildren();
  $('#staffAdd').classList.remove('hidden');
  $('#staffAdd').focus();
}

document.addEventListener('DOMContentLoaded', () => {
  $('#meBtn').addEventListener('click', () => switchTab('account'));
  $('#staffAdd').addEventListener('click', () => {
    $('#staffMsg').textContent = '';
    $('#staffAdd').classList.add('hidden');
    $('#staffNew').replaceChildren(staffForm());
    $('#staffNew input').focus();
  });
  $('#ownPassword').addEventListener('submit', async (e) => {
    e.preventDefault();
    const out = $('#ownPasswordMsg');
    const btn = $('#ownPassword button');
    const say = (text, ok) => { out.textContent = text; out.className = ok ? 'ok-msg' : 'err'; };
    say('');
    if ($('#pw-next').value !== $('#pw-again').value) return say('নতুন পাসওয়ার্ড দুইবার একরকম হয়নি।');
    btn.disabled = true;
    try {
      await postJson('/api/me/password', { current: $('#pw-now').value, next: $('#pw-next').value });
      $('#ownPassword').reset();
      say('পাসওয়ার্ড বদলেছে। অন্য ফোন বা কম্পিউটারে আবার লগইন করতে হবে।', true);
    } catch (err) { say(err.message); } finally { btn.disabled = false; }
  });
});
