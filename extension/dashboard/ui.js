// Shared helpers: API access, escaping, toasts, dialogs, and the typed answer editors.
const DEFAULT_API = 'http://127.0.0.1:8765';
// Lucide icons (ISC)
const ICONS = {
  dashboard: '<rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/>',
  applications: '<path d="M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/><rect width="20" height="14" x="2" y="6" rx="2"/>',
  profiles: '<circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/>',
  answers: '<path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719"/><path d="M9 9.5a3 2.5 0 0 1 6 0c0 2-2 2-3 3.5"/><path d="M12 17h.01"/>',
  settings: '<path d="M10 5H3"/><path d="M12 19H3"/><path d="M14 3v4"/><path d="M16 17v4"/><path d="M21 12h-9"/><path d="M21 19h-5"/><path d="M21 5h-7"/><path d="M8 10v4"/><path d="M8 12H3"/>',
  logout: '<path d="m16 17 5-5-5-5"/><path d="M21 12H9"/><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  search: '<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  trash: '<path d="M10 11v6"/><path d="M14 11v6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  read: '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><circle cx="11.5" cy="14.5" r="2.5"/><path d="M13.3 16.3 15 18"/>',
  write: '<path d="M14.364 13.634a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506l4.013-4.009a1 1 0 0 0-3.004-3.004z"/><path d="M14.487 7.858A1 1 0 0 1 14 7V2"/><path d="M20 19.645V20a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l2.516 2.516"/><path d="M8 18h1"/>',
  done: '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="m9 15 2 2 4-4"/>',
  fill: '<path d="M12 20h-1a2 2 0 0 1-2-2 2 2 0 0 1-2 2H6"/><path d="M13 8h7a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-7"/><path d="M5 16H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h1"/><path d="M6 4h1a2 2 0 0 1 2 2 2 2 0 0 1 2-2h1"/><path d="M9 6v12"/>',
};
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const view = $('#view');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : '#');
const session = { apiBase: DEFAULT_API, token: '', username: '' };

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(session.apiBase + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(session.token ? { Authorization: 'Bearer ' + session.token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) { throw new Error(`Cannot reach the backend at ${session.apiBase}. Start backend/run.bat, then retry.`); }
  const data = await res.json().catch(() => null);
  if (res.status === 401 && path !== '/api/auth/login') { logout(); throw new Error('Please log in again.'); }
  if (res.status === 404 && data && data.detail === 'Not Found') throw new Error('The backend is still running an older version. Close it and start backend/run.bat again.');
  if (!res.ok) throw new Error((data && typeof data.detail === 'string' && data.detail) || res.statusText);
  return data;
}

// The active profile is kept per browser (chrome.storage.local), so each browser or Chrome profile can bid
// for a different person. Until this browser has chosen one, the old account-wide value is used once.
async function getActiveProfile(settings) {
  const { activeProfileId } = await chrome.storage.local.get('activeProfileId');
  if (activeProfileId !== undefined) return activeProfileId;
  const legacy = (settings && settings.active_profile_id) || null;
  if (legacy) await chrome.storage.local.set({ activeProfileId: legacy });
  return legacy;
}
const setActiveProfile = (id) => chrome.storage.local.set({ activeProfileId: id || null });

function toast(message, bad = false) {
  const t = $('#toast');
  t.textContent = message; t.className = bad ? 'bad' : ''; t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, bad || message.length > 40 ? 7000 : 2200);
}
const guard = (fn) => async (...args) => { try { return await fn(...args); } catch (e) { toast(e.message, true); } };

const icon = (name) => `<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
const LOGO = (size) => `<svg class="logo" width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect y="17" width="7" height="7" rx="2" opacity=".6"/><rect x="8.5" y="17" width="7" height="7" rx="2" opacity=".8"/><rect x="8.5" y="8.5" width="7" height="7" rx="2" opacity=".8"/><rect x="17" y="17" width="7" height="7" rx="2"/><rect x="17" y="8.5" width="7" height="7" rx="2"/><rect x="17" width="7" height="7" rx="2"/></svg>`;
const initials = (name) => String(name || '?').trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
const cap = (s) => s[0].toUpperCase() + s.slice(1);
// span = columns out of 12
const field = (label, control, span = 4, hint = '') => `<label class="s${span}">${esc(label)}${hint ? `<small>${esc(hint)}</small>` : ''}${control}</label>`;
const input = (attrs, value, type = 'text') => `<input type="${type}" ${attrs} value="${esc(value)}">`;
const options = (list, current) => list.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(current ?? '') ? 'selected' : ''}>${esc(l)}</option>`).join('');

function openModal(html, cls = '') {
  const m = $('#modal');
  m.className = cls;
  m.innerHTML = html;
  m.showModal();
  m.onclick = (e) => { if (e.target === m || e.target.closest('[data-close]')) m.close(); };
  return m;
}

// Editor for one answer, by type. Choices call commit(value) at once; typed answers call edit(value)
// on every keystroke and commit(value) on Enter, so the row can show its Save button.
// boolean -> Yes/No, select -> chips or dropdown, multiselect -> chips ("A; B"), the rest -> input.
function answerEditor(a, edit, commit) {
  const el = document.createElement('div');
  const choices = a.type === 'boolean' ? ['Yes', 'No'] : a.options;
  if (a.type === 'boolean' || a.type === 'multiselect' || (a.type === 'select' && choices.length <= 4)) {
    const multi = a.type === 'multiselect';
    let picked = a.answer ? (multi ? a.answer.split('; ') : [a.answer]) : [];
    el.className = 'chips';
    for (const c of new Set([...choices, ...picked])) {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = c;
      b.onclick = () => { picked = picked.includes(c) ? picked.filter((x) => x !== c) : multi ? [...picked, c] : [c]; paint(); commit(picked.join('; ')); };
      el.append(b);
    }
    const paint = () => $$('button', el).forEach((b) => { const on = picked.includes(b.textContent); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    paint();
    return el;
  }
  const extra = a.answer && !choices.includes(a.answer) ? [a.answer] : [];
  el.innerHTML = a.type === 'select' ? `<select>${options([['', 'Choose an answer'], ...[...choices, ...extra].map((o) => [o, o])], a.answer)}</select>`
    : a.type === 'textarea' ? `<textarea rows="3" placeholder="Type your answer">${esc(a.answer)}</textarea>`
      : input('placeholder="Type your answer"', a.answer, { date: 'date', number: 'number' }[a.type] || 'text');
  const control = el.firstElementChild;
  control.setAttribute('aria-label', a.question);
  if (a.type === 'select') control.onchange = () => commit(control.value);
  else {
    control.oninput = () => edit(control.value.trim());
    if (a.type !== 'textarea') control.onkeydown = (e) => { if (e.key === 'Enter') commit(control.value.trim()); };
  }
  return el;
}
