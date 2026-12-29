// Floating button, panel, and the run controller (generate, autofill, pause, stop).
(() => {
  if (window.top !== window || globalThis.__bidMain) return;
  globalThis.__bidMain = true;

  const send = (msg) => chrome.runtime.sendMessage(msg);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function api(method, path, body) {
    const r = await send({ type: 'api', method, path, body });
    if (!r || !r.ok) throw new Error((r && r.error) || 'Request failed');
    return r.data;
  }
  class Stopped extends Error {}
  class NeedsConfirm extends Error {}

  // ---- UI ---------------------------------------------------------------
  const icon = (d) => `<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const logo = (size) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect y="17" width="7" height="7" rx="2" opacity=".6"/><rect x="8.5" y="17" width="7" height="7" rx="2" opacity=".8"/><rect x="8.5" y="8.5" width="7" height="7" rx="2" opacity=".8"/><rect x="17" y="17" width="7" height="7" rx="2"/><rect x="17" y="8.5" width="7" height="7" rx="2"/><rect x="17" width="7" height="7" rx="2"/></svg>`;
  // Lucide icons (ISC)
  const I = {
    bolt: icon('<path d="M15.914 4a1.5 1.5 0 0 0-2.474-1.561l-9 9A1.5 1.5 0 0 0 5.5 14h4.002a.5.5 0 0 1 .471.666L8.086 20a1.5 1.5 0 0 0 2.475 1.56l9-9A1.5 1.5 0 0 0 18.5 10h-3.997a.5.5 0 0 1-.472-.667z"/>'),
    close: icon('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>'),
    done: icon('<path d="M20 6 9 17l-5-5"/>'),
    fail: icon('<path d="M12 5v8"/><path d="M12 19h.01"/>'),
    active: icon('<path d="M21 12a9 9 0 1 1-6.219-8.56"/>'),
    paused: icon('<path d="M9 5v14"/><path d="M15 5v14"/>'),
  };
  const host = document.createElement('div');
  host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;top:0;left:0;width:0;height:0;';
  const root = host.attachShadow({ mode: 'open' });
  // Same tokens as dashboard/theme.css; the page's own styles cannot reach in here.
  root.innerHTML = `
  <style>
    :host { --violet:#5B21E6; --violet-deep:#4313B8; --violet-press:#360E98; --violet-100:#E6DEFC; --violet-50:#F3EFFE;
      --ink:#1B1036; --ink-2:#5D5476; --ink-3:#756D8C; --canvas:#F4F3F9; --line:#E2DFEC; --field:#CBC6DA; --ghost:#EEECF5; --amber:#FFB224;
      --display:BidDisplay,system-ui,sans-serif; --body:BidBody,system-ui,sans-serif; }
    * { box-sizing:border-box; margin:0; letter-spacing:normal; }
    [hidden] { display:none !important; }
    button, input, select { font:inherit; color:inherit; }
    :focus-visible { outline:3px solid #A98BFF; outline-offset:2px; }
    .i { width:19px; height:19px; flex:none; display:block; stroke-width:2; }

    .dock { position:fixed; display:grid; background:var(--violet); box-shadow:0 10px 28px -6px #2b0e7a80; overflow:hidden; touch-action:none; }
    .dock.right { border-radius:16px 0 0 16px; } .dock.left { border-radius:0 16px 16px 0; } .dock.moving { border-radius:16px; }
    .dock button { width:54px; height:54px; border:0; padding:0; background:none; color:#fff; display:grid; place-items:center; cursor:pointer; }
    .dock button + button { border-top:1px solid #8052F2; } .dock button:hover { background:var(--violet-deep); }
    .dock button:focus-visible { outline-offset:-5px; } .dock.moving button { cursor:grabbing; }
    .dot { position:absolute; top:9px; right:9px; width:10px; height:10px; border-radius:3px; background:var(--amber); pointer-events:none; }

    .bp { position:fixed; width:352px; max-width:calc(100vw - 16px); max-height:calc(100vh - 16px); display:flex; flex-direction:column; background:#fff; color:var(--ink);
      border-radius:20px; overflow:hidden; box-shadow:0 0 0 1px #1b103614, 0 24px 60px -12px #2b0e7a59; font:500 15px/1.45 var(--body); -webkit-font-smoothing:antialiased; }
    header { flex:none; background:var(--violet); color:#fff; padding:14px 18px 18px; cursor:grab; touch-action:none; user-select:none; } header:active { cursor:grabbing; }
    .top { display:flex; align-items:center; gap:9px; font:700 16px var(--display); margin-bottom:16px; }
    .top button { background:none; border:0; color:#fff; padding:5px; border-radius:7px; cursor:pointer; } .top button:hover { background:var(--violet-deep); }
    #dash { font:600 14px var(--body); margin-left:auto; padding:5px 8px; } #close { margin-right:-5px; }
    h2 { font:700 22px/1.15 var(--display); letter-spacing:-.025em; margin-bottom:10px; text-wrap:balance; overflow-wrap:anywhere; }
    .facts { display:flex; flex-wrap:wrap; gap:4px 16px; font-size:14px; color:#F0EAFF; } .facts .flag { color:var(--amber); font-weight:600; }

    .b { padding:16px 18px 18px; display:grid; gap:12px; overflow-y:auto; } #idle { display:grid; gap:12px; }
    label { display:block; margin-bottom:6px; font-size:14px; font-weight:600; }
    select, input { width:100%; height:44px; padding:0 14px; border:1px solid var(--field); border-radius:10px; background:#fff; }
    select:hover, input:hover { border-color:#A59DBD; } select:focus, input:focus { outline:3px solid var(--violet-100); outline-offset:0; border-color:var(--violet); }
    select:disabled { background-color:var(--canvas); color:var(--ink-3); opacity:1; }
    select { appearance:none; padding-right:38px; background:#fff url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' fill='none' stroke='%235D5476' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m4 6 4 4 4-4'/%3E%3C/svg%3E") no-repeat right 13px center; }
    .btn { width:100%; height:44px; padding:0 8px; border:0; border-radius:10px; background:var(--violet); color:#fff; font-size:14.5px; font-weight:600; display:flex; align-items:center; justify-content:center; gap:9px; cursor:pointer; white-space:nowrap; }
    .btn:hover { background:var(--violet-deep); } .btn:active { background:var(--violet-press); } .btn:disabled { opacity:.45; pointer-events:none; }
    .btn.soft { background:var(--violet-50); color:var(--violet-deep); } .btn.soft:hover { background:var(--violet-100); }
    .btn.line { background:#fff; color:var(--ink); box-shadow:inset 0 0 0 1px var(--field); } .btn.line:hover { background:var(--canvas); }
    .main { height:54px; font-size:16px; justify-content:flex-start; padding:0 16px; gap:12px; } .main small { margin-left:auto; font-size:13px; font-weight:500; color:var(--violet-100); }
    .duo { display:grid; grid-template-columns:1fr 1fr; gap:10px; }

    .paste { border-top:1px solid var(--line); margin:4px -18px 0; padding:14px 18px 0; display:grid; gap:10px; }
    textarea { width:100%; padding:12px 14px; border:1px solid var(--field); border-radius:10px; background:#fff; color:inherit; font:400 13.5px/1.5 Consolas,monospace; resize:vertical; }
    .run { list-style:none; padding:4px 0 0; } .run:empty { display:none; }
    .run li { display:flex; gap:14px; position:relative; padding-bottom:18px; color:var(--ink-3); } .run li:last-child { padding-bottom:0; }
    .run li:not(:last-child)::before { content:""; position:absolute; left:13px; top:28px; bottom:0; width:2px; background:var(--line); }
    .run em { width:28px; height:28px; border-radius:8px; background:var(--ghost); flex:none; display:grid; place-items:center; } .run em .i { width:16px; height:16px; stroke-width:3; }
    .run div { min-width:0; flex:1; } .run b { display:block; font-weight:600; line-height:28px; } .run span { display:block; font-size:14px; color:var(--ink-2); overflow-wrap:anywhere; }
    .run .done, .run .active, .run .fail { color:var(--ink); }
    .run .done em { background:#0B7A53; color:#fff; } .run .done::before { background:#0B7A53 !important; }
    .run .active em { background:var(--violet); color:#fff; } .run .active .i { animation:sp 1s linear infinite; }
    .run .paused em { background:var(--amber); color:var(--ink); } .run .paused .i { animation:none; } .run .fail em { background:#B4232F; color:#fff; }
    .bar { height:8px; border-radius:3px; background:var(--ghost); overflow:hidden; } .bar div { height:100%; width:0; background:var(--violet); }
    #notes { display:grid; gap:10px; } #notes:empty { display:none; }
    .note { padding:11px 14px; border-radius:12px; font-size:14px; overflow-wrap:anywhere; } .note ul { margin-top:4px; padding-left:18px; }
    .note.warn { background:#FFF6E3; color:#7A4A00; } .note.err { background:#FDECEC; color:#B4232F; } .note.ok { background:#E2F5EC; color:#0B7A53; }
    .note.ask { background:var(--violet-50); color:var(--ink); display:grid; gap:12px; } .note.ask p { color:var(--ink-2); margin-top:-8px; }
    .note.ask > div { display:grid; gap:12px; } .note.ask label { font-weight:600; overflow-wrap:anywhere; }
    .note.ask textarea { font:400 14px/1.45 var(--body); }
    .checks { display:grid; gap:6px; } .checks label { display:flex; gap:8px; align-items:flex-start; margin:0; font-weight:500 !important; }
    .checks input { width:16px; height:16px; margin-top:3px; flex:none; }
    @keyframes sp { to { transform:rotate(1turn); } }
    @media (prefers-reduced-motion:reduce) { .run .i { animation:none !important; } }
  </style>
  <div class="dock right" id="fab">
    <button id="open" aria-label="Open Bid Assistant" title="Open Bid Assistant. Drag to move.">${logo(24)}</button>
    <button id="quick" aria-label="Auto apply" title="Auto apply">${I.bolt}</button>
    <span class="dot" id="dot" hidden></span>
  </div>
  <section class="bp" id="panel" role="dialog" aria-label="Bid Assistant" hidden>
    <header id="head"><div class="top">${logo(18)}Bid Assistant<button id="dash">Dashboard</button><button id="close" aria-label="Close" title="Close">${I.close}</button></div>
      <h2 id="jTitle"></h2><div class="facts" id="jMeta"></div></header>
    <div class="b">
      <div id="companyRow" hidden><label for="company">Company name (not found on this page)</label><input id="company"></div>
      <select id="profile" aria-label="Profile"></select>
      <div id="idle"><button class="btn main" id="auto">${I.bolt}Auto apply<small>Generate + autofill</small></button>
        <div class="duo"><button class="btn soft" id="gen">Generate resume</button><button class="btn soft" id="fill">Autofill page</button></div>
        <button class="btn line" id="shoot" title="Take a new picture of this job page and save it with this job's resume files">Capture job page</button>
        <div class="duo" id="pack" hidden><button class="btn line" id="preview">Preview resume</button><button class="btn line" id="folder">Open folder</button></div></div>
      <ol class="run" id="steps" aria-live="polite"></ol>
      <div class="bar" id="bar" hidden><div></div></div>
      <div class="duo" id="running" hidden><button class="btn soft" id="pause">Pause</button><button class="btn line" id="stop">Stop</button></div>
      <div id="notes" aria-live="polite"></div>
      <div class="paste" id="paste" hidden><button class="btn soft" id="copyPrompt">Copy the DeepSeek prompt</button>
        <textarea id="pasteText" rows="3" aria-label="DeepSeek JSON" placeholder="Paste the DeepSeek JSON here to continue manually"></textarea><button class="btn line" id="pasteGo">Continue with pasted JSON</button></div>
    </div>
  </section>`;
  document.documentElement.appendChild(host);
  // Sites that render the whole document with React (e.g. Greenhouse job boards) remove nodes they did not
  // create, so the launcher vanished there. Put it back whenever that happens.
  new MutationObserver(() => { if (!host.isConnected) document.documentElement.appendChild(host); })
    .observe(document, { childList: true, subtree: true });
  const $ = (id) => root.getElementById(id);
  const fab = $('fab'), panel = $('panel');

  // Fonts must be registered on the page itself, and as data so a site's font policy cannot block them.
  let fontsLoaded = false;
  async function loadFonts() {
    if (fontsLoaded) return;
    fontsLoaded = true;
    for (const [family, file, weight] of [['BidDisplay', 'bricolage-grotesque', '200 800'], ['BidBody', 'instrument-sans', '400 700']]) {
      try {
        const bytes = Uint8Array.from(atob(await send({ type: 'font', name: file })), (c) => c.charCodeAt(0));
        document.fonts.add(await new FontFace(family, bytes, { weight }).load());
      } catch { /* system font is used instead */ }
    }
  }

  // ---- dragging (positions are remembered across sites) --------------------
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, Math.max(lo, hi)));
  let pos = { side: 'right', fabY: 0.45, panel: null };
  function place() {
    const { clientWidth: w } = document.documentElement, h = innerHeight;
    fab.className = `dock ${pos.side}`;
    fab.style.top = clamp(pos.fabY * h, 0, h - fab.offsetHeight) + 'px';
    fab.style.left = (pos.side === 'right' ? w - fab.offsetWidth : 0) + 'px';
    if (panel.hidden) return;
    const at = pos.panel || { x: pos.side === 'right' ? w - 418 : 66, y: pos.fabY * h - 160 };
    panel.style.left = clamp(at.x, 8, w - panel.offsetWidth - 8) + 'px';
    panel.style.top = clamp(at.y, 8, h - Math.min(panel.offsetHeight, h - 16) - 8) + 'px';
  }
  function draggable(handle, target, onEnd, onClick) {
    handle.addEventListener('pointerdown', (e) => {
      if (e.button || (handle !== fab && e.target.closest('button'))) return;
      const pressed = e.target; // read now: once the event ends the browser hides shadow elements
      const box = target.getBoundingClientRect(), dx = e.clientX - box.left, dy = e.clientY - box.top;
      let moved = false;
      handle.setPointerCapture(e.pointerId);
      const move = (ev) => {
        if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 5) return;
        moved = true;
        if (target === fab) fab.className = 'dock moving';
        target.style.left = clamp(ev.clientX - dx, 0, document.documentElement.clientWidth - box.width) + 'px';
        target.style.top = clamp(ev.clientY - dy, 0, innerHeight - (target === fab ? box.height : 46)) + 'px';
      };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
        if (moved) { onEnd(target.getBoundingClientRect()); place(); chrome.storage.local.set({ panelPos: pos }); } else if (onClick) onClick(pressed);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    });
  }
  const press = (el) => (el.closest('#quick') ? quickApply() : toggle());
  draggable(fab, fab, (r) => { pos.side = r.left + r.width / 2 < innerWidth / 2 ? 'left' : 'right'; pos.fabY = r.top / innerHeight; }, press);
  draggable($('head'), panel, (r) => { pos.panel = { x: r.left, y: r.top }; });
  fab.addEventListener('click', (e) => { if (!e.detail) press(e.target); }); // keyboard only; the pointer is handled above
  addEventListener('resize', place);
  new ResizeObserver(place).observe(panel);
  chrome.storage.local.get('panelPos').then(({ panelPos }) => { if (panelPos) pos = { ...pos, ...panelPos }; place(); });

  // ---- state and rendering --------------------------------------------------
  let job = null, profiles = [], settings = {}, pending = null, runState = null; // runState: { paused, stopped, appId, steps }
  const confirmed = new Set();

  function note(kind, text, items = []) {
    const div = document.createElement('div');
    div.className = 'note ' + kind;
    div.textContent = text;
    if (items.length) {
      const ul = document.createElement('ul');
      for (const item of items) ul.appendChild(document.createElement('li')).textContent = item;
      div.appendChild(ul);
    }
    $('notes').appendChild(div);
  }
  const STEP = { save: 'Read the job', draft: 'Draft with DeepSeek', write: 'Finish with Claude', docs: 'Create Word and PDF files',
    open: 'Open the application', form: 'Read the form', fill: 'Autofill the form', check: 'Check every required field', submit: 'Submit the application' };
  const APPLY = ['open', 'form', 'fill', 'check', 'submit'];
  const PLAN = { gen: ['save', 'draft', 'write', 'docs'], fill: ['form', 'fill', 'check'], auto: ['save', 'draft', 'write', 'docs', ...APPLY],
    pasteGen: ['write', 'docs'], pasteAuto: ['write', 'docs', ...APPLY], resume: APPLY, resumeFill: ['open', 'form', 'fill', 'check'] };
  function renderSteps() {
    $('steps').textContent = '';
    for (const s of runState ? runState.steps : []) {
      const li = document.createElement('li'), mark = document.createElement('em'), text = document.createElement('div');
      const look = runState.paused && s.state === 'active' ? 'paused' : s.state;
      li.className = s.state + (look === 'paused' ? ' paused' : '');
      mark.innerHTML = I[look] || '';
      text.appendChild(document.createElement('b')).textContent = STEP[s.id];
      if (s.detail) text.appendChild(document.createElement('span')).textContent = s.detail;
      li.append(mark, text);
      $('steps').appendChild(li);
    }
  }
  // Everything before `id` is done and `id` is now running (or done too).
  function step(id, detail = '', state = 'active') {
    const at = runState ? runState.steps.findIndex((s) => s.id === id) : -1;
    if (at < 0) return;
    runState.steps.forEach((s, i) => { if (i < at) { s.state = 'done'; s.detail = ''; } else if (i > at && s.state === 'active') { s.state = ''; s.detail = ''; } });
    Object.assign(runState.steps[at], { state, detail });
    renderSteps();
  }

  // The page's own job right away, then a better copy if one is found (Greenhouse API, embedded frame).
  let jobReady = Promise.resolve(), jobSeq = 0;
  function showJob() {
    const seq = ++jobSeq;
    job = globalThis.__bidExtract.extractJob();
    const hint = job.hint || {};
    delete job.hint;
    drawJob();
    const short = job.description.length < 200;
    if (!hint.greenhouse && !hint.weak && !short) { jobReady = Promise.resolve(); return; }
    $('jMeta').appendChild(Object.assign(document.createElement('span'), { textContent: 'Looking for the full posting…', className: 'flag' }));
    jobReady = send({ type: 'job.embedded', greenhouse: hint.greenhouse, frames: hint.weak || short })
      .then((found) => {
        if (seq !== jobSeq) return;
        if (found && found.description && found.description.length >= 200 && (found.strong || short)) job = globalThis.__bidExtract.mergeJob(job, found);
      })
      .catch(() => {})
      .finally(() => { if (seq === jobSeq) drawJob(); });
  }
  function drawJob() {
    $('jTitle').textContent = job.title || 'No job title found';
    $('companyRow').hidden = !!job.company;
    $('jMeta').textContent = '';
    const fact = (text, flag) => { if (text) Object.assign($('jMeta').appendChild(document.createElement('span')), { textContent: text, className: flag ? 'flag' : '' }); };
    fact(job.company);
    fact(job.is_remote === true ? 'Remote' : job.is_remote === false ? 'Not remote' : 'Remote not confirmed', job.is_remote !== true);
    fact(job.salary);
    fact(job.description.length < 200 ? 'No description found' : `JD ${job.description.length} chars`, job.description.length < 200);
  }
  function showReadiness() {
    if (runState) return;
    $('notes').textContent = '';
    const p = profiles.find((x) => x.id === Number($('profile').value));
    const ready = p && !p.problems.length;
    $('auto').disabled = $('gen').disabled = !ready;
    $('fill').disabled = $('shoot').disabled = !p;
    if (p && !ready) note('warn', 'This profile is not ready to generate resumes:', p.problems);
    showPreview();
  }
  // The application (with a generated resume) for the job on this page and the selected profile. Several bids run
  // at once, so it is matched to this page, never just "the latest": the one this tab generated (while the page
  // agrees), the same job posting (its application form often has another link), or the same company and role.
  // No clear match: { application: null, choices: recent applications }.
  async function findApp() {
    const profileId = Number($('profile').value);
    if (!profileId || !job) return { application: null, choices: [] };
    const mine = await send({ type: 'tabApp.get' });
    return api('POST', '/api/applications/find', { profile_id: profileId, url: job.url, title: job.title,
      company: job.company || $('company').value.trim(), hint: mine && mine.profileId === profileId ? mine.id : 0 });
  }
  // Preview opens the resume generated for the job on this page (selected profile) as a PDF in a new tab.
  let pageApp = null, previewSeq = 0;
  async function showPreview() {
    const seq = ++previewSeq;
    let app = null;
    try { app = (await findApp()).application; } catch (e) { /* no backend: no preview */ }
    if (seq !== previewSeq) return; // a newer check (profile switched) won
    pageApp = app;
    $('pack').hidden = !app;
    if (app) {
      $('preview').title = `Open the resume made for this job on ${app.created_at.slice(0, 10)}: ${app.resume_name}`;
      $('folder').title = `Show the resume pack in File Explorer: ${app.output_dir}`;
    }
  }
  async function load() {
    $('notes').textContent = '';
    ['auto', 'gen', 'fill', 'shoot'].forEach((id) => { $(id).disabled = true; });
    const { token } = await chrome.storage.local.get('token');
    if (!token) return note('warn', 'Open the dashboard and log in first.');
    try {
      [profiles, settings] = await Promise.all([api('GET', '/api/profiles'), api('GET', '/api/settings')]);
      // The active profile belongs to this browser; the account-wide value only seeds it the first time.
      let { activeProfileId } = await chrome.storage.local.get('activeProfileId');
      if (activeProfileId === undefined) activeProfileId = settings.active_profile_id || null;
      // Step names follow the providers chosen in Settings.
      const NAMES = { api: 'Claude', claude_code: 'Claude Code', openai: 'OpenAI', deepseek: 'DeepSeek API' };
      STEP.draft = apiDraft() ? `Draft with ${NAMES[settings.draft_provider]}` : 'Draft with DeepSeek';
      STEP.write = `Finish with ${NAMES[settings.claude_provider] || 'Claude'}`;
      $('profile').textContent = '';
      for (const p of profiles) $('profile').add(new Option(p.name, p.id, false, p.id === activeProfileId));
      if (!profiles.length) return note('warn', 'Add a profile in the dashboard first.');
      showReadiness();
    } catch (e) { note('err', e.message); }
  }
  // Step 1 runs through an API in the backend instead of the DeepSeek tab.
  const apiDraft = () => !!settings && !!settings.draft_provider && settings.draft_provider !== 'deepseek_web';
  function toggle(open = panel.hidden) {
    panel.hidden = !open;
    place();
    if (!open) return;
    loadFonts();
    hotkeyTitles();
    if (!runState) { $('steps').textContent = ''; $('bar').hidden = true; showJob(); return load(); }
  }
  // Launcher bolt and hotkeys: open the panel, then press one of its buttons once the profile is known to be ready.
  let starting = false;
  async function quickRun(button) {
    if (starting) return;
    starting = true;
    try {
      await toggle(true);
      if (runState) return note('warn', 'Bid Assistant is already running here. Pause or stop it first.');
      if (!$(button).disabled) $(button).click();
    } finally { starting = false; }
  }
  const quickApply = () => quickRun('auto');
  const HOTKEY_ACTIONS = { open: () => toggle(), generate: () => quickRun('gen'), auto: () => quickRun('auto'), fill: () => quickRun('fill') };
  chrome.runtime.onMessage.addListener((m) => { if (m && m.type === 'panel.hotkey' && HOTKEY_ACTIONS[m.action]) HOTKEY_ACTIONS[m.action](); });
  // Button tooltips name their hotkeys.
  function hotkeyTitles() {
    const hk = globalThis.__bidHotkeys;
    if (!hk) return;
    const tip = (label, action) => label + (hk.state.keys[action] ? ` (${hk.pretty(hk.state.keys[action])})` : '');
    $('open').title = tip('Open Bid Assistant', 'open') + '. Drag to move.';
    $('quick').title = $('auto').title = tip('Auto apply', 'auto');
    $('gen').title = tip('Generate resume', 'generate');
    $('fill').title = tip('Autofill page', 'fill');
  }
  hotkeyTitles();
  chrome.storage.onChanged.addListener(({ hotkeys }) => { if (hotkeys) setTimeout(hotkeyTitles); });
  $('close').onclick = () => toggle(false);
  $('dash').onclick = () => send({ type: 'openDashboard' });
  $('profile').onchange = () => { showReadiness(); chrome.storage.local.set({ activeProfileId: Number($('profile').value) }); };

  // ---- run control ------------------------------------------------------------
  async function checkpoint() {
    while (runState.paused && !runState.stopped) await sleep(150);
    if (runState.stopped) throw new Stopped();
  }
  const backendControl = (action) => (runState.appId ? api('POST', `/api/applications/${runState.appId}/control`, { action }).catch(() => {}) : null);
  $('pause').onclick = () => {
    runState.paused = !runState.paused;
    $('pause').textContent = runState.paused ? 'Continue' : 'Pause';
    renderSteps();
    backendControl(runState.paused ? 'pause' : 'resume');
  };
  $('stop').onclick = () => { runState.stopped = true; $('stop').disabled = true; backendControl('stop'); };

  async function confirmOnce(key, message) {
    if (confirmed.has(key)) return;
    confirmed.add(key);
    throw new NeedsConfirm(message + ' Press the button again to continue.');
  }

  // ---- picture of the job posting -------------------------------------------------
  const SHOT_W = 1920, SHOT_H = 1080;
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  // The heading that holds the job title, else the page's first visible main heading.
  function titleElement() {
    const want = (job.title || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const heads = [...document.querySelectorAll('h1, h2, h3, [class*="title" i], [data-testid*="title" i]')]
      .filter((el) => !host.contains(el) && shown(el));
    if (want) {
      const hit = heads.find((el) => {
        const t = (el.innerText || '').trim().toLowerCase().replace(/\s+/g, ' ');
        return t && t.length < want.length + 80 && (t.includes(want) || want.includes(t) && t.length > 8);
      });
      if (hit) return hit;
    }
    return heads.find((el) => el.tagName === 'H1') || null;
  }
  // The element that scrolls the title: the page itself, or on some job boards an inner panel.
  function scrollerOf(el) {
    const doc = document.scrollingElement || document.documentElement;
    for (let n = el && el.parentElement; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      if (n.scrollHeight > n.clientHeight + 40 && /(auto|scroll)/.test(getComputedStyle(n).overflowY)) return n;
    }
    return doc;
  }
  // One 1920x1080 JPEG (base64) of the screen with the job title on it. When the title is off screen the page
  // is scrolled to it first. When the visible page is shorter than 1920x1080 allows, the strip below is taken
  // as a second picture and joined on (fixed bars hidden for it so they do not repeat).
  // Works with the tab behind others too (the background captures it through the debugger then).
  let capturing = false;
  async function captureJob() {
    if (capturing) throw new Error('a picture is already being taken');
    capturing = true;
    // First, so a debugging bar shown for a background tab has resized the page before it is measured.
    try { await send({ type: 'capture.begin' }); } catch (e) { capturing = false; throw e; }
    const title = titleElement();
    const el = scrollerOf(title), doc = el === (document.scrollingElement || document.documentElement);
    const box = { x: 0, y: 0, w: document.documentElement.clientWidth, h: innerHeight };
    const start = el.scrollTop, hidden = [], parts = [];
    const go = (top) => el.scrollTo({ top, behavior: 'instant' });
    host.style.visibility = 'hidden';
    try {
      if (title) {
        const r = title.getBoundingClientRect();
        // Already in the top part of the screen: take the screen as it is.
        if (r.top < 0 || r.top > innerHeight * 0.45) go(el.scrollTop + r.top - Math.min(140, innerHeight * 0.15));
      }
      const need = box.w * SHOT_H / SHOT_W; // page height that fills the picture at full width
      for (let top = el.scrollTop; parts.length < 3; top += box.h) {
        if (parts.length) go(top);
        await sleep(parts.length ? 650 : 350); // the browser allows two captures a second; images load meanwhile
        const at = Math.round(el.scrollTop);
        if (parts.length && at <= parts[parts.length - 1]) break; // the end of the page
        if (!(await send({ type: 'capture.shot' }))) throw new Error('the browser did not give a picture of this tab');
        parts.push(at);
        // Only a page that scrolls as a whole can be joined; an inner panel is fitted from one picture.
        if (!doc || at - parts[0] + box.h >= need) break;
        if (parts.length === 1) {
          for (const n of document.body.querySelectorAll('*')) {
            if (n === host || !/^(fixed|sticky)$/.test(getComputedStyle(n).position)) continue;
            hidden.push([n, n.style.visibility]);
            n.style.visibility = 'hidden';
          }
        }
      }
      return await send({ type: 'capture.stitch', parts, box, viewWidth: innerWidth, out: { w: SHOT_W, h: SHOT_H } });
    } finally {
      for (const [n, v] of hidden) n.style.visibility = v;
      go(start);
      host.style.visibility = '';
      capturing = false;
      send({ type: 'capture.end' }).catch(() => {}); // frees the tab from the debugger after a failure too
    }
  }
  const saveShot = (id, b64) => api('POST', `/api/applications/${id}/screenshot`, { b64 });
  // When the browser gives no picture of a tab behind others, take it once the user comes back to the tab.
  function captureWhenBack(id) {
    const back = async () => {
      if (document.hidden) return;
      document.removeEventListener('visibilitychange', back);
      await sleep(800); // let the page paint first
      try {
        const r = await saveShot(id, await captureJob());
        note('ok', 'Job page picture saved to ' + r.path);
      } catch (e) { note('warn', `No picture of the job page: ${e.message}. Use Capture job page to try again.`); }
    };
    document.addEventListener('visibilitychange', back);
  }
  // Capture job page: a new picture of this page for this profile's latest application to this job.
  async function captureNow() {
    const app = (await findApp()).application;
    if (!app) throw new Error('This profile has no application for this job yet. Generate a resume first: the picture is saved with its files.');
    const r = await saveShot(app.id, await captureJob());
    note('ok', 'Job page picture saved to ' + r.path);
  }

  async function generate(mode) {
    const profileId = Number($('profile').value);
    await jobReady;
    if (job.description.length < 200) throw new Error('No job description found. Select the description text on the page, then try again.');
    if (!job.company) job.company = $('company').value.trim();
    if (!job.company) throw new Error('Enter the company name above, then try again.');
    if (job.is_remote !== true) await confirmOnce('remote ' + job.url, job.is_remote === false ? 'This role does not look remote.' : 'This page does not confirm the role is remote.');
    step('save', 'Taking a picture of the job page');
    let shot = null, later = false;
    try { shot = await captureJob(); } catch (e) {
      if (document.hidden) { later = true; note('warn', 'The job page picture will be taken when you come back to this tab.'); }
      else note('warn', `No picture of the job page: ${e.message}. Use Capture job page to try again.`);
    }
    step('save');
    const started = await api('POST', '/api/applications/start', { job, profile_id: profileId, mode });
    const id = started.application.id;
    if (started.duplicate && !confirmed.has('again ' + job.url + profileId)) {
      await api('DELETE', `/api/applications/${id}`);
      await confirmOnce('again ' + job.url + profileId, `This profile already has an application for this job (${started.duplicate.created_at.slice(0, 10)}).`);
    }
    // Saved in the folder the resume files go to.
    if (shot) await saveShot(id, shot).catch((e) => note('warn', `The job page picture was not saved: ${e.message}`));
    else if (later) captureWhenBack(id);
    if (apiDraft()) {
      // One backend run: first draft, final resume, files. A failed draft can still be pasted by hand.
      try { return await finish(id, profileId, true); } catch (e) { // finish gives the application id
        if (e instanceof Stopped) throw e;
        const a = await api('GET', `/api/applications/${id}`).catch(() => null);
        if (a && a.stage === 'drafting') { pending = { id, profileId, auto: mode === 'auto' }; e.message += ' You can run step 1 by hand and paste the JSON below.'; }
        throw e;
      }
    }
    try { await draft(id, profileId); } catch (e) {
      if (e instanceof Stopped) await api('PUT', `/api/applications/${id}`, { status: 'stopped' }).catch(() => {});
      else pending = { id, profileId, auto: mode === 'auto' };
      throw e;
    }
    return finish(id, profileId);
  }

  // First draft in the DeepSeek web chat: edit the same message for each job, new chat after the edit limit.
  // An edit that does not give a usable draft costs that chat: it is deleted and a new chat is started.
  async function draft(id, profileId) {
    const req = await api('GET', `/api/applications/${id}/draft-request`);
    let error = '', editFailed = false;
    for (let attempt = 1; attempt <= 3; attempt++) {
      await checkpoint();
      const { dsThreads = {} } = await chrome.storage.local.get('dsThreads');
      const chat = dsThreads[profileId], full = chat && chat.edits >= req.max_edits;
      const edit = !!chat && !full && !editFailed && chat.version === req.version;
      const deleteUrl = chat && (full || editFailed) ? chat.url : '';
      if (deleteUrl) { delete dsThreads[profileId]; await chrome.storage.local.set({ dsThreads }); }
      const what = edit ? `Editing the chat (${chat.edits + 1} of ${req.max_edits})`
        : editFailed && deleteUrl ? 'The edit failed: deleting that chat and starting a new one' : 'Starting a new chat';
      editFailed = false;
      step('draft', what + (attempt > 1 ? `, try ${attempt} of 3` : ''));
      const runId = `${id}-${attempt}-${Date.now()}`;
      const task = { runId, edit, message: req.message, files: req.files, url: edit ? chat.url : 'https://chat.deepseek.com/', deleteUrl };
      const front = attempt > 1; // some page updates only happen in a visible tab, so retries bring it forward
      await send({ type: 'ds.start', task, front });
      const res = await deepseekResult(runId, front);
      if (res.sent) {
        dsThreads[profileId] = { url: res.chatUrl, version: req.version, edits: Math.max(res.edits || 0, edit ? chat.edits + 1 : 0) };
        await chrome.storage.local.set({ dsThreads });
      }
      error = res.error;
      if (res.ok) { try { return await api('POST', `/api/applications/${id}/draft`, { json: res.json }); } catch (e) { error = e.message; } }
      editFailed = edit;
    }
    throw new Error(`DeepSeek: ${error} You can run it by hand and paste the JSON below.`);
  }
  async function deepseekResult(runId, front) {
    let away = front;
    const back = async () => { if (away) { away = false; await send({ type: 'ds.back' }); } };
    try {
      for (const end = Date.now() + 8 * 60000; Date.now() < end; await sleep(400)) {
        await checkpoint();
        const { ds_result: r, ds_sent } = await chrome.storage.local.get(['ds_result', 'ds_sent']);
        if (ds_sent === runId) await back();
        if (r && r.runId === runId) return r;
      }
      return { ok: false, error: 'No reply in time.' };
    } catch (e) { await chrome.storage.local.set({ ds_task: null }); throw e; } finally { await back(); }
  }

  // Final resume and cover letter, then the Word and PDF files.
  // With `drafting`, the backend writes the first draft through the API first.
  async function finish(id, profileId, drafting = false) {
    await checkpoint();
    if (drafting) step('draft', 'Your initial resume is matched to this job.');
    else step('write', 'The cover letter comes with it.');
    await api('POST', `/api/applications/${id}/generate`);
    runState.appId = id;
    if (runState.stopped) backendControl('stop'); else if (runState.paused) backendControl('pause');
    for (;;) {
      await sleep(1500);
      const a = await api('GET', `/api/applications/${id}`);
      if (a.status === 'generating') {
        if (drafting && a.stage === 'writing' && !runState.writing) { runState.writing = true; step('write', 'The cover letter comes with it.'); }
        if (a.stage === 'documents' && !runState.docs) { runState.docs = true; step('docs'); }
        continue;
      }
      runState.appId = null;
      if (a.status === 'stopped') throw new Stopped();
      if (a.status === 'error') throw new Error(a.error || 'Generation failed.');
      step('docs', '', 'done');
      await send({ type: 'tabApp.set', id, profileId }); // this tab's job: its form may be on another page
      note('ok', 'Resume pack saved to ' + a.output_dir);
      if (a.error) note('warn', a.error);
      if (a.review_notes.length) note('warn', 'Check before sending:', a.review_notes.slice(0, 8));
      await showPreview();
      return id;
    }
  }

  // ---- filling and submitting the application -------------------------------------------
  // Stops the run and asks the person to finish by hand (shown in the panel and as a notification).
  class NeedsYou extends Error { constructor(message, items = []) { super(message); this.items = items; } }
  const call = async (fn, args = [], frameId) => (await send({ type: 'frames.call', fn, args, frameId })) || [];
  // The page as a whole, over all its frames (a form may sit in an embedded frame).
  async function pageStatus() {
    const all = (await call('status')).filter((r) => r && r.result).map((r) => ({ frameId: r.frameId, ...r.result }));
    const first = (k) => (all.find((x) => x[k]) || {})[k] || '';
    return { form: all.some((x) => (x.fields >= 3 && x.submit) || x.application), human: all.some((x) => x.human), success: first('success'), check: first('check'),
      errors: all.flatMap((x) => x.errors), invalid: all.reduce((n, x) => n + x.invalid, 0), busy: all.some((x) => x.busy),
      submitFrame: all.some((x) => x.submit) ? all.find((x) => x.submit).frameId : null,
      checkFrame: all.some((x) => x.check) ? all.find((x) => x.check).frameId : null };
  }
  async function scanAll() {
    const frames = (await send({ type: 'frames.scan' })).filter((f) => Array.isArray(f.result));
    return frames.flatMap((f) => f.result.map((x) => ({ ...x, key: `${f.frameId}:${x.idx}` })));
  }
  // Ashby's "Autofill from resume" box: the site reads the resume and fills fields itself.
  const readerBox = (f) => f.type === 'file' && /autofill|auto-fill|parse/i.test(f.label || '');
  // A place search box (Greenhouse "Location (City)") lists places from an outside service that is sometimes down:
  // it is tried once with the rest, and an empty one does not hold up the check or Submit.
  // If the form still insists on it after Submit, it is marked as wrong and handed to you.
  const placeBox = (f) => f.type === 'combobox' && /\blocation\b|\bcity\b/i.test(f.label || '');
  const needsWork = (f) => !readerBox(f) && !(placeBox(f) && !f.filled && !f.invalid) && ((f.required && !f.filled) || f.invalid);
  const saveRun = (value) => send({ type: 'run.set', value: { ...value, at: Date.now() } });

  // The resume first, into the box that reads it, then wait until the site has filled what it took from it.
  async function readResumeFirst(app) {
    const box = (await scanAll()).find((f) => readerBox(f) && !f.filled);
    if (!box) return;
    step('form', 'Uploading the resume first: the form fills in what it can read from it');
    let file;
    try { file = await api('GET', `/api/applications/${app.id}/files/resume_pdf`); } catch (e) { return note('warn', `The resume could not be read first: ${e.message}`); }
    const [frameId, idx] = box.key.split(':').map(Number);
    if (!(await send({ type: 'frames.fill', frameId, idx, value: { file } }))) return;
    let last = -1, same = 0;
    for (const end = Date.now() + 25000; Date.now() < end && same < 3;) {
      await sleep(1000);
      await checkpoint();
      const [st, fields] = await Promise.all([pageStatus(), scanAll()]);
      const count = fields.filter((f) => f.filled).length;
      same = count === last && !st.busy ? same + 1 : 0;
      last = count;
    }
  }

  // One round: scan, read dropdown choices, match (saved answers, then AI), fill. `fix`: only the required empty
  // fields and those the form marks as wrong; otherwise every empty field.
  async function fillPass(app, fix) {
    await call('openUploads'); // "Attach resume" links that hide the file box
    const fields = await scanAll();
    if (!fields.length) throw new Error('No form fields found on this page.');
    const todo = fields.filter((f) => (fix ? needsWork(f) : !f.filled && !readerBox(f)));
    const at = fix ? 'check' : 'form';
    const closed = todo.filter((f) => f.type === 'combobox' && !(f.options || []).length).slice(0, 60);
    for (const [i, f] of closed.entries()) {
      await checkpoint();
      step(at, `Reading dropdown ${i + 1} of ${closed.length}: ${(f.label || '').slice(0, 50)}`);
      const [frameId, idx] = f.key.split(':').map(Number);
      const r = await send({ type: 'frames.options', frameId, idx }) || {};
      f.options = r.options || [];
      if (r.search) f.search = true;
    }
    const empty = { values: {}, ai: [], unanswered: [], ai_error: '' };
    if (!todo.length) return { fields, match: empty };
    step(at, fix ? `Answering ${todo.length} field${todo.length === 1 ? '' : 's'} again` : `Matching ${todo.length} fields to your saved answers. The rest are answered by AI from your answers, the resume and this job.`);
    const match = await api('POST', `/api/applications/${app.id}/autofill-match`, { fields: todo });
    const entries = Object.entries(match.values), files = {};
    let n = 0;
    if (!fix) { $('bar').hidden = false; step('fill'); }
    for (const [key, v] of entries) {
      await checkpoint();
      step(fix ? 'check' : 'fill', `${++n} of ${entries.length}: ${(v.label || 'field').slice(0, 60)}`);
      if (v.file && !files[v.file]) files[v.file] = await api('GET', `/api/applications/${app.id}/files/${v.file}`);
      const [frameId, idx] = key.split(':').map(Number);
      await send({ type: 'frames.fill', frameId, idx, value: v.file ? { file: files[v.file] } : { value: v.value, ...(v.search ? { search: v.search } : {}) } });
      if (!fix) $('bar').firstElementChild.style.width = (n / entries.length) * 100 + '%';
      await sleep(120);
    }
    return { fields, match };
  }

  // Up to 3 more rounds until every required field has an answer. Returns the fields still left.
  async function completeFields(app) {
    for (let round = 1; round <= 3; round++) {
      await checkpoint();
      const left = (await scanAll()).filter(needsWork);
      if (!left.length) return [];
      step('check', `Try ${round} of 3: ${left.length} field${left.length === 1 ? '' : 's'} still need${left.length === 1 ? 's' : ''} an answer`);
      await fillPass(app, true);
      await sleep(600);
    }
    return (await scanAll()).filter(needsWork);
  }

  // An application form already on this page, next to or under the job description (Greenhouse, JazzHR, Lever and
  // others), whether or not the page also has an Apply button: name, email and phone or a resume upload among the
  // fields. Read from the fields themselves, so a Submit this script does not recognize does not matter.
  const APPLY_FIELDS = [/e-?mail/i, /\bname\b|first.?name|last.?name|full.?name/i, /phone|mobile|resume|\bcv\b/i];
  async function formOnPage() {
    const st = await pageStatus();
    if (st.form) return true;
    const fields = await scanAll();
    const text = (f) => `${f.label || ''} ${f.name || ''} ${f.autocomplete || ''} ${f.inputType || ''} ${f.type === 'file' ? 'resume' : ''}`;
    return fields.length >= 3 && APPLY_FIELDS.every((re) => fields.some((f) => re.test(text(f))));
  }

  // Shows the application form. Most pages have it on the job page itself, so the page is read first; only when
  // there is no form is Apply (or Ashby's Application tab) pressed. Ashby's Apply opens a new page: this script ends
  // there and the new page goes on (resumeRun), so the run's place is saved before the click.
  async function openApplication(app, submit, tries = 0) {
    step('open', 'Looking for the application form on this page');
    for (let attempt = tries + 1; attempt <= 3; attempt++) {
      await checkpoint();
      if (await formOnPage()) return step('open', 'The form is on this page', 'done');
      step('open', attempt > 1 ? `Try ${attempt} of 3` : 'No form on this page: pressing Apply');
      await saveRun({ appId: app.id, profileId: app.profile_id, phase: 'open', tries: attempt, submit });
      const r = (await call('openForm', [], 0))[0];
      if (r && r.result === 'here') return step('open', 'The form is on this page', 'done');
      if (!r || r.result === 'none') break;
      for (const end = Date.now() + 10000; Date.now() < end; await sleep(700)) if (await formOnPage()) return step('open', '', 'done');
    }
    throw new NeedsYou('The application form did not open. Open it, then press Autofill page (or fill it in yourself).');
  }

  // The resume and cover letter made for this job, every field, a check that nothing required is empty, then
  // Submit when `submit` is on.
  async function completeApplication(appId, submit) {
    const app = await api('GET', `/api/applications/${appId}`);
    step('form', `Using the resume and cover letter for ${app.job.title} at ${app.job.company}`);
    try {
      await saveRun({ appId, profileId: app.profile_id, phase: 'fill', submit });
      await readResumeFirst(app);
      const { match } = await fillPass(app, false);
      step('fill', '', 'done');
      const left = await completeFields(app);
      const fields = await scanAll();
      const filled = fields.filter((f) => f.filled).length;
      await api('POST', `/api/applications/${app.id}/autofill-result`, { total: fields.length, filled });
      if (match.ai.length) note('ok', 'Answered by AI from your saved answers, this job and your resume:', match.ai.map((k) => `${match.values[k].label.slice(0, 70)}: ${String(match.values[k].value).slice(0, 60)}`));
      if (match.ai_error) note('warn', `AI answers were skipped: ${match.ai_error}`);
      if (match.unanswered.length) askForm(match.unanswered);
      if (left.length) throw new NeedsYou(`${left.length} required field${left.length === 1 ? '' : 's'} could not be filled after 3 tries. Fill ${left.length === 1 ? 'it' : 'them'} in and submit yourself:`, left.map((f) => (f.label || f.type).slice(0, 80)));
      step('check', '', 'done');
      if (!submit) {
        note('ok', `Autofill completed ${filled}/${fields.length}. Review the form, then submit it yourself.`);
        return `Autofill completed ${filled}/${fields.length}.`;
      }
      return await submitApplication(app);
    } finally {
      send({ type: 'real.detach' }).catch(() => {}); // removes Chrome's "debugging" bar
    }
  }

  async function submitted(app, text) {
    await send({ type: 'run.clear' });
    await api('PUT', `/api/applications/${app.id}`, { status: 'applied' }).catch(() => {});
    if (runState) step('submit', text, 'done');
    note('ok', `Application submitted. ${text}`);
    return `Application submitted: ${app.job.title} at ${app.job.company}.`;
  }
  // An emailed code (Greenhouse's security code): read from the profile's mailboxes (Profiles > Mailboxes), typed in
  // and sent. Up to 3 codes; returns the result, or null when it has to be left to the person.
  let submitAt = 0;
  async function emailCode(app) {
    const tried = new Set();
    for (let attempt = 1; attempt <= 3; attempt++) {
      step('submit', `Waiting for the code email in ${attempt > 1 ? 'the mailbox again' : "the profile's mailbox"}`);
      let found = null;
      for (const end = Date.now() + 3 * 60000; Date.now() < end && !found; ) {
        await checkpoint();
        const r = await api('POST', '/api/mailboxes/code', { profile_id: app.profile_id, since: (submitAt || Date.now() - 10 * 60000) - 60000 });
        if (!r.mailboxes && !r.code) { note('warn', r.errors[0] || 'This profile has no mailbox.'); return null; }
        if (r.code && !tried.has(r.code)) found = r;
        else if (r.errors.length >= r.mailboxes) { note('warn', `The mailbox could not be read: ${r.errors[0]}`); return null; }
        else await sleep(5000);
        const st = await pageStatus();
        if (st.success) return submitted(app, st.success);
        if (st.check !== 'code') return null; // the page moved on
      }
      if (!found) { note('warn', 'No code email came within 3 minutes.'); return null; }
      tried.add(found.code);
      step('submit', `Entering the code from ${found.mailbox}`);
      let st = await pageStatus();
      const r = ((await call('enterCode', [found.code], st.checkFrame ?? undefined)).find((x) => x && x.result === 'entered') || {}).result;
      if (r !== 'entered') { note('warn', `The code ${found.code} came by email but no box for it was found. Enter it yourself.`); return null; }
      await sleep(500);
      st = await pageStatus();
      if (st.success) return submitted(app, st.success);
      if (st.submitFrame !== null) {
        submitAt = Date.now();
        await call('submitForm', [], st.submitFrame);
      }
      for (const end = Date.now() + 30000; Date.now() < end;) {
        await sleep(1000);
        st = await pageStatus();
        if (st.success) return submitted(app, st.success);
        if (st.check !== 'code' && !st.busy) break;
      }
      if (st.check !== 'code') return null; // something else now: the caller reads the page again
      step('submit', 'The code was not taken');
    }
    return null;
  }

  // Solves a reCAPTCHA v2 image challenge with GPT-4o vision: screenshot the page, send to the backend for analysis,
  // click the matching tiles, and press Verify. Used when the audio challenge is blocked or fails.
  async function solveCaptchaImage(app, anchor, bf) {
    const switched = ((await call('captchaSwitchToImage', [], bf.frameId))[0] || {}).result;
    if (!switched) return false;
    const anchorChecked = async () => ((await call('captchaChecked', [], anchor.frameId))[0] || {}).result === true;
    for (let attempt = 1; attempt <= 5; attempt++) {
      await checkpoint();
      step('submit', attempt === 1 ? 'Analyzing the image challenge with AI' : `Image challenge attempt ${attempt} of 5`);
      const info = ((await call('captchaImageInfo', [], bf.frameId))[0] || {}).result;
      if (!info || !info.prompt || !info.rows) return false;
      await sleep(400);
      const screenshot = await send({ type: 'captcha.screenshot' });
      if (!screenshot) { note('warn', 'Could not capture the screen for the image challenge.'); return false; }
      let tiles;
      try {
        tiles = (await api('POST', '/api/captcha/solve-image', { screenshot, prompt: info.prompt, rows: info.rows, cols: info.cols })).tiles;
      } catch (e) { note('warn', `Image analysis failed: ${e.message}`); return false; }
      if (tiles && tiles.length) {
        step('submit', `Clicking ${tiles.length} tile${tiles.length === 1 ? '' : 's'}`);
        await call('captchaClickTiles', [tiles], bf.frameId);
        await sleep(1000);
      }
      step('submit', 'Verifying');
      const result = ((await call('captchaVerifyImage', [], bf.frameId))[0] || {}).result;
      await sleep(2000);
      if (await anchorChecked()) return true;
      if (result === 'blocked') { note('warn', 'Google refused the CAPTCHA for this network.'); return false; }
      if (result === 'empty') return await anchorChecked();
    }
    return await anchorChecked();
  }

  // Solves a reCAPTCHA v2: click the checkbox, try the audio challenge first (Whisper), fall back to image
  // challenge (GPT-4o vision). Returns true when the box ends up checked.
  async function solveCaptcha(app) {
    const roles = (await call('captchaRole')).map((r) => ({ frameId: r.frameId, role: r.result })).filter((r) => r.role);
    const anchor = roles.find((r) => r.role === 'anchor');
    if (!anchor) return false;
    const bframe = () => roles.find((r) => r.role === 'bframe');
    const anchorChecked = async () => ((await call('captchaChecked', [], anchor.frameId))[0] || {}).result === true;
    step('submit', 'Trying the reCAPTCHA checkbox');
    const start = ((await call('captchaClickCheckbox', [], anchor.frameId))[0] || {}).result;
    await sleep(1500);
    if (await anchorChecked()) return true;
    if (start === 'none') return false;
    // The challenge iframe (bframe) comes in a moment later.
    for (let i = 0; i < 20 && !bframe(); i++) {
      await sleep(250);
      for (const r of (await call('captchaRole')).map((x) => ({ frameId: x.frameId, role: x.result })).filter((x) => x.role)) {
        if (!roles.find((o) => o.frameId === r.frameId)) roles.push(r);
      }
    }
    const bf = bframe();
    if (!bf) return await anchorChecked();
    // Try audio first; fall back to image (GPT-4o vision) on failure.
    let useImage = false;
    for (let attempt = 1; attempt <= 3; attempt++) {
      await checkpoint();
      step('submit', attempt === 1 ? 'Opening the audio challenge' : `Trying the audio challenge again (${attempt} of 3)`);
      const opened = ((await call('captchaOpenAudio', [], bf.frameId))[0] || {}).result;
      if (opened === 'blocked') { useImage = true; break; }
      if (opened !== 'audio') { useImage = true; break; }
      const url = ((await call('captchaAudioUrl', [], bf.frameId))[0] || {}).result;
      if (!url) { useImage = true; break; }
      step('submit', 'Transcribing the audio with OpenAI Whisper');
      let text;
      try { text = (await api('POST', '/api/captcha/transcribe', { audio_url: url })).text; }
      catch (e) { note('warn', `Audio transcription failed: ${e.message}`); useImage = true; break; }
      if (!text) { useImage = true; break; }
      step('submit', `Entering "${text.slice(0, 60)}"`);
      const result = ((await call('captchaEnterAnswer', [text], bf.frameId))[0] || {}).result;
      await sleep(1500);
      if (await anchorChecked()) return true;
      if (result === 'blocked') { useImage = true; break; }
      if (result !== 'wrong' && result !== 'audio') { useImage = true; break; }
    }
    if (await anchorChecked()) return true;
    if (useImage) {
      step('submit', 'Audio challenge unavailable, switching to image');
      return await solveCaptchaImage(app, anchor, bf);
    }
    return await anchorChecked();
  }

  // A CAPTCHA window or an emailed code: the person does it; the run waits up to 10 minutes for the success message.
  async function waitForYou(app, check) {
    if (check === 'code' && !app.mailTried) {
      app.mailTried = true; // once per run: after that the person enters the code
      const done = await emailCode(app).catch((e) => { if (e instanceof NeedsYou || e instanceof Stopped) throw e; note('warn', e.message); return null; });
      if (done) return done;
      const st = await pageStatus();
      if (st.success) return submitted(app, st.success);
      if (!st.check) return submitApplication(app, 2);
      check = st.check;
    }
    if (check === 'captcha' && !app.captchaTried) {
      app.captchaTried = true; // once per run: after a failure, the person finishes it
      try {
        const solved = await solveCaptcha(app);
        if (solved) {
          step('submit', 'reCAPTCHA passed');
          await sleep(1000);
          const st = await pageStatus();
          if (st.success) return submitted(app, st.success);
          if (!st.check) return submitApplication(app, 2); // submit again with the token
        }
      } catch (e) {
        if (e instanceof Stopped || e instanceof NeedsYou) throw e;
        note('warn', `The CAPTCHA solver failed: ${e.message}`);
      }
    }
    const what = check === 'captcha' ? 'Complete the security check on the page' : 'Enter the code the site sent to your email';
    step('submit', `${what}, then press Submit if it is still there. Waiting for you.`);
    note('warn', `${what}. Bid Assistant waits and notes the application once it goes through.`);
    send({ type: 'notify', title: 'Bid Assistant needs you', message: `${what}: ${app.job.title} at ${app.job.company}`, focus: true });
    for (const end = Date.now() + 10 * 60000; Date.now() < end; await sleep(1500)) {
      await checkpoint();
      const st = await pageStatus();
      if (st.success) return submitted(app, st.success);
    }
    throw new NeedsYou('No confirmation within 10 minutes. Check the page and submit it yourself.');
  }
  // An "I'm not a robot" box on the form: everything else is filled, the person ticks it, then the run goes on to
  // Submit by itself.
  async function waitForTick(app) {
    step('submit', 'Tick "I\'m not a robot" on the page. Submit follows by itself.');
    note('warn', 'Everything else is filled in. Tick "I\'m not a robot" and Bid Assistant submits the application.');
    await call('showHuman');
    send({ type: 'notify', title: 'Bid Assistant needs you', message: `Tick "I'm not a robot": ${app.job.title} at ${app.job.company}`, focus: true });
    for (const end = Date.now() + 10 * 60000; Date.now() < end; await sleep(1000)) {
      await checkpoint();
      const st = await pageStatus();
      if (st.success || !st.human) return st;
    }
    throw new NeedsYou('"I\'m not a robot" was not ticked within 10 minutes. Tick it and submit the application yourself.');
  }
  // Submit, then read what the page says: success, a check for a person, or fields to fix (fixed and sent again,
  // 3 tries). With no clear answer it does not press Submit again: a second press could send the application twice.
  async function submitApplication(app, tries = 0) {
    for (let attempt = tries + 1; attempt <= 3; attempt++) {
      await checkpoint();
      let st = await pageStatus();
      if (st.human) {
        if (!app.captchaTried) {
          app.captchaTried = true;
          try {
            if (await solveCaptcha(app)) {
              step('submit', 'reCAPTCHA passed');
              await sleep(1000);
              st = await pageStatus();
            } else { st = await waitForTick(app); }
          } catch (e) {
            if (e instanceof Stopped || e instanceof NeedsYou) throw e;
            note('warn', `The CAPTCHA solver failed: ${e.message}`);
            st = await waitForTick(app);
          }
        } else { st = await waitForTick(app); }
      }
      if (st.success) return submitted(app, st.success);
      if (st.check) return waitForYou(app, st.check);
      if (st.submitFrame === null) throw new NeedsYou('No Submit button was found on this page. Check the form and submit it yourself.');
      step('submit', attempt > 1 ? `Try ${attempt} of 3` : 'Pressing Submit');
      await saveRun({ appId: app.id, profileId: app.profile_id, phase: 'submit', tries: attempt, submit: true });
      submitAt = Date.now();
      const r = ((await call('submitForm', [], st.submitFrame))[0] || {}).result;
      if (r !== 'clicked') {
        step('check', 'The Submit button is not ready yet');
        await completeFields(app);
        continue;
      }
      let fix = false;
      for (const end = Date.now() + 30000; Date.now() < end;) {
        await sleep(1000);
        st = await pageStatus();
        if (st.success) return submitted(app, st.success);
        if (st.check) return waitForYou(app, st.check);
        if ((st.errors.length || st.invalid) && !st.busy) { fix = true; break; }
        if (st.submitFrame === null && !st.form && !st.busy) break; // the form went away without a message
      }
      if (!fix) {
        throw new NeedsYou(st.form ? 'Submit was pressed but the page shows no confirmation and no errors. Check the page: it may need you.'
          : 'The form closed after Submit but no confirmation was found. Check the page to see whether it went through.');
      }
      step('check', `The form asked for changes: ${st.errors.slice(0, 2).join('; ') || 'some fields are marked'}`);
      await completeFields(app);
    }
    const st = await pageStatus();
    throw new NeedsYou('The application did not go through after 3 tries. Fix these on the form and submit it yourself:', st.errors.slice(0, 8));
  }

  // ---- Workday (*.myworkdayjobs.com) ------------------------------------------------------
  // Apply -> "Autofill with Resume" -> create the account (profile email, password from Settings) or sign in, with
  // the account verified from the link Workday emails -> upload the resume -> each step filled, then Save and
  // Continue -> Review -> Submit. content/workday.js reads and presses the page; the run's place is saved at every
  // stage so a full page load carries on (resumeRun).
  const isWorkday = () => /(^|\.)(myworkdayjobs|myworkday|myworkdaysite)\.com$/i.test(location.hostname);
  const wd = async (fn, args = []) => ((await call(fn, args, 0))[0] || {}).result;
  const wdState = async () => (await wd('wdState')) || { stage: 'loading', errors: [] };
  async function wdWait(test, ms = 20000) {
    let st = await wdState();
    for (const end = Date.now() + ms; Date.now() < end && !test(st);) {
      await sleep(800);
      await checkpoint();
      st = await wdState();
    }
    return st;
  }
  // Waits up to 30 minutes for the person to get the page past `what`.
  async function wdWaitForYou(app, what, past) {
    step('open', `${what} Waiting for you.`);
    note('warn', what);
    send({ type: 'notify', title: 'Bid Assistant needs you', message: `${what} ${app.job.title} at ${app.job.company}`, focus: true });
    const st = await wdWait(past, 30 * 60000);
    if (!past(st)) throw new NeedsYou(`${what} Nothing changed within 30 minutes.`);
    return st;
  }
  // The newest verification link emailed to the profile's mailboxes since the account was made, opened in a
  // background tab. Up to 3 minutes.
  async function wdVerify(app, acct) {
    step('open', "Waiting for Workday's verification email in the profile's mailbox");
    const since = (acct.createdAt || Date.now() - 15 * 60000) - 2 * 60000;
    for (const end = Date.now() + 3 * 60000; Date.now() < end; await sleep(5000)) {
      await checkpoint();
      const r = await api('POST', '/api/mailboxes/link', { profile_id: app.profile_id, since, hosts: [location.hostname] });
      if (r.link) {
        step('open', `Opening the verification link from "${(r.subject || 'the email').slice(0, 60)}"`);
        const v = await send({ type: 'tab.visit', url: r.link });
        if (v && v.ok) { note('ok', 'Workday account verified from the email.'); return true; }
        note('warn', `The verification link did not open: ${(v && v.error) || 'the page did not load'}`);
        return false;
      }
      if (!r.mailboxes) { note('warn', r.errors[0] || 'This profile has no mailbox.'); return 'no-mailbox'; }
      if (r.errors.length >= r.mailboxes) { note('warn', `The mailbox could not be read: ${r.errors[0]}`); return false; }
    }
    note('warn', 'No verification email from Workday within 3 minutes.');
    return false;
  }
  // The resume made for this job into Workday's "Autofill with Resume" step, then a wait for "Successfully
  // Uploaded". Only errors that appear after the upload count: the step's own instructions are on the page from
  // the start. 3 tries; then the run goes on without it (the step is optional) and says so.
  async function wdUploadResume(app, st) {
    let file;
    try { file = await api('GET', `/api/applications/${app.id}/files/resume_pdf`); } catch { file = await api('GET', `/api/applications/${app.id}/files/resume_docx`); }
    let problem = '';
    for (let attempt = 1; attempt <= 3; attempt++) {
      await checkpoint();
      step('form', `Uploading the resume${attempt > 1 ? ` (try ${attempt} of 3)` : ''}: Workday fills in what it reads from it`);
      const now = await wdState();
      if (now.uploaded) return true;
      const before = new Set(now.errors || st.errors || []);
      if (!(await wd('wdUpload', [file])) && !(await wdState()).uploaded) { problem = 'the file box did not take the file'; await sleep(2000); continue; }
      const up = await wdWait((s) => !!s.uploaded || s.errors.some((e) => !before.has(e)), 40000);
      if (up.uploaded) {
        step('form', `Uploaded ${file.filename}. Workday is reading it.`);
        await sleep(3000);
        return true;
      }
      const fresh = up.errors.filter((e) => !before.has(e));
      problem = fresh.length ? fresh.join('; ') : 'no "Successfully Uploaded" within 40 seconds';
      if (!fresh.length) break; // attached but not confirmed: a second copy would only be a duplicate
      note('warn', `Resume upload, try ${attempt} of 3: ${problem}`);
    }
    note('warn', `The resume upload did not go through (${problem}). Going on without it: Workday's steps are filled from your answers instead.`);
    return false;
  }
  // One Workday step: its own fixes ("How did you hear about us?", phone digits), every field, the required ones
  // again, the fixes once more. Returns the required fields still empty.
  async function wdFillStep(app, again) {
    await wd('wdPrep');
    try {
      const { match } = await fillPass(app, again);
      if (match.ai.length) note('ok', 'Answered by AI:', match.ai.map((k) => `${match.values[k].label.slice(0, 70)}: ${String(match.values[k].value).slice(0, 60)}`));
      if (match.ai_error) note('warn', `AI answers were skipped: ${match.ai_error}`);
    } catch (e) {
      if (!/No form fields/.test(e.message)) throw e;
    }
    const left = await completeFields(app);
    await wd('wdPrep');
    return left;
  }
  const ACCOUNT_EXISTS = /already (exists|in use|registered|been used)|account (with this email )?(already )?exists|email address is (already )?(in use|taken)/i;
  const NOT_VERIFIED = /not (been )?verified|verify your (account|email)|activate your account|account (is )?not (yet )?active/i;
  const NO_ACCOUNT = /no account|account (does not|doesn't) exist|not (been )?registered|could not find an account/i;
  const BAD_LOGIN = /wrong|incorrect|invalid|does not match|locked/i;

  // The requirements a Workday site lists under "Password Requirements" that `pw` does not meet.
  function passwordMisses(pw, rules) {
    const tests = [[/numeric|number|digit/i, /\d/], [/upper ?case|capital/i, /[A-Z]/], [/lower ?case/i, /[a-z]/], [/alphabetic|letter/i, /[a-z]/i], [/special|symbol/i, /[^A-Za-z0-9]/]];
    return rules.filter((rule) => {
      const min = rule.match(/(?:minimum|at least|min\.?)\D{0,12}(\d+)/i);
      if (min) return pw.length < Number(min[1]);
      const t = tests.find(([re]) => re.test(rule));
      return t ? !t[1].test(pw) : false;
    });
  }
  // Asks in the panel for the job-site account password (saved to Settings > Auto apply, used for every new
  // Workday account) and waits until it is saved. `why`: shown when the saved one does not fit this site.
  async function askSitePassword(app, why = '') {
    const box = document.createElement('div');
    box.className = 'note ask';
    box.appendChild(document.createElement('b')).textContent = why ? 'This site does not accept the saved password' : 'Workday needs an account password';
    box.appendChild(document.createElement('p')).textContent = why
      || 'Workday makes you create an account on each company site. This password is saved in Settings > Auto apply and used with the profile\'s email for every new account.';
    const row = box.appendChild(document.createElement('div')), lab = row.appendChild(document.createElement('label')), pw = row.appendChild(document.createElement('input'));
    lab.textContent = 'Job-site account password';
    pw.type = 'password'; pw.id = 'sitePw'; pw.autocomplete = 'new-password'; lab.htmlFor = pw.id;
    const go = box.appendChild(document.createElement('button'));
    go.className = 'btn';
    go.textContent = 'Save and continue';
    $('notes').appendChild(box);
    step('open', 'Waiting for the job-site account password in the panel');
    send({ type: 'notify', title: 'Bid Assistant needs you', message: `Enter the job-site account password in the panel: ${app.job.title} at ${app.job.company}`, focus: true });
    let saved = false;
    go.onclick = async () => {
      const value = pw.value;
      if (!value) return pw.focus();
      go.disabled = true;
      try { await api('PUT', '/api/settings', { site_password: value }); saved = true; box.remove(); } catch (e) { note('err', e.message); go.disabled = false; }
    };
    pw.onkeydown = (e) => { if (e.key === 'Enter') go.click(); };
    pw.focus();
    try {
      for (const end = Date.now() + 10 * 60000; !saved; await sleep(300)) {
        await checkpoint();
        if (Date.now() > end) throw new NeedsYou('No password was entered within 10 minutes. Add it in Settings > Auto apply, then press Auto apply again.');
      }
    } finally { if (!saved) box.remove(); }
  }

  // Every problem is fixed and tried again, 3 times (fields are answered again by AI). After that the run asks you
  // and keeps watching: once the page moves on, fixed by you or by itself, it carries on until the application is
  // submitted. One exception: Submit is never pressed twice without an error from Workday in between, since a
  // second press could send the application twice.
  class HelpNeeded extends Error { constructor(message, items, key) { super(message); this.items = items; this.key = key; } }
  async function workdayFlow(app, submit, acct = {}) {
    acct = { ...acct };
    const tries = {};
    const again = (key, max, message, items = []) => { tries[key] = (tries[key] || 0) + 1; if (tries[key] > max) throw new HelpNeeded(message, items, key); return tries[key]; };
    const pageKey = (s) => `${s.stage}:${s.step || ''}`;
    // Asks you (panel and notification) and waits up to 30 minutes for the page to move on, then goes on.
    const helpAndWait = async (message, items, from, key) => {
      note('warn', `${message} Fix it on the page (then press Save and Continue, or the button it needs): Auto apply carries on by itself.`, items);
      step(runState.steps.find((x) => x.state === 'active')?.id || 'fill', 'Waiting for you. Auto apply carries on once the page moves on.');
      send({ type: 'notify', title: 'Bid Assistant needs you', message: `${message} ${app.job.title} at ${app.job.company}`.slice(0, 250), focus: true });
      const st = await wdWait((s) => s.stage !== 'loading' && pageKey(s) !== from, 30 * 60000);
      if (st.stage === 'loading' || pageKey(st) === from) throw new NeedsYou(`${message} Nothing changed within 30 minutes.`, items);
      if (key) tries[key] = 0;
      note('ok', 'The page moved on. Auto apply carries on.');
    };
    const save = () => saveRun({ appId: app.id, profileId: app.profile_id, phase: 'workday', submit, wd: acct });
    let login = null;
    const creds = async () => {
      if (login) return login;
      try {
        login = await api('GET', `/api/profiles/${app.profile_id}/site-login`);
      } catch (e) {
        if (!/job-site account password/i.test(e.message)) throw e;
        await askSitePassword(app);
        login = await api('GET', `/api/profiles/${app.profile_id}/site-login`);
      }
      return login;
    };
    const askPassword = async (why) => { await askSitePassword(app, why); login = null; return creds(); };
    const goSignIn = async () => { await wd('wdOpen', ['signIn']); await wdWait((s) => s.stage !== 'createAccount', 10000); };
    step('open', 'Workday: opening the application');
    try {
      let idle = 0, lastKey = '', lastError = '';
      for (const end = Date.now() + 3 * 3600000; Date.now() < end;) {
        await checkpoint();
        let st = { stage: 'loading', errors: [] };
        try {
          st = await wdState();
          if (st.stage === 'done') return await submitted(app, st.done);
          if (st.stage === 'loading') {
            if (++idle <= 30) { await sleep(1000); continue; }
            // A page that never draws: loaded again (the run carries on after the reload), 3 times.
            idle = 0;
            acct.reloads = (acct.reloads || 0) + 1;
            if (acct.reloads > 3) { acct.reloads = 0; throw new HelpNeeded('This Workday page did not load after 3 reloads. Open the application.', []); }
            note('warn', `The Workday page did not load. Reloading it (try ${acct.reloads} of 3).`);
            await save();
            location.reload();
            await sleep(15000);
            continue;
          }
          idle = 0;
          lastKey = st.stage + ':' + (st.step || '');

          if (st.stage === 'job') {
            acct.applied = (acct.applied || 0) + 1; // counted in the saved run: Apply may load a new page
            if (acct.applied > 3) { acct.applied = 0; throw new HelpNeeded('Apply did not open the application after 3 tries. Press Apply.', []); }
            step('open', `Pressing Apply${acct.applied > 1 ? ` (try ${acct.applied} of 3)` : ''}`);
            await save();
            await wd('wdOpen', ['apply']);
            await wdWait((s) => s.stage !== 'job', 15000);
            continue;
          }

          if (st.stage === 'start') {
            const n = again('start', 3, 'The "Autofill with Resume" choice did not open after 3 tries. Choose it yourself, then Auto apply again.');
            step('open', `${st.autofill ? 'Choosing "Autofill with Resume"' : 'Choosing "Apply Manually"'}${n > 1 ? ` (try ${n} of 3)` : ''}`);
            await save();
            await wd('wdOpen', [st.autofill ? 'autofill' : 'manual']);
            await wdWait((s) => s.stage !== 'start', 15000);
            continue;
          }

          if (st.stage === 'createAccount') {
            if (acct.created || st.errors.some((e) => ACCOUNT_EXISTS.test(e))) { // this site already has the account
              acct.created = true;
              await save();
              again('toSignIn', 3, 'Workday keeps showing Create Account for an account that exists. Sign in yourself, then press Auto apply again.');
              step('open', 'The account exists: going to Sign In');
              await goSignIn();
              continue;
            }
            let c = await creds();
            // Checked against the site's own list before Create Account is pressed.
            for (let misses = passwordMisses(c.password, st.rules || []); misses.length; misses = passwordMisses(c.password, st.rules || [])) {
              again('password', 3, 'The password still does not meet this site\'s requirements after 3 tries:', misses);
              c = await askPassword(`This site needs: ${misses.join('; ')}. Enter a password that has ${misses.length === 1 ? 'it' : 'them'}. It replaces the saved one for new accounts; accounts already made keep their old password.`);
            }
            const n = again('create', 3, 'The Workday account could not be created after 3 tries. Create it yourself, then press Auto apply again:', st.errors);
            step('open', `Creating the Workday account for ${c.email}${n > 1 ? ` (try ${n} of 3)` : ''}`);
            acct.createdAt = acct.createdAt || Date.now();
            await save();
            const r = await wd('wdAccount', [{ email: c.email, password: c.password, create: true }]);
            if (r !== 'pressed') { note('warn', `Create Account, try ${n} of 3: the form could not be filled (${r || 'no answer from the page'}).`); await sleep(2000); continue; }
            await sleep(1500);
            const after = await wdWait((s) => s.stage !== 'createAccount' || s.errors.length > 0, 20000);
            if (after.stage !== 'createAccount') { acct.created = true; await save(); continue; }
            const errs = after.errors.filter((e) => !ACCOUNT_EXISTS.test(e));
            if (errs.some((e) => /password/i.test(e))) { c = await askPassword(`Workday did not accept the password: ${errs.join('; ')}`); continue; }
            if (errs.length) note('warn', `Create Account, try ${n} of 3: ${errs.join('; ')}`);
            continue;
          }

          if (st.stage === 'signIn') {
            const needsVerify = st.verify || st.errors.some((e) => NOT_VERIFIED.test(e));
            if (needsVerify && (acct.verifyTries || 0) < 3 && !acct.verifiedAt) {
              acct.verifyTries = (acct.verifyTries || 0) + 1;
              await save();
              const v = await wdVerify(app, acct);
              if (v === true) { acct.verifiedAt = Date.now(); await save(); }
              else if (v === 'no-mailbox' || acct.verifyTries >= 3) {
                await wdWaitForYou(app, 'Open the email Workday sent, press its verification link, then press Sign In on this page.',
                  (s) => !['signIn', 'createAccount', 'loading'].includes(s.stage));
                continue;
              }
              // No link yet: sign in anyway (some sites let you in); asking again if Workday still says verify.
            } else if (st.errors.some((e) => NO_ACCOUNT.test(e)) && !acct.created) {
              again('toCreate', 3, 'Workday says there is no account for this email and the Create Account page did not open. Create it yourself, then press Auto apply again.');
              step('open', 'No account yet: going to Create Account');
              await wd('wdOpen', ['create']);
              await wdWait((s) => s.stage !== 'signIn', 10000);
              continue;
            }
            const n = again('signIn', 3, 'Signing in to Workday did not work after 3 tries. Sign in yourself, then press Auto apply again:', st.errors);
            const c = await creds();
            step('open', `Signing in to Workday as ${c.email}${n > 1 ? ` (try ${n} of 3)` : ''}`);
            await save();
            const r = await wd('wdAccount', [{ email: c.email, password: c.password, create: false }]);
            if (r !== 'pressed') { note('warn', `Sign In, try ${n} of 3: the form could not be filled (${r || 'no answer from the page'}).`); await sleep(2000); continue; }
            await sleep(1500);
            const after = await wdWait((s) => s.stage !== 'signIn' || s.errors.length > 0, 20000);
            if (after.stage === 'signIn' && after.errors.length) note('warn', `Sign In, try ${n} of 3: ${after.errors.join('; ')}`);
            continue;
          }

          // A step of the application.
          const name = st.step || 'this step';
          if (/review/i.test(st.step) || /^submit$/i.test(st.next)) {
            step('check', '', 'done');
            if (!submit) {
              note('ok', 'Every Workday step is filled. Review the application, then press Submit yourself.');
              return 'Workday application filled: review it and submit it yourself.';
            }
            // Pressed again only after Workday answered with errors (then it did not go in).
            if (acct.submitAt && !acct.submitErrors) {
              const later = await wdWait((s) => s.stage === 'done' || s.errors.length > 0, 60000);
              if (later.stage === 'done') return await submitted(app, later.done);
              if (!later.errors.length) throw new NeedsYou('Submit was pressed but no confirmation was found. Check the page to see whether it went through.');
              acct.submitErrors = true;
            }
            const n = again('submit', 3, 'Workday did not take the application after 3 tries:', st.errors);
            if (acct.submitErrors) {
              step('check', `Workday asked for changes: ${st.errors.slice(0, 2).join('; ')}. Answering again (try ${n} of 3)`);
              await wdFillStep(app, true);
            }
            step('submit', `Pressing Submit${n > 1 ? ` (try ${n} of 3)` : ''}`);
            acct.submitAt = Date.now();
            acct.submitErrors = false;
            await save();
            const r = await wd('wdNext', [{ submit: true }]);
            if (r !== 'clicked') { acct.submitAt = 0; await save(); note('warn', `Submit, try ${n} of 3: the button is ${r === 'disabled' ? 'not ready yet' : 'not there'}.`); await sleep(3000); continue; }
            await sleep(1500);
            const after = await wdWait((s) => s.stage === 'done' || s.errors.length > 0 || (s.stage === 'step' && s.step !== st.step), 45000);
            if (after.stage === 'done') return await submitted(app, after.done);
            if (after.errors.length || after.stage === 'step') { acct.submitErrors = true; await save(); continue; } // sent back to fix something
            throw new NeedsYou('Submit was pressed but no confirmation was found. Check the page to see whether it went through.');
          }

          const why = st.errors.length ? st.errors : lastError ? [lastError] : ['Workday stayed on this step.'];
          const n = again('step:' + name, 3, `Workday's "${name}" step did not go through after 3 tries.`, why);
          await save();
          if (st.upload && !st.uploaded) await wdUploadResume(app, st);
          step('fill', `Workday: ${name}${n > 1 ? ` (try ${n} of 3: ${st.errors.slice(0, 2).join('; ') || 'answering again'})` : ''}`);
          const left = await wdFillStep(app, n > 1);
          const missed = await wd('wdFailures') || [];
          if (missed.length) note('warn', `"${name}": these dropdowns did not take an answer${n > 1 ? ` (try ${n} of 3)` : ''}:`, missed.map((f) => `${f.label.slice(0, 60)}: wanted ${f.wanted.join(' / ')}; the list had ${f.options.length ? f.options.slice(0, 8).join(', ') : 'no choices'}`));
          if (left.length) lastError = `Still empty: ${left.map((f) => (f.label || f.type).slice(0, 50)).join('; ')}`;
          step('fill', `Workday: ${name}: Save and Continue`);
          const r = await wd('wdNext', [{ submit: false }]);
          if (r === 'disabled' || r === 'none' || !r) { await sleep(2000); continue; }
          if (r === 'submit') continue; // the last page: handled as the Review step
          await sleep(1500);
          await wdWait((s) => s.stage !== 'step' || s.step !== st.step || s.errors.length > 0, 20000);
        } catch (e) {
          if (e instanceof Stopped || e instanceof NeedsYou) throw e;
          if (e instanceof HelpNeeded) { await helpAndWait(e.message, e.items, pageKey(st), e.key); continue; }
          // Anything else (the page changed under a call, the AI or the backend did not answer): tried again.
          const key = 'error:' + lastKey;
          lastError = e.message;
          tries[key] = (tries[key] || 0) + 1;
          if (tries[key] > 3) { await helpAndWait(`Auto apply hit the same problem 3 times: ${e.message}.`, [], pageKey(st), key); continue; }
          note('warn', `${e.message}. Trying again (${tries[key]} of 3).`);
          await sleep(3000);
        }
      }
      throw new NeedsYou('The Workday application took more than 3 hours. Check the page and finish it yourself.');
    } finally {
      send({ type: 'real.detach' }).catch(() => {});
    }
  }

  // Auto apply after the resume is made: open the form, fill, check, submit (Settings: Auto apply).
  async function applyFlow(appId) {
    const app = await api('GET', `/api/applications/${appId}`);
    const submit = settings.auto_submit !== false;
    if (isWorkday()) return workdayFlow(app, submit);
    await openApplication(app, submit);
    return completeApplication(appId, submit);
  }

  // Autofill page: the application that matches this page (findApp); fill and check, no Submit.
  async function autofill(appId) {
    if (!appId) {
      const found = await findApp();
      if (!found.application) {
        askResume(found.choices);
        throw new NeedsConfirm(found.choices.length ? 'No resume matches this page by its job link, company or role. Choose the job this form is for below.' : 'This profile has no generated resume yet. Generate one for this job first.');
      }
      appId = found.application.id;
    }
    const wdSt = isWorkday() ? await wdState() : null;
    if (wdSt && wdSt.stage === 'step') { // this Workday step only; you press Save and Continue
      const app = await api('GET', `/api/applications/${appId}`);
      step('form', `Using the resume and cover letter for ${app.job.title} at ${app.job.company}`);
      try {
        if (wdSt.upload && !wdSt.uploaded) {
          await wdUploadResume(app, wdSt);
          note('ok', 'The resume is uploaded. Press Continue: Workday fills the next steps from it.');
          return 'Resume uploaded to Workday.';
        }
        const left = await wdFillStep(app, false);
        step('check', '', left.length ? 'fail' : 'done');
        if (left.length) throw new NeedsYou(`${left.length} required field${left.length === 1 ? '' : 's'} could not be filled:`, left.map((f) => (f.label || f.type).slice(0, 80)));
        note('ok', 'This Workday step is filled. Check it, then press Save and Continue.');
        return 'Workday step filled.';
      } finally { send({ type: 'real.detach' }).catch(() => {}); }
    }
    return completeApplication(appId, false);
  }

  // A run that a new page interrupted (Apply opened the form on a new page, or the form reloaded after Submit)
  // carries on here.
  async function resumeRun() {
    const saved = await send({ type: 'run.get' }).catch(() => null);
    if (!saved || !saved.appId || Date.now() - saved.at > 15 * 60000) return;
    await sleep(1500); // let the new page draw its form
    if (saved.phase === 'submit') {
      let st = await pageStatus();
      for (let i = 0; i < 6 && !st.success; i++) { await sleep(1000); st = await pageStatus(); }
      if (st.success) {
        await send({ type: 'run.clear' });
        const app = await api('PUT', `/api/applications/${saved.appId}`, { status: 'applied' }).catch(() => null);
        send({ type: 'notify', title: 'Bid Assistant', message: `Application submitted${app ? `: ${app.job.title} at ${app.job.company}` : ''}.` });
        await toggle(true);
        return note('ok', `Application submitted. ${st.success}`);
      }
    }
    await toggle(true);
    if (runState) return;
    if (saved.profileId && [...$('profile').options].some((o) => Number(o.value) === saved.profileId)) $('profile').value = saved.profileId;
    run(saved.submit ? 'resume' : 'resumeFill', async () => {
      if (saved.phase === 'workday') return workdayFlow(await api('GET', `/api/applications/${saved.appId}`), saved.submit, saved.wd || {});
      if (saved.phase === 'open') {
        step('open', 'Waiting for the form on the new page');
        for (const end = Date.now() + 12000; Date.now() < end && !(await pageStatus()).form;) await sleep(700);
        await openApplication({ id: saved.appId, profile_id: saved.profileId }, saved.submit, saved.tries || 0);
      }
      if (saved.phase === 'submit') {
        const app = await api('GET', `/api/applications/${saved.appId}`);
        const st = await pageStatus();
        // Sent again only when the form came back asking for changes: otherwise it may have gone through.
        if (!st.errors.length && !st.invalid) throw new NeedsYou('The page reloaded after Submit without a confirmation. Check whether the application went through.');
        step('submit', 'The form came back asking for changes');
        await completeFields(app);
        return submitApplication(app, saved.tries || 1);
      }
      return completeApplication(saved.appId, saved.submit);
    });
  }

  // No resume matched the page: the person picks the job this form is for. The choice is remembered for this tab.
  function askResume(choices) {
    if (!choices.length) return;
    const box = document.createElement('div');
    box.className = 'note ask';
    box.appendChild(document.createElement('b')).textContent = 'Which job is this form for?';
    box.appendChild(document.createElement('p')).textContent = 'Its resume and cover letter are attached.';
    const pick = box.appendChild(document.createElement('select'));
    pick.setAttribute('aria-label', 'Job');
    for (const a of choices) pick.add(new Option(`${a.job.title || 'Untitled role'} at ${a.job.company || 'unknown company'} (${a.created_at.slice(0, 10)})`, a.id));
    const go = box.appendChild(document.createElement('button'));
    go.className = 'btn';
    go.textContent = 'Autofill with this resume';
    go.onclick = async () => {
      const id = Number(pick.value);
      await send({ type: 'tabApp.set', id, profileId: Number($('profile').value) });
      showPreview();
      run('fill', () => autofill(id));
    };
    $('notes').appendChild(box);
  }

  // Questions nobody had an answer for, each with the same kind of control the form has (its dropdown choices,
  // radio choices, checkboxes, text box), so the answer can be picked here, saved for next time and filled in.
  function questionControl(q) {
    const opts = q.options || [];
    if (q.type === 'checkbox-group') {
      const box = document.createElement('div');
      box.className = 'checks';
      for (const o of opts) {
        const lab = box.appendChild(document.createElement('label')), c = lab.appendChild(document.createElement('input'));
        c.type = 'checkbox'; c.value = o;
        lab.append(o);
      }
      return { el: box, read: () => [...box.querySelectorAll('input:checked')].map((c) => c.value) };
    }
    let el;
    if (q.type === 'checkbox' || opts.length) {
      el = document.createElement('select');
      el.add(new Option('Choose…', ''));
      for (const o of q.type === 'checkbox' ? ['Yes', 'No'] : opts) el.add(new Option(o, o));
    } else if (q.type === 'textarea') {
      el = document.createElement('textarea');
      el.rows = 3;
    } else {
      el = document.createElement('input');
      el.type = ['number', 'date', 'email', 'tel', 'url'].includes(q.inputType) ? q.inputType : 'text';
      if (q.type === 'combobox') el.placeholder = 'Type it as you would in the form';
    }
    return { el, read: () => el.value.trim() };
  }
  function askForm(items) {
    const box = document.createElement('div'), list = document.createElement('div');
    box.className = 'note ask';
    box.appendChild(document.createElement('b')).textContent = `${items.length === 1 ? 'This question needs' : `These ${items.length} questions need`} your answer`;
    box.appendChild(document.createElement('p')).textContent = 'Answers are saved to your Answers page and filled in on this form.';
    const rows = items.map((q, i) => {
      const row = list.appendChild(document.createElement('div')), lab = row.appendChild(document.createElement('label'));
      const control = questionControl(q);
      control.el.id = 'ask' + i;
      lab.htmlFor = control.el.id;
      lab.textContent = q.label;
      row.appendChild(control.el);
      return { q, row, read: control.read };
    });
    const go = document.createElement('button');
    go.className = 'btn';
    go.textContent = 'Save and fill';
    box.append(list, go);
    $('notes').appendChild(box);
    go.onclick = async () => {
      go.disabled = true;
      let done = 0;
      try {
        for (const r of rows) {
          const value = r.read();
          if (!r.row.isConnected || (Array.isArray(value) ? !value.length : !value)) continue;
          if (r.q.answer_id) await api('PUT', `/api/answers/${r.q.answer_id}`, { answer: Array.isArray(value) ? value.join('; ') : value });
          const [frameId, idx] = r.q.key.split(':').map(Number);
          const fillValue = r.q.type === 'checkbox' ? (value === 'Yes' ? 'true' : null) : value;
          if (fillValue === null || await send({ type: 'frames.fill', frameId, idx, value: { value: fillValue } })) { r.row.remove(); done++; }
        }
      } catch (e) { note('err', e.message); }
      go.disabled = false;
      if (!list.children.length) box.replaceWith(Object.assign(document.createElement('div'), { className: 'note ok', textContent: `Saved and filled ${done} answer${done === 1 ? '' : 's'}. Review the form, then submit it yourself.` }));
      else if (done) box.querySelector('p').textContent = `Saved and filled ${done}. The rest still need an answer, or could not be filled on the form.`;
    };
  }

  async function run(plan, fn) {
    if (runState) return;
    // Without Submit (Settings: Auto apply), Auto apply stops after the check and you submit yourself.
    const ids = PLAN[plan].filter((id) => id !== 'submit' || settings.auto_submit !== false);
    runState = { paused: false, stopped: false, appId: null, steps: ids.map((id) => ({ id, state: '', detail: '' })) };
    renderSteps(); $('notes').textContent = ''; $('bar').hidden = true; $('bar').firstElementChild.style.width = '0';
    $('idle').hidden = true; $('running').hidden = false; $('dot').hidden = false; $('profile').disabled = true; $('paste').hidden = true;
    $('pause').textContent = 'Pause'; $('stop').disabled = false;
    try {
      const message = await fn();
      pending = null;
      runState.steps = []; $('bar').hidden = true; // the notes now say what happened
      send({ type: 'notify', title: 'Bid Assistant', message });
    } catch (e) {
      // Nothing started (a warning came first): show the message alone. Otherwise mark where it ended.
      if (runState.steps.every((s) => !s.state) || e instanceof NeedsConfirm) runState.steps = [];
      runState.steps.forEach((s) => { if (s.state === 'active') s.state = 'fail'; });
      if (e instanceof Stopped) note('warn', 'Stopped.');
      else if (e instanceof NeedsConfirm) note('warn', e.message);
      else if (e instanceof NeedsYou) {
        note('warn', e.message, e.items);
        send({ type: 'notify', title: 'Bid Assistant needs you', message: `${e.message}${e.items.length ? ' ' + e.items.slice(0, 3).join('; ') : ''}`.slice(0, 250), focus: true });
      }
      else { note('err', e.message); send({ type: 'notify', title: 'Bid Assistant stopped', message: e.message.slice(0, 200) }); }
    } finally {
      send({ type: 'run.clear' }).catch(() => {}); // a page that loads later must not pick this run up again
      runState.paused = false;
      renderSteps();
      runState = null;
      $('idle').hidden = false; $('running').hidden = true; $('dot').hidden = true; $('profile').disabled = false; $('paste').hidden = !pending;
    }
  }
  // Starting over replaces a run that was waiting for a pasted draft.
  const fresh = async () => { showJob(); if (pending) { await api('DELETE', `/api/applications/${pending.id}`).catch(() => {}); pending = null; } };
  $('gen').onclick = () => run('gen', async () => { await fresh(); await generate('manual'); return 'Resume generated successfully.'; });
  $('fill').onclick = () => run('fill', () => autofill());
  $('shoot').onclick = async () => {
    if (runState) return;
    $('shoot').disabled = true;
    $('notes').textContent = '';
    try { await captureNow(); } catch (e) { note('err', `No picture of the job page: ${e.message}`); } finally { $('shoot').disabled = false; }
  };
  $('preview').onclick = () => { if (pageApp) send({ type: 'openPreview', id: pageApp.id }).catch((e) => note('err', e.message)); };
  // The backend runs on this computer, so it opens the folder in File Explorer.
  $('folder').onclick = () => { if (pageApp) api('POST', `/api/applications/${pageApp.id}/open-folder`).catch((e) => note('err', e.message)); };
  // Autofill attaches exactly the resume this run made.
  $('auto').onclick = () => run('auto', async () => { await fresh(); const id = await generate('auto'); return applyFlow(id); });
  $('pasteGo').onclick = () => {
    const { id, profileId, auto } = pending;
    run(auto ? 'pasteAuto' : 'pasteGen', async () => {
      await api('POST', `/api/applications/${id}/draft`, { text: $('pasteText').value });
      await finish(id, profileId);
      $('pasteText').value = '';
      return auto ? applyFlow(id) : 'Resume generated successfully.';
    });
  };
  resumeRun().catch(() => {});
  $('copyPrompt').onclick = async () => {
    try {
      const r = await api('GET', `/api/applications/${pending.id}/draft-request`);
      await navigator.clipboard.writeText([...r.files.map((f) => (f.text ? `${f.name}:\n${f.text}` : `(Attach your initial resume: ${f.name})`)), `JOB:\n${r.message}`].join('\n\n---\n\n'));
      $('copyPrompt').textContent = 'Copied';
      setTimeout(() => { $('copyPrompt').textContent = 'Copy the DeepSeek prompt'; }, 1500);
    } catch (e) { note('err', e.message); }
  };
})();
