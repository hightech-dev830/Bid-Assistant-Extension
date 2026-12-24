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
const STEPS = [['read', 'Read the job', 'Title, company, pay and description come from the page.'], ['write', 'Draft with DeepSeek', 'Your initial resume is matched to this job.'],
  ['done', 'Finish with Claude', 'You get the final resume and cover letter as Word and PDF.'], ['fill', 'Autofill the form', 'Your profile and saved answers go into the page.']];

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
    <div id="app-body">${list.items.length ? `<table><thead><tr>${['Date', 'Job', 'Company', 'Profile', 'Resume', 'Autofill', 'Mode', 'Status'].map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>
      ${list.items.map((a) => `<tr data-id="${a.id}" tabindex="0"><td>${day(a.applied_at || a.created_at)}</td><td class="wide"><b>${esc(a.job.title)}</b></td><td>${esc(a.job.company)}</td><td>${esc(a.profile_name)}</td><td>${esc(a.resume_name || 'None')}</td>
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
    tr.onkeydown = (e) => { if (e.key === 'Enter') tr.onclick(); };
  });
}

async function applicationDialog(id, statuses) {
  const a = await api('GET', `/api/applications/${id}`), when = (iso) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  const block = (title, text) => (text ? `<h2>${title}</h2><pre>${esc(text)}</pre>` : '');
  const m = openModal(`<div class="dh"><div><h1>${esc(a.job.title)}</h1><p class="sub">${esc([a.job.company, a.job.location, a.job.salary].filter(Boolean).join(', '))}</p></div>${pill(a.status)}</div>
    ${a.error ? `<div class="msg r">${esc(a.error)}</div>` : ''}
    ${a.review_notes.length ? `<div class="msg">Check before sending:<ul>${a.review_notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul></div>` : ''}
    <p><a href="${esc(safeUrl(a.job.url))}" target="_blank" rel="noopener">${esc(a.job.url)}</a></p>
    <p class="sub">${esc(a.profile_name)}, created ${when(a.created_at)}${a.applied_at ? `, applied ${when(a.applied_at)}` : ''}${a.output_dir ? `<br>${esc(a.output_dir)}` : ''}</p>
    <div class="g">${field('Status', `<select id="dStatus">${options(statuses.map((s) => [s, cap(s)]), a.status)}</select>`)}${field('Notes', input('id="dNotes"', a.notes), 8)}</div>
    ${block('Cover letter', a.cover_letter)}
    ${block('Resume', a.resume_json && [a.resume_json.headline, a.resume_json.summary, ...(a.resume_json.experience || []).map((j) => `${j.title}, ${j.company} (${j.start_date} to ${j.end_date})\n${(j.bullets || []).map((b) => '- ' + b).join('\n')}`)].filter(Boolean).join('\n\n'))}
    ${block('Job description', a.job.description)}
    ${block('History', a.events.map((e) => `${when(e.created_at)}  ${cap(e.type)}${e.detail.to ? ` (${e.detail.from} to ${e.detail.to})` : ''}`).join('\n'))}
    <div class="btns"><button class="btn" id="dSave">Save changes</button><button class="btn line" data-close>Close</button><button class="btn danger" id="dDelete">${icon('trash')}Delete record</button></div>`);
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
      <div class="sec"><h2>Initial resume</h2><p class="sub">Attached as it is to the DeepSeek chat with your DeepSeek prompt.</p>
        <div class="drop"><em>${icon('read')}</em><div><b id="resumeName"></b><span class="sub">Word or PDF</span></div><button class="btn soft" id="upload">Upload resume</button><input type="file" id="resumeFile" accept=".docx,.pdf" hidden></div></div>
      <div class="sec"><h2>Resume template</h2><p class="sub">The look of the generated resume and cover letter. Applies to new bids.</p><div class="tplcur" id="tplCur"></div></div>
      <div class="two"><div class="sec"><div class="sech"><div><h2>DeepSeek prompt</h2><p class="sub">Step 1: sent to DeepSeek with your initial resume and the job description.</p></div><button class="btn line sm" id="resetChat" title="The next bid starts a new DeepSeek chat">Reset thread</button></div><textarea class="mono" id="pDeepseek" rows="12" aria-label="DeepSeek prompt">${esc(p.deepseek_prompt)}</textarea></div>
        <div class="sec"><div class="sech"><div><h2>Claude prompt</h2><p class="sub">Step 2: the system prompt for the final resume and cover letter. Gets the DeepSeek JSON and the job description.</p></div></div><textarea class="mono" id="pClaude" rows="12" aria-label="Claude prompt">${esc(p.claude_prompt)}</textarea></div></div>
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

// ---- resume templates ---------------------------------------------------------
const tplTags = (t, current) => `<span class="tags">${t.id === current ? '<span class="tag on">In use</span>' : ''}${t.ats ? '<span class="tag ok">ATS-friendly</span>' : '<span class="tag">Two columns</span>'}<span class="tag">${esc(t.font)}</span></span>`;

async function showTemplate(p) {
  const box = $('#tplCur');
  try {
    const data = await api('GET', `/api/templates?profile_id=${p.id}`);
    if (!box.isConnected) return;
    const t = data.templates.find((x) => x.id === p.resume_template) || data.templates[0];
    box.innerHTML = `${resumeThumb(t, data.resume, data.info, 150)}<div><b>${esc(t.name)}</b><span class="sub">${esc(t.description)}</span>${tplTags(t)}
      <button class="btn soft" id="pickTpl">Choose template</button></div>`;
    $('#pickTpl').onclick = () => templateGallery(p, data);
  } catch (e) { box.innerHTML = `<div class="msg r">${esc(e.message)}</div>`; }
}

// All templates in a grid; one opens large, with its exact PDF on request.
function templateGallery(p, data) {
  const list = data.templates, pdfs = {};
  const m = openModal('', 'wide');
  const choose = guard(async (t) => {
    const saved = await api('PUT', `/api/profiles/${p.id}`, { resume_template: t.id });
    p.resume_template = saved.resume_template;
    m.close();
    showTemplate(p);
    toast(`${t.name} template selected`);
  });
  function grid() {
    m.innerHTML = `<div class="dh"><div><h1>Choose a resume template</h1><p class="sub">${list.length} templates. The preview uses ${esc(p.name)}'s latest generated resume, or a sample until there is one. Click a template to see it large.</p></div><button class="btn line" data-close>Close</button></div>
      <div class="tpl-grid">${list.map((t) => `<button class="tpl-card ${t.id === p.resume_template ? 'on' : ''}" data-id="${t.id}">${resumeThumb(t, data.resume, data.info, 198)}<b>${esc(t.name)}</b><small>${esc(t.description)}</small>${tplTags(t, p.resume_template)}</button>`).join('')}</div>`;
    $$('.tpl-card', m).forEach((b) => { b.onclick = () => detail(list.findIndex((t) => t.id === b.dataset.id)); });
  }
  function detail(at) {
    const t = list[at];
    m.innerHTML = `<div class="dh"><div><h1>${esc(t.name)}</h1><p class="sub">Template ${at + 1} of ${list.length}. Arrow keys move between templates.</p></div><button class="btn line" data-close>Close</button></div>
      <div class="tpl-detail"><div id="tplBig">${pdfs[t.id] ? `<iframe src="${pdfs[t.id]}" title="${esc(t.name)} PDF"></iframe>` : resumeThumb(t, data.resume, data.info, 560)}</div>
        <div class="side"><p>${esc(t.description)}</p>${tplTags(t, p.resume_template)}
          <p class="sub">${t.ats ? 'One column in reading order: safe for applicant tracking systems.' : 'Two columns look good to people, but some applicant tracking systems read them out of order.'}</p>
          <button class="btn" id="tplUse" ${t.id === p.resume_template ? 'disabled' : ''}>${t.id === p.resume_template ? 'In use' : 'Use this template'}</button>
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
// id: [name, model setting, key setting]
const PROVIDERS = { api: ['Claude API', 'claude_model', 'anthropic_api_key'], claude_code: ['Claude Code session', 'claude_code_model', null], openai: ['OpenAI API', 'openai_model', 'openai_api_key'] };

async function settingsPage() {
  const [s, health, profiles] = await Promise.all([api('GET', '/api/settings'), api('GET', '/api/health'), api('GET', '/api/profiles')]);
  const active = await getActiveProfile(s);
  view.innerHTML = `<div class="head"><h1>Settings</h1></div><div class="panel">
    <div class="set"><div><h2>General</h2><p class="sub">Where resume packs are saved and which profile new bids use.</p></div><div class="g">${field('Save folder for resume packs', input('id="save_dir" placeholder="e.g. D:\\Bids"', s.save_dir), 6)}
      ${field('Active profile', `<select id="active">${options([['', 'None'], ...profiles.map((p) => [p.id, p.name])], active)}</select>`, 6, 'Stored in this browser')}${field('Backend URL', input('id="apiBase"', session.apiBase), 12, 'Stored in this browser')}</div></div>
    <div class="set"><div><h2>DeepSeek</h2><p class="sub">Step 1: gets the DeepSeek prompt, your initial resume and the job description in your own DeepSeek web chat, and returns the resume as JSON. Stay logged in at chat.deepseek.com.</p></div><div class="g">
      ${field('Edits before a new chat', input('id="dsEdits" min="1" max="50"', s.deepseek_max_edits, 'number'), 6)}</div></div>
    <div class="set"><div><h2>Final resume</h2><p class="sub">Step 2: the profile's Claude prompt is the system prompt; the DeepSeek resume JSON and the job description are the message. Returns the final resume and cover letter.</p></div><div class="g" id="ai"></div></div>
    <div class="set"><div><h2>Proxy</h2><p class="sub">Sends the Claude API, OpenAI API and Claude Code calls through a proxy. DeepSeek runs in your browser and does not use it.</p></div><div class="g">
      <label class="tick s12"><input type="checkbox" class="sw" id="proxyOn" ${s.proxy_enabled ? 'checked' : ''}>Use a proxy for AI API calls</label>
      ${field('Proxy address', input('id="proxyUrl" autocomplete="off" placeholder="http://host:port or socks5://host:port"', s.proxy_url), 12)}
      ${field('Username', input('id="proxyUser" autocomplete="off" placeholder="Optional"', s.proxy_username), 6)}${field('Password', input('id="proxyPass" autocomplete="new-password" placeholder="Optional"', s.proxy_password, 'password'), 6)}
      <div class="s12"><button class="btn soft" id="proxyTest">Save and test connection</button></div></div></div>
    <div class="set"><div><h2>Job fetching</h2><p class="sub">How job-link-fetching/job_fetcher.py collects job links from company job sites (Greenhouse, Lever, Ashby, ...) and job boards (Remote OK, Remotive, ...). The interval applies to the running script within a minute, the rest at its next run.</p></div><div class="g">
      ${field('Fetch jobs every (minutes)', input('id="jobMinutes" min="5" max="10080"', s.job_fetch_minutes, 'number'), 6, 'At least 5 minutes')}
      ${field('Jobs kept per company', input('id="jobPerCompany" min="1" max="500"', s.job_fetch_per_company, 'number'), 6, 'The newest ones; older ones are replaced')}
      <label class="tick s12"><input type="checkbox" class="sw" id="jobProxy" ${s.job_fetch_use_proxy ? 'checked' : ''}>Use the proxy above for job sites that block this network</label></div></div>
    <div class="set"><div><h2>Hotkeys</h2><p class="sub">Work on any job page, also while typing in an application form. Click a box and press the new keys; Backspace turns one off. Saved in this browser at once.</p></div><div class="g" id="hotkeys"></div></div>
    <div class="acts"><button class="btn" id="save">Save settings</button></div></div>
    <div class="panel db"><div class="set"><div><h2>Database</h2><p class="sub">Changing this reconnects the backend. Data is not copied between databases.</p>${health.db_ok ? `<div class="ok">${icon('check')}Connected</div>` : ''}</div>
      <div class="g">${dbFields(health.db)}<div class="s12"><button class="btn soft" id="dbSave">Save and reconnect</button></div></div></div></div>`;

  let provider = s.claude_provider;
  function drawAi() {
    const [, modelKey, secretKey] = PROVIDERS[provider];
    $('#ai').innerHTML = `${field('Provider', `<select id="provider">${options(Object.entries(PROVIDERS).map(([k, v]) => [k, v[0]]), provider)}</select>`)}${field('Model', '<select id="model"></select>', provider === 'api' ? 4 : 8)}
      ${provider === 'api' ? field('Effort', `<select id="effort">${options(['low', 'medium', 'high', 'xhigh', 'max'].map((e) => [e, cap(e)]), s.claude_effort)}</select>`) : ''}
      ${secretKey ? field(provider === 'api' ? 'Anthropic API key' : 'OpenAI API key', input(`id="key" autocomplete="off" placeholder="${provider === 'api' ? 'sk-ant-...' : 'sk-...'}"`, s[secretKey], 'password'), 12) : ''}<p class="sub s12" id="modelNote"></p>`;
    const loadModels = async () => {
      const mine = provider, saved = s[modelKey];
      $('#model').innerHTML = options([[saved, saved || 'Loading models']], saved);
      $('#modelNote').textContent = 'Loading models from your account.';
      try {
        const models = await api('GET', `/api/models?provider=${mine}`);
        if (mine !== provider || !$('#model')) return;
        $('#model').innerHTML = options([...(models.some((m) => m.id === saved) ? [] : [[saved, saved ? `${saved} (not available to this key)` : 'Choose a model']]), ...models.map((m) => [m.id, m.label])], saved);
        $('#modelNote').textContent = mine === 'claude_code' ? 'Uses the Claude Code login on this computer. No API key needed.' : `${models.length} models available to this key.`;
      } catch (e) {
        if (mine !== provider || !$('#model')) return;
        $('#model').innerHTML = options([[saved, saved || 'Add a key to see models']], saved);
        $('#modelNote').textContent = e.message;
      }
    };
    $('#provider').onchange = (e) => { provider = e.target.value; drawAi(); };
    if (secretKey) $('#key').onchange = guard(async () => { Object.assign(s, await api('PUT', '/api/settings', { [secretKey]: $('#key').value.trim() })); $('#key').value = s[secretKey]; await loadModels(); });
    loadModels();
  }
  drawAi();
  hotkeySettings();
  const proxyValues = () => ({ proxy_enabled: $('#proxyOn').checked, proxy_url: $('#proxyUrl').value.trim(), proxy_username: $('#proxyUser').value.trim(), proxy_password: $('#proxyPass').value });
  const syncProxy = () => { for (const id of ['#proxyUrl', '#proxyUser', '#proxyPass']) $(id).disabled = !$('#proxyOn').checked; };
  $('#proxyOn').onchange = syncProxy;
  syncProxy();
  // The model list is fetched through the proxy, so loading it is the connection test.
  $('#proxyTest').onclick = guard(async () => {
    Object.assign(s, await api('PUT', '/api/settings', proxyValues()));
    const models = await api('GET', `/api/models?provider=${provider}`);
    toast(`${s.proxy_enabled ? 'Proxy works' : 'Proxy is off'}: ${PROVIDERS[provider][0]} answered with ${models.length} models`);
    drawAi();
  });
  $('#save').onclick = guard(async () => {
    if (provider === 'openai' && !$('#model').value) throw new Error('Choose an OpenAI model first.');
    session.apiBase = $('#apiBase').value.trim().replace(/\/+$/, '') || DEFAULT_API;
    await chrome.storage.local.set({ apiBase: session.apiBase });
    await setActiveProfile(Number($('#active').value) || null);
    Object.assign(s, await api('PUT', '/api/settings', { save_dir: $('#save_dir').value.trim(), claude_provider: provider, ...proxyValues(), deepseek_max_edits: Math.max(1, Number($('#dsEdits').value) || 6),
      job_fetch_minutes: Math.max(5, Number($('#jobMinutes').value) || 60),
      job_fetch_per_company: Math.max(1, Math.round(Number($('#jobPerCompany').value)) || 5),
      job_fetch_use_proxy: $('#jobProxy').checked,
      [PROVIDERS[provider][1]]: $('#model').value, ...(provider === 'api' ? { claude_effort: $('#effort').value } : {}) }));
    toast('Settings saved');
    drawAi();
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
