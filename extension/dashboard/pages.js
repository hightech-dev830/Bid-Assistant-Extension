// One function per page; each renders into #view.
const TONE = { interview: 'ok2', offer: 'ok2', rejected: 'r', error: 'r', generating: 'a', stopped: 'a', started: 'a' };
const pill = (s) => `<span class="st ${TONE[s] || ''}">${esc(cap(s))}</span>`;
const ui = { profile: null, range: 'daily', apps: { q: '', status: '', profile_id: 0, page: 1 }, answers: { q: '', todo: false } };

async function pickProfile() {
  const [profiles, settings] = await Promise.all([api('GET', '/api/profiles'), api('GET', '/api/settings')]);
  settings.active_profile_id = await getActiveProfile(settings); // this browser's choice, not the account's
  const current = profiles.find((p) => p.id === ui.profile) || profiles.find((p) => p.id === settings.active_profile_id) || profiles[0];
  ui.profile = current ? current.id : null;
  return { profiles, current, settings };
}
async function countUnanswered() {
  const { current } = await pickProfile();
  return current ? (await api('GET', `/api/answers?profile_id=${current.id}`)).filter((a) => !a.answer).length : 0;
}

// ---- dashboard --------------------------------------------------------------
const TILE_ROWS = 10;
async function dashboardPage() {
  const [s, unanswered] = await Promise.all([api('GET', `/api/stats?tz_offset_min=${-new Date().getTimezoneOffset()}`), countUnanswered()]);
  const { current: p, settings } = await pickProfile();
  setBadge(unanswered);
  const date = (iso, opt) => new Date(iso + 'T00:00').toLocaleDateString([], opt);
  const RANGES = {
    daily: ['Daily', 'Bids per day, last 30 days', (l) => l.slice(8), (l) => date(l, { month: 'short', day: 'numeric' })],
    weekly: ['Weekly', 'Bids per week, last 12 weeks', (l) => date(l, { month: 'short', day: 'numeric' }), (l) => 'Week of ' + date(l, { month: 'short', day: 'numeric' })],
    monthly: ['Monthly', 'Bids per month, last 12 months', (l) => date(l + '-01', { month: 'short' }), (l) => date(l + '-01', { month: 'long', year: 'numeric' })],
  };
  const bars = (title, data, empty) => {
    const rows = Object.entries(data).sort((a, b) => b[1] - a[1]), total = rows.reduce((n, r) => n + r[1], 0);
    return `<div><h2>${title}</h2>${rows.map(([k, n]) => `<div class="bar"><p>${esc(cap(k))}<b>${n}</b></p><u><i style="width:${(n / total) * 100}%"></i></u></div>`).join('') || `<p class="none">${empty}</p>`}</div>`;
  };
  const tasks = [
    [!!settings.save_dir, 'Choose a folder for resume packs', 'settings', 'Open settings'],
    [!!p && !p.problems.length, p ? 'Upload the initial resume' : 'Add a profile', 'profiles', 'Open profile'],
    [!!p && !unanswered, unanswered ? `Answer ${unanswered} saved question${unanswered > 1 ? 's' : ''}` : 'Answer the saved questions', 'answers', 'Open answers'],
    [true, 'Database connected', 'settings', ''],
  ];
  const ready = tasks[0][0] && tasks[1][0];
  view.innerHTML = `<div class="head"><h1>Dashboard</h1></div>
    <div class="panel wall"><div class="tally"><div class="big">${s.today}</div><span>bids today</span>
      <dl><div><dt>This week</dt><dd>${s.week}</dd></div><div><dt>This month</dt><dd>${s.month}</dd></div><div><dt>All time</dt><dd>${s.total}</dd></div></dl></div>
      <div class="plot"><div class="ph"><div><h2 id="plotTitle"></h2><p class="sub" id="plotSub"></p></div>
        <div class="seg">${Object.entries(RANGES).map(([k, r]) => `<button data-range="${k}">${r[0]}</button>`).join('')}</div></div><div class="tiles" id="tiles"></div></div></div>
    <div class="low"><div class="panel todo"><h2>${!ready ? 'Finish setup to start bidding' : unanswered ? 'Keep autofill complete' : 'Ready to bid'}</h2>
      ${tasks.map(([done, text, hash, link]) => `<a href="#${hash}" class="${done ? 'done' : ''}"><i class="box">${done ? icon('check') : ''}</i>${esc(text)}${done ? '' : `<span>${link}</span>`}</a>`).join('')}</div>
      <div class="panel split">${bars('By profile', s.by_profile, 'Shows which profile sends the most bids.')}${bars('By status', s.by_status, 'Shows where your bids stand after you send them.')}${bars('Auto / manual', s.by_mode, 'Compares auto-applied bids with ones you finish yourself.')}</div></div>`;
  const draw = () => {
    const [, title, short, long] = RANGES[ui.range], rows = s[ui.range], per = Math.max(1, Math.ceil(Math.max(...rows.map((r) => r.count)) / TILE_ROWS));
    $('#plotTitle').textContent = title;
    $('#plotSub').textContent = per > 1 ? `Each tile is up to ${per} bids.` : 'Each tile is one bid.';
    $('#tiles').innerHTML = rows.map((r, i) => `<div class="col${i === rows.length - 1 ? ' now' : ''}" title="${esc(long(r.label))}: ${r.count} bid${r.count === 1 ? '' : 's'}"><div class="stack">${Array.from({ length: TILE_ROWS }, (_, k) => `<i class="${k < Math.ceil(r.count / per) ? 'f' : ''}"></i>`).join('')}</div>${esc(short(r.label))}</div>`).join('');
    $$('[data-range]').forEach((b) => b.classList.toggle('on', b.dataset.range === ui.range));
  };
  $$('[data-range]').forEach((b) => { b.onclick = () => { ui.range = b.dataset.range; draw(); }; });
  draw();
}

// ---- applications -----------------------------------------------------------
const STEPS = [['read', 'Read the job', 'Title, company, pay and description come from the page.'], ['write', 'First draft', 'Your initial resume is matched to this job (DeepSeek chat or the API chosen in Settings).'],
  ['done', 'Final resume', 'You get the final resume and cover letter as Word and PDF.'], ['fill', 'Autofill the form', 'Your profile and saved answers go into the page.']];

async function applicationsPage() {
  const f = ui.apps;
  const [list, profiles] = await Promise.all([
    api('GET', `/api/applications?q=${encodeURIComponent(f.q)}&status=${f.status}&profile_id=${f.profile_id}&page=${f.page}&page_size=10`), api('GET', '/api/profiles')]);
  const pages = Math.max(1, Math.ceil(list.total / list.page_size)), filtered = f.q || f.status || f.profile_id;
  const day = (iso) => new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric', ...(new Date(iso).getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
  view.innerHTML = `<div class="head"><h1>Applications</h1></div><div class="panel apps">
    <div class="tools"><div class="search">${icon('search')}<input id="q" type="search" aria-label="Search applications" placeholder="Search title, company, link, resume or description" value="${esc(f.q)}"></div>
      <select id="fStatus" aria-label="Status">${options([['', 'All statuses'], ...list.statuses.map((s) => [s, cap(s)])], f.status)}</select>
      <select id="fProfile" aria-label="Profile">${options([[0, 'All profiles'], ...profiles.map((p) => [p.id, p.name])], f.profile_id)}</select><span class="sub">${list.total} result${list.total === 1 ? '' : 's'}</span></div>
    <div id="app-body">${list.items.length ? `<table><thead><tr>${['Date', 'Job', 'Company', 'Profile', 'Resume', '', 'Autofill', 'Mode', 'Status'].map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>
      ${list.items.map((a) => `<tr data-id="${a.id}" tabindex="0"><td>${day(a.applied_at || a.created_at)}</td><td class="wide"><b>${esc(a.job.title)}</b></td><td>${esc(a.job.company)}</td><td>${esc(a.profile_name)}</td><td>${esc(a.resume_name || 'None')}</td>
        <td>${a.resume_name ? `<button class="btn line sm" data-preview="${a.id}" title="Open the resume made for this job">Preview</button>` : ''}</td>
        <td>${a.autofill_total ? `${a.autofill_filled} of ${a.autofill_total} fields` : 'Not run'}</td><td>${esc(cap(a.mode))}</td><td>${pill(a.status)}</td></tr>`).join('')}</tbody></table>`
    : filtered ? '<div class="blank"><p>No applications match these filters.</p><button class="btn soft" id="clear">Clear filters</button></div>'
      : `<div class="empty"><div><h2>No applications yet</h2><p>Open any job posting and press Auto apply. Every bid is saved here with the resume, autofill result and status.</p><a class="btn soft" href="#dashboard">Check your setup</a></div>
        <ol class="steps">${STEPS.map(([i, t, d]) => `<li><em>${icon(i)}</em><div><b>${t}</b><span>${d}</span></div></li>`).join('')}</ol></div>`}</div>
    <div class="foot"><button class="btn line sm" id="prev" ${f.page <= 1 ? 'disabled' : ''}>Previous</button><span>Page ${f.page} of ${pages}</span><button class="btn line sm" id="next" ${f.page >= pages ? 'disabled' : ''}>Next</button></div></div>`;
  const go = (patch) => { Object.assign(f, { page: 1 }, patch); guard(applicationsPage)(); };
  $('#q').onchange = (e) => go({ q: e.target.value });
  $('#fStatus').onchange = (e) => go({ status: e.target.value });
  $('#fProfile').onchange = (e) => go({ profile_id: Number(e.target.value) });
  if ($('#clear')) $('#clear').onclick = () => go({ q: '', status: '', profile_id: 0 });
  $('#prev').onclick = () => go({ page: f.page - 1 });
  $('#next').onclick = () => go({ page: f.page + 1 });
  $$('tbody tr').forEach((tr) => {
    tr.onclick = () => guard(applicationDialog)(tr.dataset.id, list.statuses);
    tr.onkeydown = (e) => { if (e.key === 'Enter' && e.target === tr) tr.onclick(); };
  });
  // The resume PDF of one application, without opening its details.
  $$('[data-preview]').forEach((b) => {
    b.onclick = (e) => { e.stopPropagation(); window.open(chrome.runtime.getURL(`dashboard/preview.html?app=${b.dataset.preview}`), '_blank'); };
  });
}

async function applicationDialog(id, statuses) {
  const a = await api('GET', `/api/applications/${id}`), when = (iso) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  const block = (title, text) => (text ? `<h2>${title}</h2><pre>${esc(text)}</pre>` : '');
  const m = openModal(`<div class="dh"><div><h1>${esc(a.job.title)}</h1><p class="sub">${esc([a.job.company, a.job.location, a.job.salary].filter(Boolean).join(', '))}</p></div>${pill(a.status)}</div>
    ${a.error ? `<div class="msg r">${esc(a.error)}</div>` : ''}
    ${a.review_notes.length ? `<div class="msg">Check before sending:<ul>${a.review_notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul></div>` : ''}
    <p><a href="${esc(safeUrl(a.job.url))}" target="_blank" rel="noopener">${esc(a.job.url)}</a></p>
    <p class="sub">${esc(a.profile_name)}${a.resume_template ? `, ${esc(a.resume_template)} template` : ''}, created ${when(a.created_at)}${a.applied_at ? `, applied ${when(a.applied_at)}` : ''}${a.output_dir ? `<br>${esc(a.output_dir)}` : ''}</p>
    <div class="g">${field('Status', `<select id="dStatus">${options(statuses.map((s) => [s, cap(s)]), a.status)}</select>`)}${field('Notes', input('id="dNotes"', a.notes), 8)}</div>
    ${block('Cover letter', a.cover_letter)}
    ${block('Resume', a.resume_json && [a.resume_json.headline, a.resume_json.summary, ...(a.resume_json.experience || []).map((j) => `${j.title}, ${j.company} (${j.start_date} to ${j.end_date})\n${(j.bullets || []).map((b) => '- ' + b).join('\n')}`)].filter(Boolean).join('\n\n'))}
    ${block('Job description', a.job.description)}
    ${block('History', a.events.map((e) => `${when(e.created_at)}  ${cap(e.type)}${e.detail.to ? ` (${e.detail.from} to ${e.detail.to})` : ''}`).join('\n'))}
    <div class="btns"><button class="btn" id="dSave">Save changes</button>${a.files.some((k) => k.startsWith('resume_')) ? '<button class="btn soft" id="dPreview">Preview resume</button>' : ''}${a.output_dir ? '<button class="btn soft" id="dFolder">Open folder</button>' : ''}<button class="btn line" data-close>Close</button><button class="btn danger" id="dDelete">${icon('trash')}Delete record</button></div>`);
  if ($('#dFolder')) $('#dFolder').onclick = () => api('POST', `/api/applications/${id}/open-folder`).catch((e) => toast(e.message, 'err'));
  if ($('#dPreview')) $('#dPreview').onclick = () => window.open(chrome.runtime.getURL(`dashboard/preview.html?app=${id}`), '_blank');
  $('#dSave').onclick = guard(async () => { await api('PUT', `/api/applications/${id}`, { status: $('#dStatus').value, notes: $('#dNotes').value }); m.close(); toast('Changes saved'); await applicationsPage(); });
  $('#dDelete').onclick = guard(async () => { if (!confirm('Delete this record? The saved files stay on disk.')) return; await api('DELETE', `/api/applications/${id}`); m.close(); await applicationsPage(); });
}

// ---- profiles ---------------------------------------------------------------
const PERSONAL = [['first_name', 'First name', 4], ['last_name', 'Last name', 4], ['email', 'Email', 4], ['phone', 'Phone', 4], ['address', 'Street address', 4],
  ['city', 'City', 3], ['state', 'State / province', 3], ['zip', 'ZIP / postal code', 3], ['country', 'Country', 3]];
const LINKS = [['linkedin', 'LinkedIn URL', 4, 'https://www.linkedin.com/in/'], ['github', 'GitHub URL', 4, 'https://github.com/'], ['website', 'Website / portfolio', 4, 'https://']];

async function addProfile() {
  const name = prompt("Person's name:");
  if (!name || !name.trim()) return;
  ui.profile = (await api('POST', '/api/profiles', { name: name.trim() })).id;
  await route();
}

// A profile as a .json file: details, prompts, template, initial resume and answers. Import makes a new profile.
async function exportProfile(p) {
  const data = await api('GET', `/api/profiles/${p.id}/export`);
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const name = p.name.replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '') || 'profile';
  Object.assign(document.createElement('a'), { href: url, download: `${name}_bid-profile_${new Date().toISOString().slice(0, 10)}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  toast('Profile exported. The file holds personal details and the resume: keep it private.');
}
const importInput = '<input type="file" id="importFile" accept=".json,application/json" hidden>';
function bindImport() {
  $('#import').onclick = () => $('#importFile').click();
  $('#importFile').onchange = guard(async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    let data;
    try { data = JSON.parse(await file.text()); } catch { throw new Error('This file is not a Bid Assistant profile (not valid JSON).'); }
    const p = await api('POST', '/api/profiles/import', data);
    ui.profile = p.id;
    await route();
    toast(`Imported as "${p.name}"`);
  });
}

async function profilesPage() {
  const { profiles, current: p, settings } = await pickProfile();
  if (!p) {
    view.innerHTML = `<div class="head"><h1>Profiles</h1></div><div class="panel blank"><p>Add the person whose applications you manage, or import a profile you exported before.</p><div class="btns"><button class="btn" id="add">${icon('plus')}New profile</button><button class="btn soft" id="import">Import profile</button></div>${importInput}</div>`;
    $('#add').onclick = guard(addProfile);
    bindImport();
    return;
  }
  const infoFields = (list) => list.map(([k, l, span, hint]) => field(l, input(`data-info="${k}" placeholder="${hint || ''}"`, p.info[k]), span)).join('');
  view.innerHTML = `<div class="head"><h1>Profiles</h1></div><div class="prof">
    <div class="panel plist">${profiles.map((x) => `<a href="#profiles" data-id="${x.id}" class="${x.id === p.id ? 'on' : ''}"><div class="av">${esc(initials(x.name))}</div><span>${esc(x.name)}<small>${x.id === settings.active_profile_id ? 'Active profile' : x.problems.length ? 'Not ready' : 'Ready'}</small></span></a>`).join('')}
      <button class="btn soft" id="add">${icon('plus')}New profile</button><button class="btn line" id="import">Import profile</button>${importInput}</div>
    <div class="panel">
      <div class="sec"><div id="ready"></div>
        <h2>Personal info</h2><p class="sub">Used in the resume header and to autofill forms.</p><div class="g">${field('Profile name', input('id="pName"', p.name))}${infoFields(PERSONAL)}</div></div>
      <div class="sec"><h2>Links</h2><p class="sub">Leave blank anything you don't want filled in.</p><div class="g">${infoFields(LINKS)}</div></div>
      <div class="sec"><div class="sech"><div><h2>Mailboxes</h2><p class="sub">This person's Gmail or Outlook, connected by signing in to Google or Microsoft. Auto apply reads it to pick up codes and verification links sites send during an application; you can also see recent mail and calendar events here. Read only: nothing is sent, moved or deleted. Connect only accounts whose owner agreed.</p></div>
        <span class="mbadd"><button class="btn soft sm" id="addGmail">${icon('plus')}Connect Gmail</button><button class="btn soft sm" id="addOutlook">${icon('plus')}Connect Outlook</button></span></div><div id="mailNew"></div><div id="mailboxes"></div></div>
      <div class="sec"><h2>Initial resume</h2><p class="sub">Goes to step 1 with your DeepSeek prompt: attached as it is to the DeepSeek chat, or sent as text to an API.</p>
        <div class="drop"><em>${icon('read')}</em><div><b id="resumeName"></b><span class="sub">Word or PDF</span></div><button class="btn soft" id="upload">Upload resume</button><input type="file" id="resumeFile" accept=".docx,.pdf" hidden></div></div>
      <div class="sec"><div class="sech"><div><h2>Resume template</h2><p class="sub">The look of the generated resume and cover letter. Applies to new bids.</p></div>
        <label class="tick" title="A random template for each bid"><input type="checkbox" class="sw" id="tplRandom" ${p.resume_template_mode === 'random' ? 'checked' : ''}>Random</label></div><div class="tplcur" id="tplCur"></div></div>
      <div class="two"><div class="sec"><div class="sech"><div><h2>DeepSeek prompt</h2><p class="sub">Step 1: sent with your initial resume and the job description to the DeepSeek chat or the API chosen in Settings.</p></div><button class="btn line sm" id="resetChat" title="The next bid starts a new DeepSeek chat">Reset thread</button></div><textarea class="mono" id="pDeepseek" rows="12" aria-label="DeepSeek prompt">${esc(p.deepseek_prompt)}</textarea></div>
        <div class="sec"><div class="sech"><div><h2>Claude prompt</h2><p class="sub">Step 2: the system prompt for the final resume and cover letter. Gets the step 1 resume JSON and the job description.</p></div></div><textarea class="mono" id="pClaude" rows="12" aria-label="Claude prompt">${esc(p.claude_prompt)}</textarea></div></div>
      <div class="acts"><button class="btn" id="save">Save profile</button><button class="btn line" id="export" title="Download this profile as a file you can import later">Export profile</button><button class="btn danger" id="del">${icon('trash')}Delete profile</button></div></div></div>`;

  $$('.plist a').forEach((a) => { a.onclick = (e) => { e.preventDefault(); ui.profile = Number(a.dataset.id); route(); }; });
  $('#add').onclick = guard(addProfile);
  bindImport();
  $('#export').onclick = guard(() => exportProfile(p));
  const status = (x) => {
    $('#ready').innerHTML = x.problems.length ? `<div class="msg">Before this profile can generate resumes:<ul>${x.problems.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></div>` : '';
    $('#resumeName').textContent = x.resume_name || 'No resume uploaded';
    $('#upload').textContent = x.resume_name ? 'Replace' : 'Upload resume';
  };
  status(p);
  showTemplate(p);
  mailboxSection(p);
  $('#tplRandom').onchange = guard(async (e) => {
    try {
      const saved = await api('PUT', `/api/profiles/${p.id}`, { resume_template_mode: e.target.checked ? 'random' : 'manual' });
      p.resume_template_mode = saved.resume_template_mode;
    } finally { e.target.checked = p.resume_template_mode === 'random'; }
    showTemplate(p);
    toast(p.resume_template_mode === 'random' ? 'Random template for each bid' : 'The chosen template is used for every bid');
  });
  $('#save').onclick = guard(async () => {
    const saved = await api('PUT', `/api/profiles/${p.id}`, {
      name: $('#pName').value.trim() || p.name, info: { ...p.info, ...Object.fromEntries($$('[data-info]').map((el) => [el.dataset.info, el.value.trim()])) },
      deepseek_prompt: $('#pDeepseek').value, claude_prompt: $('#pClaude').value });
    await route();
    const [first, ...more] = saved.problems;
    toast(first ? `Saved. Still needed: ${first}${more.length ? ` (and ${more.length} more, listed at the top)` : ''}` : 'Profile saved');
  });
  $('#upload').onclick = () => $('#resumeFile').click();
  $('#resumeFile').onchange = guard(async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const b64 = await new Promise((done, fail) => { const r = new FileReader(); r.onload = () => done(r.result.split(',')[1] || ''); r.onerror = fail; r.readAsDataURL(file); });
    e.target.value = '';
    status(await api('POST', `/api/profiles/${p.id}/base-resume`, { filename: file.name, b64 }));
    toast('Resume uploaded');
  });
  $('#resetChat').onclick = guard(async () => {
    const { dsThreads = {} } = await chrome.storage.local.get('dsThreads');
    delete dsThreads[p.id];
    await chrome.storage.local.set({ dsThreads });
    toast('The next bid starts a new DeepSeek chat');
  });
  $('#del').onclick = guard(async () => { if (!confirm(`Delete ${p.name} and its answers?`)) return; await api('DELETE', `/api/profiles/${p.id}`); ui.profile = null; await route(); });
}

// ---- profile mailboxes ---------------------------------------------------------
const MAIL_NAME = { gmail: 'Gmail', outlook: 'Outlook' };
const ago = (iso) => {
  if (!iso) return 'never';
  const m = Math.round((Date.now() - new Date(iso)) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
const mailState = (mb) => !mb.enabled ? '<span class="st">Off</span>'
  : mb.status === 'connected' ? '<span class="st ok2">Connected</span>' : mb.status === 'error' ? '<span class="st r">Needs attention</span>' : '<span class="st a">Not checked</span>';
const when = (iso, allDay) => { const d = new Date(iso); return allDay ? d.toLocaleDateString() : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }); };

// Opens Google's or Microsoft's sign-in in a popup and calls done() once it closes or reports back.
function oauthPopup(url, done) {
  const win = window.open(url, 'bidMailOAuth', 'width=520,height=700');
  if (!win) throw new Error('The browser blocked the sign-in window. Allow popups for this page and press Connect again.');
  let finished = false;
  const end = () => { if (finished) return; finished = true; clearInterval(t); window.removeEventListener('message', onMsg); done(); };
  const onMsg = (e) => { if (e.data?.type === 'bid-mailbox') setTimeout(end, 300); };
  window.addEventListener('message', onMsg);
  const t = setInterval(() => { if (win.closed) end(); }, 800);
}

async function mailboxSection(p) {
  const box = $('#mailboxes'), form = $('#mailNew');
  const draw = async () => { if (box.isConnected) render(await api('GET', `/api/profiles/${p.id}/mailboxes`)); };
  function render(list) {
    box.innerHTML = list.length ? list.map((mb) => `<div class="mb" data-id="${mb.id}">
      <div class="mbh"><b>${esc(mb.address || MAIL_NAME[mb.provider])}</b><span class="tag">${MAIL_NAME[mb.provider]}</span>${mailState(mb)}
        <span class="mbacts"><label class="tick sm" title="Auto apply reads this mailbox for codes and links"><input type="checkbox" data-act="use" ${mb.enabled ? 'checked' : ''}>Use</label>
        <button class="btn line sm" data-act="mail">Recent mail</button>
        ${mb.calendar ? '<button class="btn line sm" data-act="events">Calendar</button>' : ''}
        <button class="btn line sm" data-act="check">Check</button>
        ${mb.status === 'error' ? '<button class="btn soft sm" data-act="reconnect">Reconnect</button>' : ''}
        <button class="btn danger sm" data-act="disconnect">Disconnect</button></span></div>
      <p class="sub">Checked ${ago(mb.last_checked_at)}${mb.last_code_at ? ` · last code ${ago(mb.last_code_at)}` : ''}</p>
      ${mb.status === 'error' && mb.last_error ? `<div class="msg r">${esc(mb.last_error)}</div>` : ''}
      <div class="mbview"></div></div>`).join('')
      : '<p class="sub">No mailbox yet. Press Connect Gmail or Connect Outlook and sign in with this person\'s account.</p>';
    $$('[data-act]', box).forEach((el) => {
      const row = el.closest('.mb'), id = Number(row.dataset.id), mb = list.find((x) => x.id === id), view = $('.mbview', row);
      const act = guard(async () => {
        const kind = el.dataset.act;
        if (kind === 'use') { await api('PUT', `/api/mailboxes/${id}`, { enabled: el.checked }); return draw(); }
        if (kind === 'check') {
          el.disabled = true; el.textContent = 'Checking…';
          const r = await api('POST', `/api/mailboxes/${id}/check`);
          toast(r.status === 'connected' ? `${r.address} works` : r.last_error || 'Not connected', r.status === 'error');
          return draw();
        }
        if (kind === 'reconnect') { const { url } = await api('POST', `/api/mailboxes/${id}/reconnect`); return oauthPopup(url, draw); }
        if (kind === 'disconnect') {
          if (!confirm(`Disconnect ${mb.address || MAIL_NAME[mb.provider]} from ${p.name}? Bid Assistant loses access to this mailbox${mb.provider === 'gmail' ? ' and Google is told to drop it' : ''}.`)) return;
          await api('DELETE', `/api/mailboxes/${id}`);
          toast(`${mb.address || MAIL_NAME[mb.provider]} disconnected`);
          return draw();
        }
        if (view.dataset.open === kind) { view.innerHTML = ''; view.dataset.open = ''; return; }
        view.dataset.open = kind;
        view.innerHTML = '<p class="sub">Loading…</p>';
        try {
          if (kind === 'mail') {
            const r = await api('GET', `/api/mailboxes/${id}/messages?limit=15`);
            view.innerHTML = r.messages.length ? `<ul class="mblist">${r.messages.map((m) => `<li class="${m.unread ? 'unread' : ''}"><span class="who" title="${esc(m.from)}">${esc(m.from_name || m.from)}</span><span class="what"><b>${esc(m.subject || '(no subject)')}</b> <span class="sub">${esc(m.preview)}</span></span><time>${esc(when(m.received_at))}</time></li>`).join('')}</ul>` : '<p class="sub">No mail.</p>';
          } else {
            const r = await api('GET', `/api/mailboxes/${id}/events?days=14`);
            view.innerHTML = r.events.length ? `<ul class="mblist">${r.events.map((e) => `<li><time>${esc(when(e.start, e.all_day))}</time><span class="what"><b>${esc(e.title)}</b>${e.location ? ` <span class="sub">${esc(e.location)}</span>` : ''}</span>${e.link ? `<a href="${esc(safeUrl(e.link))}" target="_blank" rel="noreferrer">Open</a>` : ''}</li>`).join('')}</ul>` : '<p class="sub">Nothing in the next 14 days.</p>';
          }
        } catch (e) { view.innerHTML = `<div class="msg r">${esc(e.message)}</div>`; draw(); }
      });
      if (el.dataset.act === 'use') el.onchange = act; else el.onclick = act;
    });
  }

  const connect = (provider) => guard(async () => {
    form.innerHTML = '';
    const apps = await api('GET', '/api/mailboxes/apps');
    if (!apps[provider]) {
      form.innerHTML = `<div class="msg">${MAIL_NAME[provider]} needs your ${provider === 'gmail' ? 'Google OAuth client ID and secret' : 'Microsoft app (client) ID'} once, for every profile: add ${provider === 'gmail' ? 'them' : 'it'} in <a href="#settings">Settings → Mailboxes</a> (the steps are there), then press Connect again.</div>`;
      return;
    }
    const { url } = await api('POST', `/api/profiles/${p.id}/mailboxes/connect`, { provider });
    form.innerHTML = `<div class="msg">Sign in with ${esc(p.name)}'s ${MAIL_NAME[provider]} account in the window that opened and allow access. This page updates by itself.</div>`;
    oauthPopup(url, async () => { form.innerHTML = ''; await draw(); });
  });
  $('#addGmail').onclick = connect('gmail');
  $('#addOutlook').onclick = connect('outlook');
  await draw();
}

// ---- resume templates ---------------------------------------------------------
const tplTags = (t, current) => `<span class="tags">${t.id === current ? '<span class="tag on">In use</span>' : ''}${t.ats ? '<span class="tag ok">ATS-friendly</span>' : '<span class="tag">Two columns</span>'}<span class="tag">${esc(t.font)}</span></span>`;

async function showTemplate(p) {
  const box = $('#tplCur');
  try {
    const data = await api('GET', `/api/templates?profile_id=${p.id}`);
    if (!box.isConnected) return;
    const t = data.templates.find((x) => x.id === p.resume_template) || data.templates[0];
    box.innerHTML = p.resume_template_mode === 'random'
      ? `${resumeThumb(t, data.resume, data.info, 150)}<div><b>Random template</b><span class="sub">Each bid gets one of the ${data.templates.length} templates at random, never the same one twice in a row.</span>
        <span class="sub">With Random off: ${esc(t.name)}</span><button class="btn soft" id="pickTpl">Browse templates</button></div>`
      : `${resumeThumb(t, data.resume, data.info, 150)}<div><b>${esc(t.name)}</b><span class="sub">${esc(t.description)}</span>${tplTags(t)}
        <button class="btn soft" id="pickTpl">Choose template</button></div>`;
    $('#pickTpl').onclick = () => templateGallery(p, data);
  } catch (e) { box.innerHTML = `<div class="msg r">${esc(e.message)}</div>`; }
}

// All templates in a grid; one opens large, with its exact PDF on request.
function templateGallery(p, data) {
  const list = data.templates, pdfs = {};
  // Nothing is "in use" while Random is on.
  const current = () => (p.resume_template_mode === 'random' ? '' : p.resume_template);
  const m = openModal('', 'wide');
  // Choosing one template turns Random off.
  const choose = guard(async (t) => {
    const saved = await api('PUT', `/api/profiles/${p.id}`, { resume_template: t.id, resume_template_mode: 'manual' });
    Object.assign(p, { resume_template: saved.resume_template, resume_template_mode: saved.resume_template_mode });
    if ($('#tplRandom')) $('#tplRandom').checked = false;
    m.close();
    showTemplate(p);
    toast(`${t.name} template selected`);
  });
  function grid() {
    m.innerHTML = `<div class="dh"><div><h1>Choose a resume template</h1><p class="sub">${list.length} templates. The preview uses ${esc(p.name)}'s latest generated resume, or a sample until there is one. Click a template to see it large.</p></div><button class="btn line" data-close>Close</button></div>
      <div class="tpl-grid">${list.map((t) => `<button class="tpl-card ${t.id === current() ? 'on' : ''}" data-id="${t.id}">${resumeThumb(t, data.resume, data.info, 198)}<b>${esc(t.name)}</b><small>${esc(t.description)}</small>${tplTags(t, current())}</button>`).join('')}</div>`;
    $$('.tpl-card', m).forEach((b) => { b.onclick = () => detail(list.findIndex((t) => t.id === b.dataset.id)); });
  }
  function detail(at) {
    const t = list[at];
    m.innerHTML = `<div class="dh"><div><h1>${esc(t.name)}</h1><p class="sub">Template ${at + 1} of ${list.length}. Arrow keys move between templates.</p></div><button class="btn line" data-close>Close</button></div>
      <div class="tpl-detail"><div id="tplBig">${pdfs[t.id] ? `<iframe src="${pdfs[t.id]}" title="${esc(t.name)} PDF"></iframe>` : resumeThumb(t, data.resume, data.info, 560)}</div>
        <div class="side"><p>${esc(t.description)}</p>${tplTags(t, current())}
          <p class="sub">${t.ats ? 'One column in reading order: safe for applicant tracking systems.' : 'Two columns look good to people, but some applicant tracking systems read them out of order.'}</p>
          <button class="btn" id="tplUse" ${t.id === current() ? 'disabled' : ''}>${t.id === current() ? 'In use' : 'Use this template'}</button>
          <button class="btn soft" id="tplPdf" ${pdfs[t.id] ? 'disabled' : ''}>${pdfs[t.id] ? 'Showing the exact PDF' : 'Exact PDF preview'}</button>
          <div class="duo"><button class="btn line" id="tplPrev">Previous</button><button class="btn line" id="tplNext">Next</button></div>
          <button class="btn line" id="tplAll">All templates</button></div></div>`;
    $('#tplUse').onclick = () => choose(t);
    $('#tplPrev').onclick = () => detail((at - 1 + list.length) % list.length);
    $('#tplNext').onclick = () => detail((at + 1) % list.length);
    $('#tplAll').onclick = grid;
    // The real file, rendered by Word on the backend (takes several seconds).
    $('#tplPdf').onclick = guard(async () => {
      const b = $('#tplPdf');
      b.disabled = true;
      b.textContent = 'Rendering with Word...';
      try {
        const f = await api('POST', '/api/templates/preview', { template: t.id, profile_id: p.id });
        const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], { type: f.mime }));
        if (f.mime !== 'application/pdf') {
          Object.assign(document.createElement('a'), { href: url, download: f.filename }).click();
          throw new Error('PDF conversion is not available here, so the Word file was downloaded instead.');
        }
        pdfs[t.id] = url;
        if (m.open && b.isConnected) detail(at);
      } catch (e) {
        if (b.isConnected) { b.disabled = false; b.textContent = 'Exact PDF preview'; }
        throw e;
      }
    });
  }
  m.onkeydown = (e) => {
    if (!$('#tplPrev', m) || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    $(e.key === 'ArrowLeft' ? '#tplPrev' : '#tplNext', m).click();
  };
  grid();
}

// ---- answers ----------------------------------------------------------------
const CATEGORY_ORDER = ['Found on forms', 'Work eligibility', 'Availability', 'Compensation', 'Experience', 'General', 'Written answers', 'Your questions', 'Voluntary survey'];
const TYPES = [['text', 'Short text'], ['textarea', 'Long text'], ['boolean', 'Yes or no'], ['select', 'Choose one'], ['multiselect', 'Choose several'], ['number', 'Number'], ['date', 'Date']];

async function answersPage() {
  const { profiles, current: p } = await pickProfile();
  if (!p) { view.innerHTML = '<div class="head"><h1>Answers</h1></div><div class="panel blank"><p>Answers are saved for each person separately, so add a profile first.</p><a class="btn" href="#profiles">Open profiles</a></div>'; return; }
  const all = (await api('GET', `/api/answers?profile_id=${p.id}`)).sort((a, b) => CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category));
  const f = ui.answers;
  view.innerHTML = `<div class="head"><h1>Answers</h1><p class="sub">Autofill uses these on every form. New questions it finds are added here for you to answer once.</p>
      <div class="r"><select id="pick" aria-label="Profile">${options(profiles.map((x) => [x.id, x.name]), p.id)}</select><button class="btn" id="add">${icon('plus')}Add answer</button></div></div>
    <div class="panel" style="overflow:hidden"><div class="tools" style="padding:14px 22px"><div class="search">${icon('search')}<input id="q" type="search" aria-label="Search answers" placeholder="Search questions and answers" value="${esc(f.q)}"></div>
      <label class="chk"><input type="checkbox" class="sw" id="only" ${f.todo ? 'checked' : ''}><span id="onlyText"></span></label><span class="sub" id="total"></span></div><div id="groups"></div></div>`;
  const counts = () => { const n = all.filter((a) => !a.answer).length; $('#onlyText').textContent = `Only unanswered (${n})`; $('#total').textContent = `${all.length} questions`; setBadge(n); };

  function rowFor(a) {
    const row = document.createElement('div');
    // Choices save on click, so only typed answers need a Save button.
    row.className = ['boolean', 'select', 'multiselect'].includes(a.type) ? 'row instant' : 'row';
    row.innerHTML = `<p>${esc(a.question)}</p><div data-editor></div><div class="x"><span class="saved">${icon('check')}Saved</span><button class="btn save">Save</button><button class="btn danger del" aria-label="Delete question" title="Delete question">${icon('trash')}</button></div>`;
    let value = a.answer;
    const commit = guard(async (v) => {
      await api('PUT', `/api/answers/${a.id}`, { answer: v });
      a.answer = value = v;
      row.classList.remove('dirty'); row.classList.toggle('fixed', !!v); counts();
    });
    $('[data-editor]', row).replaceWith(answerEditor(a, (v) => { value = v; row.classList.toggle('dirty', v !== a.answer); }, commit));
    $('.save', row).onclick = () => (value ? commit(value) : toast('Enter an answer first', true));
    $('.del', row).onclick = guard(async () => { if (!confirm(`Delete "${a.question}"?`)) return; await api('DELETE', `/api/answers/${a.id}`); all.splice(all.indexOf(a), 1); counts(); row.remove(); });
    return row;
  }
  function draw() {
    const shown = all.filter((a) => `${a.question} ${a.answer}`.toLowerCase().includes(f.q.toLowerCase()));
    const groups = [['need', 'Needs an answer', 'Autofill skips these until you fill them in.', shown.filter((a) => !a.answer)], ['', 'Saved', '', f.todo ? [] : shown.filter((a) => a.answer && a.category !== 'Voluntary survey')],
      ['', 'Voluntary survey', 'Optional on every application. Set to decline unless you choose otherwise.', f.todo ? [] : shown.filter((a) => a.answer && a.category === 'Voluntary survey')]];
    $('#groups').innerHTML = '';
    for (const [cls, title, hint, rows] of groups) {
      if (!rows.length) continue;
      const box = document.createElement('div');
      box.className = cls;
      box.innerHTML = `<div class="grp"${$('#groups').children.length ? ' style="border-top:1px solid var(--line)"' : ''}>${title} <span>${hint}</span></div>`;
      box.append(...rows.map(rowFor));
      $('#groups').append(box);
    }
    if (!$('#groups').children.length) $('#groups').innerHTML = `<div class="blank">${f.todo && !f.q ? 'Every question has an answer.' : 'No questions match.'}</div>`;
  }
  counts(); draw();
  $('#q').oninput = (e) => { f.q = e.target.value; draw(); };
  $('#only').onchange = (e) => { f.todo = e.target.checked; draw(); };
  $('#pick').onchange = (e) => { ui.profile = Number(e.target.value); route(); };
  $('#add').onclick = () => questionDialog(p.id);
}

function questionDialog(profileId) {
  const m = openModal(`<h1>Add answer</h1><div class="g">${field('Question', input('id="nq"', ''), 8, 'As forms word it')}${field('Answer type', `<select id="nt">${options(TYPES, 'text')}</select>`)}${field('Choices', '<textarea id="no" rows="4"></textarea>', 12, 'One per line')}</div>
    <div id="nAnswer"></div><div class="btns"><button class="btn" id="nSave">Add answer</button><button class="btn line" data-close>Cancel</button></div>`);
  let answer = '';
  const choices = () => (['select', 'multiselect'].includes($('#nt').value) ? $('#no').value.split('\n').map((x) => x.trim()).filter(Boolean) : []);
  const sync = () => {
    answer = '';
    $('#no').closest('label').hidden = !['select', 'multiselect'].includes($('#nt').value);
    $('#nAnswer').replaceChildren(answerEditor({ type: $('#nt').value, options: choices(), answer: '', question: 'Answer' }, (v) => { answer = v; }, (v) => { answer = v; }));
  };
  $('#nt').onchange = sync; $('#no').oninput = sync; sync();
  $('#nSave').onclick = guard(async () => { await api('POST', '/api/answers', { profile_id: profileId, question: $('#nq').value, type: $('#nt').value, options: choices(), answer }); m.close(); await answersPage(); });
}

// ---- hotkeys --------------------------------------------------------------------
// Keep in step with content/hotkeys.js, which reads the same chrome.storage value on job pages.
const HOTKEY_DEFAULTS = { open: 'Alt+Shift+KeyB', generate: 'Alt+Shift+KeyG', auto: 'Alt+Shift+KeyA', fill: 'Alt+Shift+KeyF' };
const HOTKEY_LABELS = [['open', 'Open or close the panel'], ['generate', 'Generate resume'], ['auto', 'Auto apply'], ['fill', 'Autofill page']];
// Taken by Chrome or Windows before a page sees them.
const RESERVED_KEYS = ['Ctrl+KeyT', 'Ctrl+KeyW', 'Ctrl+KeyN', 'Ctrl+KeyL', 'Ctrl+KeyJ', 'Ctrl+KeyH', 'Ctrl+Tab', 'Ctrl+Shift+KeyT', 'Ctrl+Shift+KeyN',
  'Ctrl+Shift+KeyA', 'Ctrl+Shift+KeyB', 'Ctrl+Shift+KeyI', 'Ctrl+Shift+KeyJ', 'Alt+KeyF', 'Alt+KeyD', 'Alt+KeyE', 'Alt+F4', 'Alt+Tab',
  'Alt+Shift+KeyI', 'Alt+Shift+KeyT', 'Alt+Home', 'Alt+ArrowLeft', 'Alt+ArrowRight'];
const prettyKey = (c) => (c ? c.replace(/Key([A-Z])/, '$1').replace(/Digit(\d)/, '$1').replace(/\+/g, ' + ') : 'Off');

async function hotkeySettings() {
  const { hotkeys: saved } = await chrome.storage.local.get('hotkeys');
  const keys = { ...HOTKEY_DEFAULTS, ...saved };
  const box = $('#hotkeys');
  box.innerHTML = HOTKEY_LABELS.map(([k, label]) => field(label, `<input readonly class="hk" data-hk="${k}" value="${esc(prettyKey(keys[k]))}">`, 6)).join('')
    + '<div class="s12"><button class="btn line sm" id="hkReset">Restore defaults</button></div>';
  const store = () => chrome.storage.local.set({ hotkeys: keys });
  for (const el of $$('.hk', box)) {
    el.onfocus = () => { el.value = ''; el.placeholder = 'Press the keys'; };
    el.onblur = () => { el.value = prettyKey(keys[el.dataset.hk]); };
    el.onkeydown = guard(async (e) => {
      if (e.key === 'Tab') return;
      e.preventDefault();
      if (['Control', 'Alt', 'Shift', 'Meta', 'AltGraph'].includes(e.key)) return;
      if (e.key === 'Escape') { el.blur(); return; }
      if (e.key === 'Backspace' || e.key === 'Delete') { keys[el.dataset.hk] = ''; await store(); el.blur(); toast('Hotkey turned off'); return; }
      const combo = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Meta', e.code].filter(Boolean).join('+');
      if (!(e.ctrlKey || e.altKey || e.metaKey) && !/^F\d+$/.test(e.code)) throw new Error('Use Ctrl, Alt or Win with a key (or an F key), so normal typing is not taken.');
      if (RESERVED_KEYS.includes(combo)) throw new Error(`${prettyKey(combo)} is used by Chrome or Windows. Choose another.`);
      const other = HOTKEY_LABELS.find(([k]) => k !== el.dataset.hk && keys[k] === combo);
      if (other) throw new Error(`${prettyKey(combo)} is already used for ${other[1]}.`);
      keys[el.dataset.hk] = combo;
      await store();
      el.blur();
      toast(`Hotkey set: ${prettyKey(combo)}`);
    });
  }
  $('#hkReset').onclick = guard(async () => { Object.assign(keys, HOTKEY_DEFAULTS); await store(); await hotkeySettings(); toast('Default hotkeys restored'); });
}

// ---- settings ---------------------------------------------------------------
// id: [name, model setting, key setting, key label, key placeholder]
const PROVIDERS = { api: ['Claude API', 'claude_model', 'anthropic_api_key', 'Anthropic API key', 'sk-ant-...'], claude_code: ['Claude Code session', 'claude_code_model', null],
  openai: ['OpenAI API', 'openai_model', 'openai_api_key', 'OpenAI API key', 'sk-...'], deepseek: ['DeepSeek API', 'deepseek_model', 'deepseek_api_key', 'DeepSeek API key', 'sk-...'] };
// Step 1 can also run in the DeepSeek web chat, which the extension drives in this browser.
const DRAFT_PROVIDERS = { deepseek_web: ['DeepSeek chat (in this browser)'], ...PROVIDERS };
// Autofill answers want a light, fast model; these are used until one is chosen (OpenAI: its saved model).
const LIGHT_MODELS = { api: 'claude-haiku-5-5', claude_code: 'haiku', deepseek: 'deepseek-chat' };

async function settingsPage() {
  const [s, health, profiles] = await Promise.all([api('GET', '/api/settings'), api('GET', '/api/health'), api('GET', '/api/profiles')]);
  const active = await getActiveProfile(s);
  view.innerHTML = `<div class="head"><h1>Settings</h1></div><div class="panel">
    <div class="set"><div><h2>General</h2><p class="sub">Where resume packs are saved and which profile new bids use.</p></div><div class="g">${field('Save folder for resume packs', input('id="save_dir" placeholder="e.g. D:\\Bids"', s.save_dir), 6)}
      ${field('Active profile', `<select id="active">${options([['', 'None'], ...profiles.map((p) => [p.id, p.name])], active)}</select>`, 6, 'Stored in this browser')}${field('Backend URL', input('id="apiBase"', session.apiBase), 12, 'Stored in this browser')}</div></div>
    <div class="set"><div><h2>Step 1: first resume</h2><p class="sub">Gets the profile's DeepSeek prompt, your initial resume and the job description, and returns the resume as JSON. The DeepSeek chat runs in your own browser tab (stay logged in at chat.deepseek.com); an API gets the resume's text and runs in the backend.</p></div><div class="g" id="aiDraft"></div></div>
    <div class="set"><div><h2>Step 2: final resume</h2><p class="sub">The profile's Claude prompt is the system prompt; the step 1 resume JSON and the job description are the message. Returns the final resume and cover letter.</p></div><div class="g" id="aiFinal"></div></div>
    <div class="set"><div><h2>Autofill answers</h2><p class="sub">Picks the right choice in each dropdown and answers the questions your saved answers do not cover, from your saved answers, the resume and the job. A light, fast model is enough: Haiku by default.</p></div><div class="g" id="aiFill"></div></div>
    <div class="set"><div><h2>Auto apply</h2><p class="sub">After the resume is made, Auto apply opens the application, uploads the resume first, fills every field and checks that nothing required is empty (3 tries). With Submit on, it then submits and waits for the success message; anything it cannot finish is handed to you with a notification. If a reCAPTCHA appears, Auto apply tries the audio challenge with OpenAI Whisper (an OpenAI API key is needed); when Google refuses the challenge, it is handed to you. On Workday sites (myworkdayjobs.com) it also creates the site account with the profile's email and the password below, opens the verification link Workday emails to the profile's mailbox, and goes through every step.</p></div><div class="g">
      <label class="tick s12"><input type="checkbox" class="sw" id="autoSubmit" ${s.auto_submit !== false ? 'checked' : ''}>Submit the application by itself once every required field is filled</label>
      ${field('Job-site account password', input('id="sitePassword" autocomplete="new-password" placeholder="Used for every new Workday account"', s.site_password, 'password'), 12, "Workday makes you create an account on each company's site: this password is used for all of them, with the profile's email. Press Save settings after typing it.")}</div></div>
    <div class="set"><div><h2>Mailboxes</h2><p class="sub">Each profile's Gmail or Outlook is connected on the Profiles page by signing in to Google or Microsoft. That sign-in goes through your own OAuth apps, made once here for every profile. Access is read only: mail and calendar.</p></div><div class="g">
      ${field('Redirect URI (register this in both apps)', input('id="oauthRedirect" autocomplete="off" placeholder="http://localhost:8765/api/oauth/callback"', s.oauth_redirect_uri), 12, 'Leave empty for http://localhost:8765/api/oauth/callback. Change it only if the backend runs elsewhere; it must end with /api/oauth/callback.')}
      ${field('Google OAuth client ID', input('id="googleClientId" autocomplete="off" placeholder="…apps.googleusercontent.com"', s.google_client_id), 6)}
      ${field('Google OAuth client secret', input('id="googleClientSecret" autocomplete="new-password"', s.google_client_secret, 'password'), 6)}
      <details class="howto s12"${s.google_client_id ? '' : ' open'}><summary>How to make the Google app (10 minutes, once)</summary><ol>
        <li>Open <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noreferrer">Google Cloud → New project</a>, name it "Bid Assistant" and create it.</li>
        <li>Turn on the <a href="https://console.cloud.google.com/apis/library/gmail.googleapis.com" target="_blank" rel="noreferrer">Gmail API</a> and the <a href="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com" target="_blank" rel="noreferrer">Google Calendar API</a> (press Enable on each).</li>
        <li>Open <a href="https://console.cloud.google.com/auth/overview" target="_blank" rel="noreferrer">Google Auth Platform</a>: press Get started, app name "Bid Assistant", your email, audience <b>External</b>, finish.</li>
        <li>Under <b>Data access</b>, add the scopes <code>gmail.readonly</code> and <code>calendar.readonly</code>.</li>
        <li>Under <b>Audience</b>, press <b>Publish app</b> (In production). While it stays in Testing, Google ends every sign-in after 7 days and only listed test users can connect. Google shows an "unverified app" warning on sign-in: press Advanced → Go to Bid Assistant.</li>
        <li>Under <b>Clients</b>, create a client: type <b>Web application</b>, add the redirect URI above under Authorized redirect URIs, create, and copy the client ID and secret here.</li></ol></details>
      ${field('Microsoft app (client) ID', input('id="msClientId" autocomplete="off" placeholder="00000000-0000-0000-0000-000000000000"', s.ms_client_id), 6)}
      ${field('Microsoft client secret (only for a Web redirect)', input('id="msClientSecret" autocomplete="new-password"', s.ms_client_secret, 'password'), 6, 'Leave empty when the redirect URI is under "Mobile and desktop applications".')}
      <details class="howto s12"${s.ms_client_id ? '' : ' open'}><summary>How to make the Microsoft app (5 minutes, once)</summary><ol>
        <li>Open <a href="https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade" target="_blank" rel="noreferrer">Microsoft Entra → App registrations</a> and press <b>New registration</b>.</li>
        <li>Name it "Bid Assistant", choose <b>Accounts in any organizational directory and personal Microsoft accounts</b>. Under Redirect URI choose <b>Public client/native (mobile &amp; desktop)</b> and paste the redirect URI above. Register.</li>
        <li>Under Authentication → Settings turn on <b>Allow public client flows</b> and save. Without it Microsoft asks for a client secret.</li>
        <li>Under <b>API permissions</b>, add Microsoft Graph → Delegated → <b>Mail.Read</b> and <b>Calendars.Read</b> (User.Read is there already).</li>
        <li>Copy the <b>Application (client) ID</b> from Overview into the box above. No secret is needed.</li></ol></details>
      <div class="s12 mbcheck"><button class="btn soft" id="mailCheckAll">Check every mailbox now</button><span class="sub" id="mailSummary"></span></div></div></div>
    <div class="set"><div><h2>Proxy</h2><p class="sub">Sends the API calls (Claude, OpenAI, DeepSeek) and Claude Code sessions through a proxy. The DeepSeek chat runs in your browser and does not use it.</p></div><div class="g">
      <label class="tick s12"><input type="checkbox" class="sw" id="proxyOn" ${s.proxy_enabled ? 'checked' : ''}>Use a proxy for AI API calls</label>
      ${field('Proxy address', input('id="proxyUrl" autocomplete="off" placeholder="http://host:port or socks5://host:port"', s.proxy_url), 12)}
      ${field('Username', input('id="proxyUser" autocomplete="off" placeholder="Optional"', s.proxy_username), 6)}${field('Password', input('id="proxyPass" autocomplete="new-password" placeholder="Optional"', s.proxy_password, 'password'), 6)}
      <div class="s12"><button class="btn soft" id="proxyTest">Save and test connection</button></div></div></div>
    <div class="set"><div><h2>Job fetching</h2><p class="sub">How job-link-fetching/job_fetcher.py collects job links from company job sites (Greenhouse, Lever, Ashby, ...) and job boards (Remote OK, Remotive, ...). The interval applies to the running script within a minute, the rest at its next run.</p></div><div class="g">
      ${field('Fetch jobs every (minutes)', input('id="jobMinutes" min="5" max="10080"', s.job_fetch_minutes, 'number'), 6, 'At least 5 minutes')}
      ${field('Jobs kept per company', input('id="jobPerCompany" min="1" max="500"', s.job_fetch_per_company, 'number'), 6, 'The newest ones; older ones are replaced')}
      ${field('Proxy for job fetching', input('id="jobProxyUrl" autocomplete="off" placeholder="host:port, http://user:pass@host:port or socks5://host:port"', s.job_fetch_proxy_url), 8, 'Its own proxy, not the AI proxy above')}
      ${field('Use it', `<select id="jobProxyMode">${options([['all', 'For all job sites'], ['blocked', 'Only for sites that block this network'], ['off', 'Off']], s.job_fetch_proxy_mode)}</select>`, 4, 'A site the proxy cannot reach is read directly')}</div></div>
    <div class="set"><div><h2>Hotkeys</h2><p class="sub">Work on any job page, also while typing in an application form. Click a box and press the new keys; Backspace turns one off. Saved in this browser at once.</p></div><div class="g" id="hotkeys"></div></div>
    <div class="acts"><button class="btn" id="save">Save settings</button></div></div>
    <div class="panel db"><div class="set"><div><h2>Database</h2><p class="sub">Changing this reconnects the backend. Data is not copied between databases.</p>${health.db_ok ? `<div class="ok">${icon('check')}Connected</div>` : ''}</div>
      <div class="g">${dbFields(health.db)}<div class="s12"><button class="btn soft" id="dbSave">Save and reconnect</button></div></div></div></div>`;

  // One block per step: provider, model, and the provider's key (keys and model lists are shared by both steps).
  const steps = {
    draft: { box: '#aiDraft', list: DRAFT_PROVIDERS, provider: s.draft_provider || 'deepseek_web', effort: false },
    final: { box: '#aiFinal', list: PROVIDERS, provider: s.claude_provider, effort: true },
    fill: { box: '#aiFill', list: PROVIDERS, provider: s.autofill_provider || s.claude_provider, effort: false },
  };
  // Step 1 keeps its own model (draft_model); step 2 keeps one per provider.
  // ("" is a real choice for Claude Code: the account's default model.)
  const savedModel = (name, p) => {
    if (name === 'fill') return p === s.autofill_provider && s.autofill_model ? s.autofill_model : LIGHT_MODELS[p] || s[PROVIDERS[p][1]];
    return name === 'draft' && p === s.draft_provider ? s.draft_model ?? '' : s[PROVIDERS[p][1]];
  };
  function drawStep(name) {
    const st = steps[name], p = st.provider, id = (x) => name + x;
    const pick = field('Provider', `<select id="${id('Provider')}">${options(Object.entries(st.list).map(([k, v]) => [k, v[0]]), p)}</select>`);
    if (p === 'deepseek_web') {
      $(st.box).innerHTML = `${pick}${field('Edits before a new chat', input('id="dsEdits" min="1" max="50"', s.deepseek_max_edits, 'number'), 4)}`;
      $(`#${id('Provider')}`).onchange = (e) => { st.provider = e.target.value; drawStep(name); };
      return;
    }
    const [label, , secretKey, keyLabel, keyHint] = PROVIDERS[p];
    const withEffort = st.effort && p === 'api';
    $(st.box).innerHTML = `${pick}${field('Model', `<select id="${id('Model')}"></select>`, withEffort ? 4 : 8)}
      ${withEffort ? field('Effort', `<select id="effort">${options(['low', 'medium', 'high', 'xhigh', 'max'].map((e) => [e, cap(e)]), s.claude_effort)}</select>`) : ''}
      ${secretKey ? field(keyLabel, input(`id="${id('Key')}" autocomplete="off" placeholder="${keyHint}"`, s[secretKey], 'password'), 12) : ''}<p class="sub s12" id="${id('Note')}"></p>`;
    const model = () => $(`#${id('Model')}`), note = (t) => { $(`#${id('Note')}`).textContent = t; };
    const loadModels = async () => {
      const saved = savedModel(name, p);
      model().innerHTML = options([[saved, saved || 'Loading models']], saved);
      note('Loading models from your account.');
      try {
        const models = await api('GET', `/api/models?provider=${p}`);
        if (st.provider !== p || !model()) return;
        model().innerHTML = options([...(models.some((m) => m.id === saved) ? [] : [[saved, saved ? `${saved} (not available to this key)` : 'Choose a model']]), ...models.map((m) => [m.id, m.label])], saved);
        note(p === 'claude_code' ? 'Uses the Claude Code login on this computer. No API key needed.' : `${models.length} models available to this ${label} key.`);
      } catch (e) {
        if (st.provider !== p || !model()) return;
        model().innerHTML = options([[saved, saved || 'Add a key to see models']], saved);
        note(e.message);
      }
    };
    $(`#${id('Provider')}`).onchange = (e) => { st.provider = e.target.value; drawStep(name); };
    if (secretKey) {
      $(`#${id('Key')}`).onchange = guard(async (e) => {
        Object.assign(s, await api('PUT', '/api/settings', { [secretKey]: e.target.value.trim() }));
        drawAi(); // the other step may show the same key
      });
    }
    loadModels();
  }
  const drawAi = () => { drawStep('draft'); drawStep('final'); drawStep('fill'); };
  drawAi();
  hotkeySettings();
  const proxyValues = () => ({ proxy_enabled: $('#proxyOn').checked, proxy_url: $('#proxyUrl').value.trim(), proxy_username: $('#proxyUser').value.trim(), proxy_password: $('#proxyPass').value });
  const syncProxy = () => { for (const id of ['#proxyUrl', '#proxyUser', '#proxyPass']) $(id).disabled = !$('#proxyOn').checked; };
  $('#proxyOn').onchange = syncProxy;
  syncProxy();
  // The model list is fetched through the proxy, so loading it is the connection test.
  $('#proxyTest').onclick = guard(async () => {
    Object.assign(s, await api('PUT', '/api/settings', proxyValues()));
    const provider = steps.final.provider;
    const models = await api('GET', `/api/models?provider=${provider}`);
    toast(`${s.proxy_enabled ? 'Proxy works' : 'Proxy is off'}: ${PROVIDERS[provider][0]} answered with ${models.length} models`);
    drawAi();
  });
  $('#save').onclick = guard(async () => {
    const draft = steps.draft.provider, final = steps.final.provider, fill = steps.fill.provider;
    const STEP_NAMES = { draft: 'step 1', final: 'step 2', fill: 'autofill answers' };
    for (const [name, p] of [['draft', draft], ['final', final], ['fill', fill]]) {
      if (p !== 'deepseek_web' && p !== 'claude_code' && !$(`#${name}Model`).value) throw new Error(`Choose a ${PROVIDERS[p][0]} model for ${STEP_NAMES[name]} first.`);
    }
    session.apiBase = $('#apiBase').value.trim().replace(/\/+$/, '') || DEFAULT_API;
    await chrome.storage.local.set({ apiBase: session.apiBase });
    await setActiveProfile(Number($('#active').value) || null);
    Object.assign(s, await api('PUT', '/api/settings', { save_dir: $('#save_dir').value.trim(), ...proxyValues(),
      draft_provider: draft, ...(draft === 'deepseek_web' ? { deepseek_max_edits: Math.max(1, Number($('#dsEdits').value) || 6) } : { draft_model: $('#draftModel').value }),
      claude_provider: final, [PROVIDERS[final][1]]: $('#finalModel').value, ...(final === 'api' ? { claude_effort: $('#effort').value } : {}),
      autofill_provider: fill, autofill_model: $('#fillModel').value, auto_submit: $('#autoSubmit').checked, site_password: $('#sitePassword').value, ms_client_id: $('#msClientId').value.trim(), ms_client_secret: $('#msClientSecret').value.trim(),
      google_client_id: $('#googleClientId').value.trim(), google_client_secret: $('#googleClientSecret').value.trim(), oauth_redirect_uri: $('#oauthRedirect').value.trim(),
      job_fetch_minutes: Math.max(5, Number($('#jobMinutes').value) || 60),
      job_fetch_per_company: Math.max(1, Math.round(Number($('#jobPerCompany').value)) || 5),
      job_fetch_proxy_url: $('#jobProxyUrl').value.trim(), job_fetch_proxy_mode: $('#jobProxyMode').value }));
    toast('Settings saved');
    drawAi();
  });
  const mailSummary = (list) => {
    const used = list.filter((m) => m.enabled), bad = used.filter((m) => m.status !== 'connected');
    $('#mailSummary').textContent = !list.length ? 'No mailboxes yet.' : `${used.length} in use${bad.length ? `, ${bad.length} need attention: ${bad.map((m) => `${m.address || MAIL_NAME[m.provider]} (${m.profile_name})`).join(', ')}` : ', all connected'}.`;
  };
  api('GET', '/api/mailboxes').then(mailSummary, () => {});
  $('#mailCheckAll').onclick = guard(async (e) => {
    e.target.disabled = true;
    try { mailSummary(await api('POST', '/api/mailboxes/check-all')); } finally { e.target.disabled = false; }
  });
  $('#dbSave').onclick = guard(async () => { if (!confirm('Reconnect the backend to this database? You will need to log in again.')) return; const r = await saveDb(); if (!r.db_ok) throw new Error(r.db_error); logout(); });
}
const dbFields = (db, wide) => field('Host', input('id="dbHost"', db.host), wide ? 8 : 6) + field('Port', input('id="dbPort"', db.port, 'number'), wide ? 4 : 2) + field('Database', input('id="dbName"', db.database), wide ? 12 : 4)
  + field('User', input('id="dbUser"', db.user), 6) + field('Password', input('id="dbPass"', db.password, 'password'), 6);
const saveDb = () => api('POST', '/api/setup/db', { host: $('#dbHost').value, port: Number($('#dbPort').value), database: $('#dbName').value, user: $('#dbUser').value, password: $('#dbPass').value });

// ---- login --------------------------------------------------------------------
async function loginPage() {
  document.body.classList.add('out');
  let health = null, error = '';
  try { health = await api('GET', '/api/health'); } catch (e) { error = e.message; }
  view.innerHTML = `<div class="panel login"><div class="brand">${LOGO(30)}Bid Assistant</div>
    ${error ? `<div class="msg r">${esc(error)}</div>${field('Backend URL', input('id="apiBase"', session.apiBase), 12)}<button class="btn" id="retry">Retry</button>`
    : !health.db_ok ? `<div class="msg r">Database not connected: ${esc(health.db_error)}</div><div class="g">${dbFields(health.db, true)}</div><button class="btn" id="connect">Connect</button>`
      : `<form>${field('Username', input('id="user" autocomplete="username" autofocus', ''), 12)}${field('Password', input('id="pass" autocomplete="current-password"', '', 'password'), 12)}<button class="btn">Log in</button></form>`}</div>`;
  if ($('#retry')) $('#retry').onclick = async () => { session.apiBase = $('#apiBase').value.trim().replace(/\/+$/, '') || DEFAULT_API; await chrome.storage.local.set({ apiBase: session.apiBase }); loginPage(); };
  if ($('#connect')) $('#connect').onclick = guard(async () => { await saveDb(); loginPage(); });
  if ($('form')) $('form').onsubmit = (e) => {
    e.preventDefault();
    guard(async () => {
      const r = await api('POST', '/api/auth/login', { username: $('#user').value, password: $('#pass').value });
      Object.assign(session, { token: r.token, username: r.username });
      await chrome.storage.local.set({ token: r.token, username: r.username });
      route();
    })();
  };
}
