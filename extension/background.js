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
  'capture.begin': (m, sender) => beginShots(sender),
  'capture.shot': (m, sender) => captureShot(sender),
  'capture.end': (m, sender) => endShots(sender),
  'capture.stitch': stitchShots,
  // Options of a dropdown that lists them only once it is opened.
  'frames.options': async (m, sender) => {
    const [res] = await inFrames(sender.tab.id, [m.frameId], (idx) => globalThis.__bidAssist.options(idx), [m.idx]);
    return (res && Array.isArray(res.result)) ? res.result : [];
  },
  api: (m) => api(m.method, m.path, m.body),
  openDashboard: (m) => openDashboard(m.hash),
  // The generated resume PDF, in a new tab next to the job page.
  openPreview: (m, sender) => chrome.tabs.create({
    url: chrome.runtime.getURL(`dashboard/preview.html?app=${Number(m.id)}${m.kind ? `&kind=${m.kind}` : ''}`),
    ...(sender.tab ? { index: sender.tab.index + 1, openerTabId: sender.tab.id } : {}),
  }).then(() => true),
  // Scan every frame of the sender's tab (application forms often sit in iframes).
  'frames.scan': (m, sender) => inFrames(sender.tab.id, null, () => (globalThis.__bidAssist ? globalThis.__bidAssist.scan() : null)),
  // One field per call, so the page can pause or stop between fields.
  'frames.fill': async (m, sender) => {
    const [res] = await inFrames(sender.tab.id, [m.frameId], (values) => globalThis.__bidAssist.fill(values), [{ [m.idx]: m.value }]);
    return !!(res && Array.isArray(res.result) && res.result.length);
  },
  notify: (m) => chrome.notifications.create({
    type: 'basic', iconUrl: chrome.runtime.getURL('icons/128.png'), title: m.title, message: m.message,
  }),
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handler = handlers[msg && msg.type];
  if (!handler) return false;
  Promise.resolve(handler(msg, sender)).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
  return true;
});

chrome.action.onClicked.addListener(() => openDashboard());
