// Service worker: short tasks only (API proxy, tabs, script injection, notifications).
// Long waits live in the content scripts so a worker restart cannot lose a run.
const DEFAULT_API = 'http://127.0.0.1:8765';

async function api(method, path, body) {
  const { apiBase, token } = await chrome.storage.local.get(['apiBase', 'token']);
  try {
    const res = await fetch((apiBase || DEFAULT_API) + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, data, error: res.ok ? null : (data && data.detail) || res.statusText };
  } catch (e) {
    return { ok: false, status: 0, data: null, error: 'Backend not reachable. Start backend/run.bat.' };
  }
}

async function openDashboard(hash = '') {
  const url = chrome.runtime.getURL('dashboard/dashboard.html');
  const [tab] = await chrome.tabs.query({ url: url + '*' });
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true, ...(hash ? { url: url + hash } : {}) });
    await chrome.windows.update(tab.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: url + hash });
  }
}

async function inFrames(tabId, frameIds, func, args) {
  const target = frameIds ? { tabId, frameIds } : { tabId, allFrames: true };
  const results = await chrome.scripting.executeScript({ target, func, args: args || [] }).catch(() => []);
  return results.map((r) => ({ frameId: r.frameId, result: r.result }));
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}
// Panel fonts, sent as data so the font files need not be exposed to web pages.
async function font(name) {
  return toBase64(await (await fetch(chrome.runtime.getURL(`fonts/${name}-latin-wght-normal.woff2`))).arrayBuffer());
}

// Picture of a job posting: the page scrolls itself (main.js) and asks for one picture of the visible part
// per position; the pictures are then joined and fitted into one JPEG of a fixed size (1920x1080).
// The tab in front of its window is captured as shown. A tab behind others (the user moved on) is captured
// through the debugger, which renders it without bringing it to the front; Chrome shows its "debugging"
// bar meanwhile, so it is attached before the page measures itself and detached right after.
const shots = new Map(); // tabId -> data URLs
const debugged = new Set(); // tabs this worker attached the debugger to
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
chrome.debugger.onDetach.addListener((source) => debugged.delete(source.tabId));
async function beginShots(sender) {
  const tabId = sender.tab.id;
  shots.set(tabId, []);
  const tab = await chrome.tabs.get(tabId);
  if (!tab.active && !debugged.has(tabId)) {
    try {
      await chrome.debugger.attach({ tabId }, '1.3');
      debugged.add(tabId);
      await wait(400); // the debugging bar can resize the page: let it settle before the page measures itself
    } catch (e) { /* another debugger holds the tab: captureShot fails and the page tries again later */ }
  }
  return true;
}
async function endShots(sender) {
  const tabId = sender.tab.id;
  shots.delete(tabId);
  if (debugged.delete(tabId)) await chrome.debugger.detach({ tabId }).catch(() => {});
  return true;
}
async function debuggerShot(tabId) {
  if (!debugged.has(tabId)) {
    await chrome.debugger.attach({ tabId }, '1.3');
    debugged.add(tabId);
  }
  const shot = await Promise.race([
    chrome.debugger.sendCommand({ tabId }, 'Page.captureScreenshot', { format: 'png' }),
    wait(10000).then(() => { throw new Error('timed out'); }),
  ]);
  return 'data:image/png;base64,' + shot.data;
}
async function captureShot(sender) {
  const tabId = sender.tab.id;
  const list = shots.get(tabId);
  if (!list) return false;
  const tab = await chrome.tabs.get(tabId);
  if (tab.active) {
    for (let i = 0; i < 3; i++) {
      try {
        list.push(await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' }));
        return true;
      } catch (e) { await wait(700); } // two captures a second at most
    }
  }
  try {
    list.push(await debuggerShot(tabId));
    return true;
  } catch (e) { return false; }
}
async function stitchShots({ parts, box, viewWidth, out }, sender) {
  const urls = shots.get(sender.tab.id) || [];
  await endShots(sender);
  if (!urls.length || urls.length !== parts.length) return null;
  const images = await Promise.all(urls.map(async (u) => createImageBitmap(await (await fetch(u)).blob())));
  const k = images[0].width / viewWidth; // screen pixels per page pixel
  const height = parts[parts.length - 1] - parts[0] + box.h; // page pixels covered by the pictures
  // Fill the whole picture: full width, or full height when the pictures are too short (sides then cropped evenly).
  const s = Math.max(out.w / box.w, out.h / height); // picture pixels per page pixel
  const left = (out.w - box.w * s) / 2;
  const canvas = new OffscreenCanvas(out.w, out.h);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  parts.forEach((top, i) => ctx.drawImage(images[i], box.x * k, box.y * k, box.w * k, box.h * k,
    Math.round(left), Math.round((top - parts[0]) * s), Math.round(box.w * s), Math.round(box.h * s)));
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
  return toBase64(await blob.arrayBuffer());
}

// Real input for autofill: custom dropdowns and buttons (React Select on Greenhouse, Ashby's Yes/No...) ignore
// clicks and typing made by a script, so content/autofill.js asks for them here and they go through the debugger,
// like a person's. Coordinates come from the frame; a form inside an iframe is offset by where the iframe sits.
// The debugger is let go after a quiet spell (Chrome shows its "debugging this browser" bar meanwhile).
const idle = new Map(); // tabId -> detach timer
function keepAttached(tabId) {
  clearTimeout(idle.get(tabId));
  idle.set(tabId, setTimeout(() => { idle.delete(tabId); if (debugged.delete(tabId)) chrome.debugger.detach({ tabId }).catch(() => {}); }, 20000));
}
async function realAttach(sender) {
  const tabId = sender.tab.id;
  if (!debugged.has(tabId)) {
    try { await chrome.debugger.attach({ tabId }, '1.3'); } catch (e) { return false; } // e.g. DevTools holds the tab
    debugged.add(tabId);
    await wait(500); // the debugging bar can resize the page: let it settle before the page measures again
  }
  keepAttached(tabId);
  return true;
}
async function frameOffset(sender) {
  if (!sender.frameId) return { x: 0, y: 0 };
  const [res] = await inFrames(sender.tab.id, [0], (url) => {
    const key = (s) => { try { const u = new URL(s, location.href); return u.origin + u.pathname; } catch (e) { return ''; } };
    const frames = [...document.querySelectorAll('iframe, frame')];
    const shown = frames.filter((f) => { const r = f.getBoundingClientRect(); return r.width > 150 && r.height > 150; });
    const origin = (s) => { try { return new URL(s, location.href).origin; } catch (e) { return ''; } };
    const f = frames.find((x) => x.src && key(x.src) === key(url)) || shown.find((x) => x.src && origin(x.src) === origin(url)) || (shown.length === 1 ? shown[0] : null);
    if (!f) return null;
    const r = f.getBoundingClientRect();
    return { x: r.left + f.clientLeft, y: r.top + f.clientTop };
  }, [sender.url]);
  return res ? res.result : null;
}
async function realClick({ x, y, mark, submit }, sender) {
  const tabId = sender.tab.id;
  if (!(await realAttach(sender))) return false;
  const off = await frameOffset(sender);
  if (!off) return false;
  // Checked in the page at the last moment: the point must still be on the element meant (marked by the content
  // script), and never on a submit button unless this is the Submit step. A page that moved (resized window, a bar
  // shown, late content) would otherwise get the click somewhere else, e.g. on "Submit application".
  const [check] = await inFrames(tabId, [sender.frameId || 0], (px, py, id, allowSubmit) => {
    const el = id && document.querySelector(`[data-bid-click="${id}"]`);
    const hit = document.elementFromPoint(px, py);
    if (!el || !hit) return false;
    const lab = el.closest('label') || (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`));
    if (!(el === hit || el.contains(hit) || (lab && lab.contains(hit)))) return false;
    const button = hit.closest('button, input[type="submit"], input[type="image"]');
    const submits = !!button && (button.type === 'submit' || button.type === 'image') && !(el !== button && el.contains(button));
    // Some forms submit with a link: <a href="#">Submit Application</a>.
    const link = hit.closest('a, [role="button"]');
    const linkSubmits = !!link && /^\s*(submit|send)\b(.{0,20}\bapplication)?\s*$/i.test(link.textContent || '');
    return allowSubmit || !(submits || linkSubmits);
  }, [x, y, mark || '', !!submit]);
  if (!check || check.result !== true) return false;
  const at = { x: x + off.x, y: y + off.y, button: 'left', clickCount: 1 };
  try {
    await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
    await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', { type: 'mousePressed', ...at });
    await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', { type: 'mouseReleased', ...at });
    return true;
  } catch (e) { return false; }
}
const KEYS = { Escape: 27, Enter: 13, ArrowDown: 40, ArrowUp: 38, Tab: 9, Backspace: 8 };
async function realKey({ key }, sender) {
  const tabId = sender.tab.id;
  if (!(await realAttach(sender))) return false;
  try {
    for (const type of ['keyDown', 'keyUp']) {
      await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: KEYS[key] || 0 });
    }
    return true;
  } catch (e) { return false; }
}
async function realType({ text }, sender) {
  const tabId = sender.tab.id;
  if (!(await realAttach(sender))) return false;
  try {
    await chrome.debugger.sendCommand({ tabId }, 'Input.insertText', { text: String(text) });
    return true;
  } catch (e) { return false; }
}
async function realDetach(sender) {
  const tabId = sender.tab.id;
  clearTimeout(idle.get(tabId));
  idle.delete(tabId);
  if (debugged.delete(tabId)) await chrome.debugger.detach({ tabId }).catch(() => {});
  return true;
}

// Give the DeepSeek tab a task. The open DeepSeek tab is used as it is, never reloaded or navigated here:
// content/deepseek.js moves to the right chat inside the page. A tab is only opened when there is none.
async function startDeepseek({ task, front }, sender) {
  const { ds_tab } = await chrome.storage.local.get('ds_tab');
  let tab = ds_tab ? await chrome.tabs.get(ds_tab).catch(() => null) : null;
  if (!tab || !/^https:\/\/chat\.deepseek\.com\//.test(tab.url || '')) [tab] = await chrome.tabs.query({ url: 'https://chat.deepseek.com/*' });
  const url = task.deleteUrl || task.url;
  await chrome.storage.local.set({ ds_result: null, ds_task: { ...task, url, deleting: !!task.deleteUrl } });
  if (!tab) tab = await chrome.tabs.create({ url: task.url, active: false, windowId: sender.tab.windowId });
  else if (!(await chrome.tabs.sendMessage(tab.id, { type: 'ds.ping' }).catch(() => false))) {
    // No page script (e.g. the extension was reloaded): add it to the page. A discarded tab has to load.
    const injected = await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content/deepseek.js'] }).then(() => true, () => false);
    if (!injected) await chrome.tabs.reload(tab.id);
  }
  await chrome.storage.local.set({ ds_tab: tab.id });
  if (front) await chrome.tabs.update(tab.id, { active: true });
}

const handlers = {
  'ds.start': startDeepseek,
  'ds.back': (m, sender) => chrome.tabs.update(sender.tab.id, { active: true }).then(() => true),
  // A hotkey pressed in any frame of a page: the panel lives in its top frame.
  hotkey: (m, sender) => chrome.tabs.sendMessage(sender.tab.id, { type: 'panel.hotkey', action: m.action }, { frameId: 0 }).catch(() => false),
  font: (m) => font(m.name),
  'captcha.screenshot': async (m, sender) => {
    const tab = await chrome.tabs.get(sender.tab.id);
    try { return await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 85 }); }
    catch { try { return await debuggerShot(sender.tab.id); } catch { return null; } }
  },
  'capture.begin': (m, sender) => beginShots(sender),
  'capture.shot': (m, sender) => captureShot(sender),
  'capture.end': (m, sender) => endShots(sender),
  // The application each tab generated a resume for, so its application form (often another page) gets that resume.
  'tabApp.set': async (m, sender) => { await chrome.storage.session.set({ ['tab' + sender.tab.id]: { id: Number(m.id), profileId: Number(m.profileId) } }); return true; },
  'tabApp.get': async (m, sender) => (await chrome.storage.session.get('tab' + sender.tab.id))['tab' + sender.tab.id] || null,
  'real.attach': (m, sender) => realAttach(sender),
  'real.click': realClick,
  'real.key': realKey,
  'real.type': realType,
  'real.detach': (m, sender) => realDetach(sender),
  'capture.stitch': stitchShots,
  // Options of a dropdown that lists them only once it is opened.
  'frames.options': async (m, sender) => {
    const [res] = await inFrames(sender.tab.id, [m.frameId], (idx) => globalThis.__bidAssist.options(idx), [m.idx]);
    const r = res && res.result;
    return Array.isArray(r) ? { options: r } : (r && Array.isArray(r.options) ? r : { options: [] });
  },
  api: (m) => api(m.method, m.path, m.body),
  openDashboard: (m) => openDashboard(m.hash),
  // The generated resume PDF, in a new tab next to the job page.
  openPreview: (m, sender) => chrome.tabs.create({
    url: chrome.runtime.getURL(`dashboard/preview.html?app=${Number(m.id)}${m.kind ? `&kind=${m.kind}` : ''}`),
    ...(sender.tab ? { index: sender.tab.index + 1, openerTabId: sender.tab.id } : {}),
  }).then(() => true),
  // A better copy of the job than the page itself shows: the Greenhouse API for ?gh_jid= postings on
  // company career sites, else the job read from an embedded frame (Greenhouse, Lever, iCIMS...).
  'job.embedded': async (m, sender) => {
    const gh = m.greenhouse;
    if (gh && /^\d{1,15}$/.test(String(gh.id))) {
      for (const board of (gh.boards || []).slice(0, 6)) {
        if (!/^[a-z0-9_-]{1,80}$/i.test(board)) continue;
        try {
          const r = await fetch(`https://boards-api.greenhouse.io/v1/boards/${board}/jobs/${gh.id}`, { signal: AbortSignal.timeout(10000) });
          if (!r.ok) continue;
          const d = await r.json();
          if (d && d.title && d.content) {
            return { title: d.title, company: d.company_name || '', location: (d.location && d.location.name) || '', description: d.content, source: 'Greenhouse', strong: true };
          }
        } catch (e) { /* try the next board name */ }
      }
    }
    if (!m.frames || !sender.tab) return null;
    await chrome.scripting.executeScript({ target: { tabId: sender.tab.id, allFrames: true }, files: ['content/extract.js'] }).catch(() => {});
    const found = await inFrames(sender.tab.id, null, () => {
      if (window === window.top || !globalThis.__bidExtract) return null;
      const j = globalThis.__bidExtract.extractJob();
      if (j.description.length < 400) return null;
      return { title: j.title, company: j.company, location: j.location, salary: j.salary, description: j.description, source: j.source, strong: !j.hint.weak };
    });
    const jobs = found.map((f) => f.result).filter(Boolean)
      .sort((a, b) => (b.strong - a.strong) || (b.description.length - a.description.length));
    return jobs[0] || null;
  },
  // Scan every frame of the sender's tab (application forms often sit in iframes).
  'frames.scan': (m, sender) => inFrames(sender.tab.id, null, () => (globalThis.__bidAssist ? globalThis.__bidAssist.scan() : null)),
  // One field per call, so the page can pause or stop between fields.
  'frames.fill': async (m, sender) => {
    const [res] = await inFrames(sender.tab.id, [m.frameId], (values) => globalThis.__bidAssist.fill(values), [{ [m.idx]: m.value }]);
    return !!(res && Array.isArray(res.result) && res.result.length);
  },
  // A notification; with `focus`, clicking it brings back the tab that sent it (and it stays until then).
  notify: async (m, sender) => {
    const id = await chrome.notifications.create({
      type: 'basic', iconUrl: chrome.runtime.getURL('icons/128.png'), title: m.title, message: m.message, requireInteraction: !!m.focus,
    });
    if (m.focus && sender.tab) notified.set(id, { tabId: sender.tab.id, windowId: sender.tab.windowId });
    return id;
  },
  // Any page action of autofill.js (status, openForm, submitForm...) in every frame, or in one.
  'frames.call': (m, sender) => inFrames(sender.tab.id, m.frameId == null ? null : [m.frameId],
    (fn, args) => (globalThis.__bidAssist && typeof globalThis.__bidAssist[fn] === 'function' ? globalThis.__bidAssist[fn](...args) : null), [m.fn, m.args || []]),
  // Where an Auto apply run is in this tab, so it carries on when the page loads a new address (Ashby's Apply
  // opens a new page; some forms reload after Submit).
  'run.set': async (m, sender) => { await chrome.storage.session.set({ ['run' + sender.tab.id]: m.value }); return true; },
  'run.get': async (m, sender) => (await chrome.storage.session.get('run' + sender.tab.id))['run' + sender.tab.id] || null,
  'run.clear': async (m, sender) => { await chrome.storage.session.remove('run' + sender.tab.id); return true; },
  // Opens a link from an email (Workday's "verify your account") in a background tab next to this one, waits until
  // the site has handled it, closes it and says where it ended. Only http(s) links.
  'tab.visit': async (m, sender) => {
    if (!/^https?:\/\//i.test(m.url || '')) return { ok: false, error: 'Not a web link.' };
    const tab = await chrome.tabs.create({ url: m.url, active: false, windowId: sender.tab.windowId, index: sender.tab.index + 1 });
    const loaded = await new Promise((done) => {
      const timer = setTimeout(() => { chrome.tabs.onUpdated.removeListener(watch); done(false); }, 30000);
      function watch(id, info) {
        if (id !== tab.id || info.status !== 'complete') return;
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(watch);
        done(true);
      }
      chrome.tabs.onUpdated.addListener(watch);
    });
    await new Promise((r) => setTimeout(r, 6000)); // the page's own script confirms the account after loading
    const end = await chrome.tabs.get(tab.id).catch(() => null);
    await chrome.tabs.remove(tab.id).catch(() => {});
    return { ok: loaded, url: end ? end.url : '' };
  },
};
const notified = new Map();
chrome.notifications.onClicked.addListener((id) => {
  const t = notified.get(id);
  if (!t) return;
  notified.delete(id);
  chrome.tabs.update(t.tabId, { active: true }).catch(() => {});
  chrome.windows.update(t.windowId, { focused: true }).catch(() => {});
  chrome.notifications.clear(id);
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handler = handlers[msg && msg.type];
  if (!handler) return false;
  Promise.resolve(handler(msg, sender)).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
  return true;
});

chrome.action.onClicked.addListener(() => openDashboard());
chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove(['tab' + tabId, 'run' + tabId]));
