// Comments tab: what people wrote under the page's posts and what was answered.
// Loaded before app.js; it uses app.js helpers only when called.
const commentState = { mode: 'off', list: [], filter: 'todo', loading: false };

const COMMENT_MODES = [
  ['off', 'বন্ধ', 'কমেন্টে কিছু করে না।'],
  ['review', 'দেখে পাঠাব', 'উত্তর তৈরি করে রাখে, আপনি "পাঠান" চাপলে তবেই যায়।'],
  ['auto', 'নিজে পাঠাবে', 'কমেন্টে উত্তর দেয় আর ইনবক্সে প্রোডাক্ট কার্ড পাঠায়।'],
];
const COMMENT_STATUS = {
  new: ['⏳ উত্তর তৈরি হচ্ছে', ''], waiting: ['📝 আপনার অপেক্ষায়', 'wait'], sending: ['📤 যাচ্ছে…', ''],
  replied: ['✅ উত্তর গেছে', 'ok'], ignored: ['➖ উত্তর লাগেনি', ''], error: ['❌ যায়নি', 'out'],
};
const isTodo = (c) => c.status === 'waiting' || c.status === 'error' || !!c.needs_team;

async function loadComments() {
  if (commentState.loading) { commentState.again = true; return; }
  commentState.loading = true;
  try {
    const [comments, shop] = await Promise.all([api('/api/comments').then((r) => r.json()), api('/api/shop').then((r) => r.json())]);
    if (!Array.isArray(comments.comments)) return;
    Object.assign(commentState, { mode: comments.mode, list: comments.comments });
    shopState.shop = shop.shop;
    shopState.products = shop.products;
    updateCommentBadge();
    if (state.activeTab === 'comments') renderComments();
  } catch { /* the next event or visit tries again */ } finally {
    commentState.loading = false;
    if (commentState.again) { commentState.again = false; loadComments(); }
  }
}

function updateCommentBadge() {
  const n = commentState.list.filter(isTodo).length;
  $('#commentBadge').textContent = toBnDigits(n);
  $('#commentBadge').classList.toggle('hidden', !n);
}

function renderComments() {
  renderModeCards($('#commentModes'), COMMENT_MODES, commentState.mode, setCommentMode);
  const box = $('#commentTryProducts');
  const picked = new Set([...box.querySelectorAll('input:checked')].map((x) => x.value));
  box.innerHTML = '';
  for (const p of shopState.products) box.appendChild(checkbox(p.name, p.id, picked.has(String(p.id))));
  if (!shopState.products.length) box.appendChild(el('span', 'muted', 'আগে "প্রোডাক্ট" ট্যাবে পণ্য যোগ করুন।'));

  const list = $('#commentList');
  // Do not pull the text away from someone who is editing a reply.
  if (list.contains(document.activeElement) && document.activeElement.tagName === 'TEXTAREA') return;
  list.innerHTML = '';
  document.querySelectorAll('#commentFilter button').forEach((b) => {
    b.classList.toggle('active', b.dataset.f === commentState.filter);
    b.setAttribute('aria-pressed', String(b.dataset.f === commentState.filter));
  });
  const rows = commentState.filter === 'todo' ? commentState.list.filter(isTodo) : commentState.list;
  if (!rows.length) {
    list.appendChild(el('p', 'muted', commentState.filter === 'todo'
      ? 'এখন দেখার মতো কোনো কমেন্ট নেই।'
      : 'এখনো কোনো কমেন্ট আসেনি। মোড চালু থাকলে আর ওয়েবহুকে feed ফিল্ড থাকলে নতুন কমেন্ট এখানে আসবে।'));
  }
  for (const c of rows) list.appendChild(commentCard(c));
}

function checkbox(label, value, checked) {
  const lab = el('label');
  const box = el('input');
  box.type = 'checkbox'; box.value = value; box.checked = checked;
  lab.append(box, ' ' + label);
  return lab;
}

async function setCommentMode(mode) {
  if (mode === commentState.mode) return;
  if (mode === 'auto' && !confirm('এখন থেকে পোস্টের কমেন্টে সবার সামনে উত্তর যাবে, আর ইনবক্সে মেসেজ যাবে। চালু করব?')) return;
  $('#commentModeErr').textContent = '';
  try {
    const { shop } = await postJson('/api/shop', { comment_mode: mode, public_url: location.origin });
    commentState.mode = shop.comment_mode;
    renderComments();
  } catch (e) { $('#commentModeErr').textContent = e.message; }
}

function productNames(ids) {
  return ids.map((id) => shopState.products.find((p) => p.id === id)).filter(Boolean).map((p) => p.name).join(', ');
}

function commentCard(c) {
  const card = el('article', 'comment-card');
  const head = el('div', 'comment-head');
  head.appendChild(el('strong', null, c.user_name || 'ফেসবুক ব্যবহারকারী'));
  head.appendChild(el('span', 'muted', `${pageName(c.page_id)} · ${fmtAgoBn(c.created_time)}`));
  const [label, cls] = COMMENT_STATUS[c.status] || [c.status, ''];
  head.appendChild(el('span', 'pill ' + cls, label));
  if (c.needs_team) head.appendChild(el('span', 'pill out', '⚠️ টিমের দেখা দরকার'));
  card.appendChild(head);
  card.appendChild(el('p', 'comment-text', c.text));

  const post = el('details', 'comment-post');
  post.appendChild(el('summary', null, `পোস্টের পণ্য: ${productNames(c.post_product_ids) || 'জানা নেই, এখানে চাপ দিয়ে বেছে দিন'}`));
  if (c.post_message) post.appendChild(el('p', 'muted', c.post_message.slice(0, 300)));
  const checks = el('div', 'pr-checks');
  for (const p of shopState.products) checks.appendChild(checkbox(p.name, p.id, c.post_product_ids.includes(p.id)));
  post.appendChild(checks);
  const savePost = el('button', 'ghost', 'এই পণ্যগুলো ঠিক');
  savePost.type = 'button';
  savePost.addEventListener('click', () => run(savePost, () => postJson('/api/posts/' + encodeURIComponent(c.post_id) + '/products', {
    product_ids: [...checks.querySelectorAll('input:checked')].map((x) => Number(x.value)),
  })));
  post.appendChild(savePost);
  if (/^https:\/\//.test(c.post_permalink || '')) {
    const a = el('a', 'comment-link', 'ফেসবুকে পোস্টটা দেখুন');
    a.href = c.post_permalink; a.target = '_blank'; a.rel = 'noopener noreferrer';
    post.appendChild(a);
  }
  card.appendChild(post);

  const err = el('div', 'err', c.error || '');
  err.setAttribute('role', 'alert');
  const run = async (btn, job) => {
    btn.disabled = true;
    err.textContent = '';
    try { await job(); document.activeElement.blur(); await loadComments(); } catch (e) { err.textContent = e.message; } finally { btn.disabled = false; }
  };

  if (c.status === 'waiting' || c.status === 'error') {
    const ta = el('textarea');
    ta.rows = 2; ta.maxLength = 1000; ta.value = c.public_text;
    ta.setAttribute('aria-label', 'কমেন্টের উত্তর');
    ta.placeholder = 'কমেন্টে যা লিখবেন…';
    card.appendChild(ta);
    const inbox = productNames(c.product_ids) || c.dm_text;
    let dm = null;
    if (inbox && !c.dm_sent) {
      const lab = checkbox(`ইনবক্সেও পাঠাও: ${inbox}`, 'dm', true);
      lab.className = 'comment-dm';
      dm = lab.querySelector('input');
      card.appendChild(lab);
    }
    const acts = el('div', 'ai-form-actions');
    const send = el('button', 'btn-primary', 'পাঠান');
    send.type = 'button';
    send.addEventListener('click', () => run(send, () => postJson('/api/comments/' + encodeURIComponent(c.id) + '/send', { public_text: ta.value, dm: dm ? dm.checked : true })));
    acts.append(send, ignoreButton('উত্তর লাগবে না'));
    card.appendChild(acts);
  } else {
    if (c.public_text && c.status === 'replied') card.appendChild(el('p', 'comment-reply', '↳ ' + c.public_text));
    if (c.dm_sent) card.appendChild(el('span', 'muted', '💬 ইনবক্সে গেছে: ' + (productNames(c.product_ids) || c.dm_text)));
    if (c.needs_team) card.appendChild(ignoreButton('দেখেছি'));
  }
  card.appendChild(err);
  return card;

  function ignoreButton(label) {
    const b = el('button', 'ghost', label);
    b.type = 'button';
    b.addEventListener('click', () => run(b, () => postJson('/api/comments/' + encodeURIComponent(c.id) + '/ignore')));
    return b;
  }
}

document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('#commentFilter button').forEach((b) => b.addEventListener('click', () => {
    commentState.filter = b.dataset.f;
    renderComments();
  }));
  $('#commentTryForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const out = $('#commentTryOut');
    const btn = $('#commentTryBtn');
    btn.disabled = true;
    out.textContent = 'উত্তর তৈরি হচ্ছে…';
    try {
      const { plan } = await postJson('/api/comments/try', {
        text: $('#commentTryText').value, post_text: $('#commentTryPost').value,
        product_ids: [...document.querySelectorAll('#commentTryProducts input:checked')].map((x) => Number(x.value)),
      });
      out.innerHTML = '';
      if (!plan) out.textContent = 'নিরাপদ উত্তর তৈরি হয়নি। আসল কমেন্ট হলে টিমের জন্য রেখে দিত।';
      else if (plan.action === 'ignore') out.textContent = '➖ এই কমেন্টে উত্তর দিত না।';
      else {
        if (plan.action === 'team') out.appendChild(el('div', null, '⚠️ টিমকেও জানাত'));
        out.appendChild(el('div', 'comment-reply', '↳ ' + plan.publicText));
        const inbox = plan.products.map((p) => p.name).join(', ') || plan.dm;
        out.appendChild(el('div', 'muted', inbox ? '💬 ইনবক্সে যেত: ' + inbox : 'ইনবক্সে কিছু যেত না'));
      }
    } catch (err) { out.textContent = err.message; } finally { btn.disabled = false; }
  });
});
