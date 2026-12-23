// Runs on chat.deepseek.com. Takes a task from chrome.storage (set by background.js), sends a new
// first prompt or edits the existing one, waits for the reply and stores the JSON it contains.
// DeepSeek has no stable page structure, so controls are found by position, not by class name.
(() => {
  if (globalThis.__bidDeepseek) return;
  globalThis.__bidDeepseek = true;

  const ANSWER = '.ds-markdown', ICON = '.ds-icon-button, [role="button"], button';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const all = (sel, el = document) => [...el.querySelectorAll(sel)];
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const precedes = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) && !a.contains(b);
  const textOf = (el) => (el.value !== undefined ? el.value : el.textContent) || '';
  const editors = () => all('textarea, [contenteditable="true"]').filter(visible);
  const inChat = () => /\/chat\/s\//.test(location.pathname);
  async function until(fn, ms, every = 300) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(every)) { const v = fn(); if (v) return v; }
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

  // Icons between the first message and its reply are [copy, edit] and then "< 2 / 4 >".
  // Walk outwards from the reply, so the page header and sidebar are only ever reached last.
  function editButtons() {
    const answer = document.querySelector(ANSWER), count = pager(), found = [];
    for (let block = answer && answer.parentElement; block && block !== document.body; block = block.parentElement) {
      let icons = all(ICON, block).filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.width <= 48 && r.height <= 48 && el.querySelector('svg') && precedes(el, answer) && !el.closest('a, nav') && !el.querySelector(ICON);
      });
      if (count && block.contains(count)) { icons = icons.filter((el) => precedes(el, count)); if (icons.length > 2) icons.pop(); }
      if (icons.length < 2) continue;
      const top = icons[icons.length - 1].getBoundingClientRect().top;
      const row = icons.filter((el) => Math.abs(el.getBoundingClientRect().top - top) < 12).slice(1).reverse();
      for (const el of row) if (!found.includes(el)) found.push(el);
    }
    return found.slice(0, 5);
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

  async function sendEdit(task) {
    const editor = await openEditor();
    setText(editor, task.message);
    await sleep(500);
    let button = null;
    for (let scope = editor.parentElement, i = 0; i < 6 && scope && !button; i++, scope = scope.parentElement) button = byText(/^(send|发送)$/i, scope);
    if (button) press(button); else enter(editor);
    if (!(await until(() => !editor.isConnected || !visible(editor), 8000))) throw new Error('DeepSeek did not accept the edited message.');
  }
  async function sendNew(task) {
    const input = await until(() => editors().pop(), 25000);
    const picker = input && (await until(() => document.querySelector('input[type="file"]'), 5000));
    if (!picker) throw new Error('The DeepSeek message box was not found. Log in at chat.deepseek.com first.');
    const data = new DataTransfer();
    for (const f of task.files) {
      const type = f.text ? 'text/plain' : /\.pdf$/i.test(f.name) ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      data.items.add(new File([f.text || Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name, { type }));
    }
    picker.files = data.files;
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

  // Only ever the chat this extension created: its link is matched by the id in the address.
  async function deleteThisChat() {
    const id = location.pathname.split('/').pop();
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

  let busy = false, current = '';
  async function run() {
    const { ds_task: task } = await chrome.storage.local.get('ds_task');
    // A started task is never run twice: a page reload must not send the message again.
    if (busy || !task || task.started || new URL(task.url).pathname !== location.pathname) return;
    busy = true;
    current = task.runId;
    try {
      if (task.deleting) {
        await deleteThisChat().catch(() => {});
        const { ds_task: now } = await chrome.storage.local.get('ds_task');
        if (!now || now.runId !== task.runId) return; // stopped meanwhile
        await chrome.storage.local.set({ ds_task: { ...task, deleting: false, url: location.origin + '/' } });
        location.href = '/';
        return;
      }
      await chrome.storage.local.set({ ds_task: { ...task, started: true } });
      let sent = false, result;
      try {
        const previous = task.edit ? (await until(answerText, 20000)) || '' : '';
        await (task.edit ? sendEdit(task) : sendNew(task));
        sent = true;
        await chrome.storage.local.set({ ds_sent: task.runId });
        result = await waitForReply(previous);
      } catch (e) { result = { ok: false, error: e.message }; }
      await chrome.storage.local.set({ ds_result: { ...result, sent, runId: task.runId, chatUrl: location.origin + location.pathname, edits: edits() } });
    } finally { busy = false; }
  }
  chrome.storage.onChanged.addListener(({ ds_task: change }) => {
    if (!change) return;
    // Stopped or replaced while waiting for a reply: reload, which drops the old run and picks up any new task.
    if (busy && (!change.newValue || change.newValue.runId !== current)) location.reload();
    else run();
  });
  chrome.runtime.onMessage.addListener((m, _, reply) => { if (m.type === 'ds.ping') reply(true); });
  run();
})();
