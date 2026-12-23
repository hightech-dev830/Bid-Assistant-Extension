// Runs on chat.deepseek.com. Takes a task from chrome.storage (set by background.js), sends a new
// first prompt or edits the existing one, waits for the reply and stores the JSON it contains.
// The open DeepSeek tab is kept as it is: this script moves between chats with DeepSeek's own sidebar
// and "New chat" button, and loads a page only when there is no other way to get there.
// DeepSeek has no stable page structure, so controls are found by position, not by class name.
(() => {
  if (globalThis.__bidDeepseek) return;
  globalThis.__bidDeepseek = true;

  const ANSWER = '.ds-markdown', ICON = '.ds-icon-button, [role="button"], button';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const all = (sel, el = document) => [...el.querySelectorAll(sel)];
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const precedes = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) && !a.contains(b);
  const textOf = (el) => (/^(TEXTAREA|INPUT)$/.test(el.tagName) ? el.value : el.textContent) || '';
  const editors = () => all('textarea, [contenteditable="true"]').filter(visible);
  const inChat = () => /\/chat\/s\//.test(location.pathname);
  class Cancelled extends Error {} // the task was stopped or replaced
  class Leaving extends Error {} // the page is loading another address; the task runs again there
  let cancelled = false;
  async function until(fn, ms, every = 300) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(every)) {
      if (cancelled) throw new Cancelled();
      const v = fn();
      if (v) return v;
    }
    return null;
  }
  function press(el) {
    for (const t of ['pointerover', 'mouseover', 'mousemove', 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      el.dispatchEvent(new (t.startsWith('pointer') ? PointerEvent : MouseEvent)(t, { bubbles: true, cancelable: true, composed: true, view: window }));
    }
  }
  function enter(el) {
    for (const t of ['keydown', 'keypress', 'keyup']) el.dispatchEvent(new KeyboardEvent(t, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
  }
  function setText(el, value) {
    el.focus();
    if (el.tagName === 'TEXTAREA') {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      getSelection().selectAllChildren(el);
      document.execCommand('insertText', false, value);
    }
  }
  const byText = (pattern, scope = document) => all('button, [role="button"], [role="menuitem"], .ds-dropdown-menu-option, div, span', scope)
    .filter((el) => visible(el) && el.children.length <= 2 && pattern.test(textOf(el).trim())).pop();

  // ---- reading the reply ------------------------------------------------------
  function answerText() {
    const last = all(ANSWER).pop();
    return last ? textOf(all('pre', last).pop() || last) : '';
  }
  function parse(text) {
    try { const v = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); return v && typeof v === 'object' ? v : null; } catch { return null; }
  }
  async function waitForReply(previous) {
    let last = previous, since = Date.now(), changed = false;
    for (const end = Date.now() + 6 * 60000; Date.now() < end;) {
      await sleep(1000);
      if (cancelled) throw new Cancelled();
      const text = answerText();
      if (text !== last) { last = text; since = Date.now(); changed = true; continue; }
      const idle = Date.now() - since;
      if (!changed || !text || idle < 3000) continue;
      const json = parse(text);
      if (json) return { ok: true, json };
      if (idle > 12000) return { ok: false, error: 'DeepSeek did not reply with JSON.' };
    }
    return { ok: false, error: 'DeepSeek took too long to reply.' };
  }

  // ---- the first message --------------------------------------------------------
  // The "2 / 4" version counter under the first message.
  function pager() {
    const answer = document.querySelector(ANSWER);
    return all('div, span').find((el) => !el.children.length && /^\d+\s*\/\s*\d+$/.test(textOf(el).trim()) && (!answer || precedes(el, answer)));
  }
  const edits = () => { const p = pager(); return p ? Number(textOf(p).split('/')[1]) - 1 : 0; };

  // Under the first message sits a row of icon buttons: [copy, edit], then "< 2 / 4 >" once it has been edited.
  // DeepSeek draws these icons as CSS on a <span> (div.ds-button.ds-button--icon[role=button]), not always as <svg>,
  // so any small button without text counts.
  const ICON_BUTTON = '.ds-button--icon, .ds-icon-button, [role="button"], button';
  function iconButton(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.width <= 48 && r.height > 0 && r.height <= 48 && !textOf(el).trim()
      && !el.querySelector(ICON_BUTTON) && !el.closest('a, nav');
  }
  // The "<" and ">" beside the version counter switch versions: never press them.
  function pagerArrow(el, count) {
    if (!count) return false;
    const r = el.getBoundingClientRect(), c = count.getBoundingClientRect();
    return Math.abs(r.top + r.height / 2 - (c.top + c.height / 2)) < 12 && (Math.abs(r.right - c.left) < 40 || Math.abs(r.left - c.right) < 40);
  }
  // Walk outwards from the reply, so the page header and sidebar are only reached last. Rows with a single icon
  // (the web search or thinking toggles above the reply) are skipped: the message row has copy and edit.
  function editButtons() {
    const answer = document.querySelector(ANSWER), count = pager();
    for (let block = answer && answer.parentElement; block && block !== document.body; block = block.parentElement) {
      const icons = all(ICON_BUTTON, block).filter((el) => iconButton(el) && precedes(el, answer) && !pagerArrow(el, count));
      const rows = [];
      for (const el of icons) {
        const top = el.getBoundingClientRect().top, row = rows.find((x) => Math.abs(x.top - top) < 12);
        if (row) row.items.push(el); else rows.push({ top, items: [el] });
      }
      const row = rows.filter((x) => x.items.length >= 2).sort((a, b) => b.top - a.top)[0];
      // Rightmost first: that is the edit button; copy is only tried if it is not.
      if (row) return row.items.sort((a, b) => b.getBoundingClientRect().left - a.getBoundingClientRect().left).slice(0, 4);
    }
    return [];
  }
  async function openEditor() {
    if (!(await until(() => document.querySelector(ANSWER), 25000))) throw new Error('The DeepSeek chat did not load.');
    // A long reply leaves the first message far above the visible area, where it may not even be drawn.
    for (let el = document.querySelector(ANSWER); el; el = el.parentElement) if (el.scrollHeight > el.clientHeight + 10) el.scrollTop = 0;
    await sleep(700);
    const buttons = await until(() => { const b = editButtons(); return b.length && b; }, 8000);
    if (!buttons) throw new Error('The edit button was not found in the DeepSeek chat.');
    for (const button of buttons) {
      const before = new Map(editors().map((el) => [el, textOf(el)]));
      press(button);
      const editor = await until(() => editors().find((el) => !before.has(el) || (textOf(el) && textOf(el) !== before.get(el))), 2000, 150);
      if (editor) return editor;
    }
    throw new Error('The DeepSeek edit box did not open.');
  }

  // ---- the files on the first message -------------------------------------------------
  function fileData(files) {
    const data = new DataTransfer();
    for (const f of files) {
      const type = f.text ? 'text/plain' : /\.pdf$/i.test(f.name) ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      data.items.add(new File([f.text || Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name, { type }));
    }
    return data;
  }
  // The message being edited: the editor's widest ancestor that holds neither the reply nor the main message box.
  function editScope(editor) {
    const answer = document.querySelector(ANSWER), others = editors().filter((el) => el !== editor);
    let scope = editor;
    for (let el = editor.parentElement; el && el !== document.body; el = el.parentElement) {
      if ((answer && el.contains(answer)) || others.some((o) => el.contains(o))) break;
      scope = el;
    }
    return scope;
  }
  // File cards show the name, often cut short with "...", so the start of the name is enough. The typed
  // text is left out: it mentions deepseek-prompt.txt itself.
  const stem = (name) => name.replace(/\.[^.]+$/, '').toLowerCase().slice(0, 12);
  function missingFiles(editor, files) {
    const scope = editScope(editor), parts = [];
    const walk = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode());) if (!editor.contains(n)) parts.push(n.nodeValue);
    for (const el of all('[title]', scope)) if (!editor.contains(el)) parts.push(el.title);
    const shown = parts.join(' ').toLowerCase();
    return files.filter((f) => !shown.includes(stem(f.name)));
  }
  // Put back only the files that are gone: by the edit box's own file picker, else by paste, else by drop.
  async function reattach(editor, files) {
    const ways = [
      (lost) => {
        const picker = all('input[type="file"]', editScope(editor)).pop();
        if (!picker) return false;
        picker.files = fileData(lost).files;
        picker.dispatchEvent(new Event('change', { bubbles: true }));
      },
      (lost) => { editor.focus(); editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: fileData(lost), bubbles: true, cancelable: true })); },
      (lost) => { const dt = fileData(lost); for (const t of ['dragenter', 'dragover', 'drop']) editor.dispatchEvent(new DragEvent(t, { dataTransfer: dt, bubbles: true, cancelable: true })); },
    ];
    for (const way of ways) {
      const lost = missingFiles(editor, files);
      if (!lost.length) break;
      if (way(lost) === false) continue;
      await until(() => !missingFiles(editor, files).length, 5000, 250);
    }
    if (missingFiles(editor, files).length) throw new Error('DeepSeek dropped the attached files from the edited message and they could not be re-attached.');
    await sleep(6000); // DeepSeek refuses to send until it has processed the files
  }

  // Only the job text is replaced: the prompt file and the initial resume stay on the message.
  async function sendEdit(task) {
    const editor = await openEditor();
    const files = task.files || [];
    await sleep(400); // the file cards are drawn just after the box
    setText(editor, task.message);
    await sleep(500);
    if (files.length && missingFiles(editor, files).length) await reattach(editor, files);
    let button = null;
    for (let scope = editor.parentElement, i = 0; i < 6 && scope && !button; i++, scope = scope.parentElement) button = byText(/^(send|发送)$/i, scope);
    if (button) press(button); else enter(editor);
    if (!(await until(() => !editor.isConnected || !visible(editor), 8000))) throw new Error('DeepSeek did not accept the edited message.');
  }
  async function sendNew(task) {
    const input = await until(() => editors().pop(), 25000);
    const picker = input && (await until(() => document.querySelector('input[type="file"]'), 5000));
    if (!picker) throw new Error('The DeepSeek message box was not found. Log in at chat.deepseek.com first.');
    picker.files = fileData(task.files).files;
    picker.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(6000); // DeepSeek refuses to send until it has processed the files
    setText(input, task.message);
    for (let i = 0; i < 6 && !inChat(); i++) {
      await sleep(500);
      if (textOf(input)) enter(input);
      await until(inChat, 4500);
    }
    if (!inChat()) throw new Error('DeepSeek did not send the message.');
  }

  // Open `url` inside the page (sidebar link or "New chat"), without reloading the tab.
  async function goTo(url) {
    const target = new URL(url).pathname, id = target.split('/').pop();
    if (target === '/' ? !inChat() : location.pathname === target) return;
    if (target === '/') {
      const button = byText(/^(new chat|开启新对话|新对话)$/i);
      if (button) { press(button); if (await until(() => !inChat(), 6000, 200)) { await sleep(500); return; } }
    } else {
      const link = id && document.querySelector(`a[href$="${CSS.escape(id)}"]`);
      if (link) { link.click(); if (await until(() => location.pathname === target && document.querySelector(ANSWER), 10000, 200)) return; }
    }
    location.href = url; // not reachable from this page (e.g. the chat is not in the sidebar)
    throw new Leaving();
  }

  // Only ever the chat this extension created: its link is matched by the id in its address.
  async function deleteChat(url) {
    const id = new URL(url).pathname.split('/').pop();
    const link = await until(() => document.querySelector(`a[href$="${CSS.escape(id)}"]`), 8000);
    if (!link) return;
    for (const t of ['pointerover', 'mouseover', 'mouseenter', 'mousemove']) link.dispatchEvent(new MouseEvent(t, { bubbles: true }));
    await sleep(400);
    const more = all(ICON, link).pop() || all('svg', link).pop();
    if (!more) return;
    press(more);
    const item = await until(() => byText(/^(delete|删除)$/i), 3000);
    if (!item) return;
    press(item);
    await sleep(700);
    const dialog = document.querySelector('[role="dialog"], .ds-modal');
    const confirm = dialog && byText(/^(delete|confirm|删除|确认)$/i, dialog);
    if (confirm) press(confirm);
    await sleep(1200);
  }

  let busy = false, again = false, current = '';
  async function run() {
    if (busy) { again = true; return; }
    const { ds_task: task } = await chrome.storage.local.get('ds_task');
    // A started task is never run twice: a page load must not send the message again.
    if (!task || task.started) return;
    busy = true;
    cancelled = false;
    current = task.runId;
    try {
      if (task.deleting) { // the chat reached its edit limit: delete it, then start a new one
        await deleteChat(task.url).catch((e) => { if (e instanceof Cancelled) throw e; });
        await chrome.storage.local.set({ ds_task: { ...task, deleting: false, url: location.origin + '/' } });
        again = true;
        return;
      }
      let sent = false, result;
      try {
        await goTo(task.url);
        await chrome.storage.local.set({ ds_task: { ...task, started: true } });
        const previous = task.edit ? (await until(answerText, 20000)) || '' : '';
        await (task.edit ? sendEdit(task) : sendNew(task));
        sent = true;
        await chrome.storage.local.set({ ds_sent: task.runId });
        result = await waitForReply(previous);
      } catch (e) {
        if (e instanceof Cancelled || e instanceof Leaving) throw e;
        result = { ok: false, error: e.message };
      }
      await chrome.storage.local.set({ ds_result: { ...result, sent, runId: task.runId, chatUrl: location.origin + location.pathname, edits: edits() } });
    } catch (e) {
      if (!(e instanceof Cancelled || e instanceof Leaving)) throw e;
    } finally {
      busy = false;
      if (again) { again = false; run(); }
    }
  }
  chrome.storage.onChanged.addListener(({ ds_task: change }) => {
    if (!change) return;
    // Stopped or replaced while running: drop the old run in place (no reload) and pick up any new task.
    if (busy && (!change.newValue || change.newValue.runId !== current)) { cancelled = true; again = true; } else run();
  });
  chrome.runtime.onMessage.addListener((m, _, reply) => { if (m.type === 'ds.ping') reply(true); });
  run();
})();
