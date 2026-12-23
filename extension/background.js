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

// Panel fonts, sent as data so the font files need not be exposed to web pages.
async function font(name) {
  const bytes = new Uint8Array(await (await fetch(chrome.runtime.getURL(`fonts/${name}-latin-wght-normal.woff2`))).arrayBuffer());
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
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
  api: (m) => api(m.method, m.path, m.body),
  openDashboard: (m) => openDashboard(m.hash),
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
