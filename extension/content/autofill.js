// Runs in every frame. Exposes scan(), options() and fill() to the service worker via executeScript.
(() => {
  if (globalThis.__bidAssist) return;
  const SKIP_TYPES = new Set(['hidden', 'submit', 'button', 'image', 'reset', 'password', 'search']);
  let scanned = []; // index -> { type, els, control? }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clean = (s) => (s || '').replace(/\s+/g, ' ').replace(/[*✱]/g, '').trim();
  const norm = (s) => clean(s).toLowerCase().replace(/[^a-z0-9+]+/g, ' ').trim();
  const send = (m) => chrome.runtime.sendMessage(m).catch(() => null);

  function visible(el) {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  }
  // Inputs a widget keeps out of sight for its own use, e.g. the "required" input React Select puts next to
  // each dropdown on Greenhouse. They are not questions.
  const helper = (el) => el.getAttribute('aria-hidden') === 'true' || (el.tabIndex < 0 && getComputedStyle(el).opacity === '0');

  // A label's own words: without the control inside it (a <select> inside its label would add every option)
  // and without status messages. A child marked as the label text wins.
  function labelText(lab, el) {
    const named = [...lab.querySelectorAll('[class*="label" i], [class*="question" i]')].find((n) => !n.contains(el) && clean(n.textContent));
    if (named) return named.textContent;
    const copy = lab.cloneNode(true);
    copy.querySelectorAll('select, option, input, textarea, button, [role="listbox"], [role="option"], [aria-live], [class*="error" i], [class*="hint" i], [class*="loading" i], [class*="dropdown" i], [class*="result" i]').forEach((n) => n.remove());
    return copy.textContent;
  }

  function labelOf(el) {
    const byId = (ids) => ids.split(/\s+/).map((id) => document.getElementById(id)).filter(Boolean).map((n) => n.textContent).join(' ');
    let text = '';
    if (el.getAttribute('aria-labelledby')) text = byId(el.getAttribute('aria-labelledby'));
    if (!clean(text) && el.id) {
      const lab = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (lab) text = labelText(lab, el);
    }
    if (!clean(text) && el.closest('label')) text = labelText(el.closest('label'), el);
    if (!clean(text)) text = el.getAttribute('aria-label') || '';
    if (!clean(text)) {
      // Nearest ancestor that carries a label-like element for this single control.
      let node = el.parentElement;
      for (let i = 0; i < 4 && node && !clean(text); i++, node = node.parentElement) {
        if (node.querySelectorAll('input:not([type=hidden]), textarea, select').length > 1) break;
        const lab = node.querySelector('label, legend, [class*="label" i], [class*="question" i]');
        if (lab && !lab.contains(el)) text = labelText(lab, el);
      }
    }
    if (!clean(text)) text = el.placeholder || el.getAttribute('title') || '';
    return clean(text).slice(0, 300);
  }

  function optionLabel(el) {
    const lab = (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)) || el.closest('label');
    const text = clean(lab ? lab.textContent : '');
    return text || clean(el.getAttribute('aria-label')) || (el.value && el.value !== 'on' ? clean(el.value) : '');
  }

  // Question text for a radio/checkbox/button group: its fieldset legend, else container text minus the options.
  function groupLabel(els, optionTexts) {
    const fs = els[0].closest('fieldset, [role="radiogroup"], [role="group"]');
    if (fs) {
      const legend = fs.querySelector('legend');
      const named = legend ? legend.textContent : fs.getAttribute('aria-label') ||
        (fs.getAttribute('aria-labelledby') && (document.getElementById(fs.getAttribute('aria-labelledby')) || {}).textContent);
      if (clean(named)) return clean(named).slice(0, 300);
    }
    let node = els[0].parentElement;
    while (node && !els.every((e) => node.contains(e))) node = node.parentElement;
    for (let i = 0; i < 4 && node; i++, node = node.parentElement) {
      // A container that also holds another question would merge two questions into one label.
      if ([...node.querySelectorAll('input:not([type=hidden]), textarea, select')].some((c) => !els.includes(c) && !c.closest('[role="group"]')?.contains(els[0]))) break;
      const lab = [...node.querySelectorAll('label, legend, [class*="label" i], [class*="question" i]')]
        .find((n) => !els.some((e) => n.contains(e)) && clean(n.textContent) && !optionTexts.includes(clean(n.textContent)));
      if (lab) return clean(lab.textContent).slice(0, 300);
      let text = clean(node.textContent);
      for (const o of optionTexts) text = text.replace(o, ' ');
      text = clean(text);
      if (text.length > 2) return text.slice(0, 300);
    }
    return '';
  }
  const required = (el, label) => el.required || el.getAttribute('aria-required') === 'true' || /\*|\(required\)/i.test(label || '');

  // ---- real clicks and typing ---------------------------------------------------
  // Custom dropdowns (React Select on Greenhouse, Ashby's Yes/No buttons...) ignore clicks and typing made by a
  // script. These go through the browser instead (the service worker uses Chrome's debugger), as if made by hand.
  let realOk = true;
  async function realReady() {
    if (!realOk) return false;
    if (!(await send({ type: 'real.attach' }))) realOk = false;
    return realOk;
  }
  // Clicks the middle of `el` (or the left end with `left`), if nothing covers it there.
  async function realClick(el, { left = false } = {}) {
    if (!(await realReady())) return false;
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    await sleep(200);
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    const x = left ? r.left + Math.min(10, r.width / 2) : r.left + r.width / 2, y = r.top + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    if (!hit || !(el.contains(hit) || hit.contains(el) || (el.closest('label') && el.closest('label').contains(hit)))) return false;
    return !!(await send({ type: 'real.click', x, y }));
  }
  const realKey = (key) => send({ type: 'real.key', key });
  const realType = (text) => send({ type: 'real.type', text });

  // ---- scanning -------------------------------------------------------------------
  // Choices shown as buttons (Ashby's Yes/No) or as elements with role="radio" instead of inputs.
  function buttonGroups() {
    const byParent = new Map();
    for (const b of document.querySelectorAll('button[aria-pressed], [role="radio"]:not(input)')) {
      if (!visible(b)) continue;
      const box = b.parentElement;
      if (!byParent.has(box)) byParent.set(box, []);
      byParent.get(box).push(b);
    }
    return [...byParent.entries()].filter(([, els]) => els.length >= 2 && els.length <= 12 && els.every((b) => clean(b.textContent).length && clean(b.textContent).length < 80));
  }

  function scan() {
    scanned = [];
    const fields = [];
    const groups = new Map();
    const add = (field, els, extra = {}) => {
      scanned.push({ type: field.type, els, ...extra });
      fields.push({ idx: scanned.length - 1, ...field });
    };
    const buttonBoxes = buttonGroups();
    for (const [box, els] of buttonBoxes) {
      const options = els.map((b) => clean(b.textContent));
      const label = groupLabel(els, options);
      add({ type: 'buttons', label, options, name: '', required: required(box, label),
            filled: els.some((b) => b.getAttribute('aria-pressed') === 'true' || b.getAttribute('aria-checked') === 'true') }, els);
    }
    const inButtons = (el) => buttonBoxes.some(([box]) => box.contains(el));
    for (const el of document.querySelectorAll('input, textarea, select')) {
      const type = (el.getAttribute('type') || el.tagName).toLowerCase();
      if (SKIP_TYPES.has(type) || el.disabled || el.readOnly || inButtons(el)) continue;
      if (type === 'file') {
        add({ type: 'file', label: labelOf(el) || clean(el.closest('div, section')?.textContent).slice(0, 120), name: el.name || el.id || '' }, [el]);
        continue;
      }
      if (type === 'radio' || type === 'checkbox') {
        if (!visible(el) && !visible(el.parentElement || el)) continue;
        // "skills[0]", "skills[1]"... are one question.
        const key = type + ':' + ((el.name || '').replace(/\[\d*\]$/, '') || el.id || Math.random());
        if (!groups.has(key)) groups.set(key, { type, els: [] });
        groups.get(key).els.push(el);
        continue;
      }
      if (!visible(el) || helper(el)) continue;
      const label = labelOf(el);
      const base = { label, name: el.name || el.id || '', autocomplete: el.autocomplete || '', inputType: type, filled: !!el.value, required: required(el, label) };
      if (el.tagName === 'SELECT') {
        const options = [...el.options].filter((o) => o.value !== '' && !o.disabled).map((o) => clean(o.textContent)).filter((t) => !/^(select|choose|please select)\b/i.test(t) && !/^-+.*-+$/.test(t));
        add({ ...base, type: 'select', options, filled: el.selectedIndex > 0 && el.value !== '' }, [el]);
      } else if (el.getAttribute('role') === 'combobox' || el.getAttribute('aria-autocomplete') || /^(listbox|true)$/.test(el.getAttribute('aria-haspopup') || '')) {
        add({ ...base, type: 'combobox', options: [], filled: !!el.value || !!shownValue(el) }, [el]);
      } else {
        // An input with a suggestion list (<datalist>) offers those choices.
        const listed = el.list ? [...el.list.options].map((o) => clean(o.value || o.textContent)).filter(Boolean) : [];
        add({ ...base, type: el.tagName === 'TEXTAREA' ? 'textarea' : 'text', ...(listed.length ? { options: listed } : {}) }, [el]);
      }
    }
    // Dropdowns that are not inputs at all: a button or element that opens a list (Workday and others).
    for (const el of document.querySelectorAll('button[aria-haspopup="listbox"], [role="combobox"]:not(input):not(select)')) {
      if (!visible(el) || el.querySelector('input, select') || el.closest('[role="listbox"]')) continue;
      const label = labelOf(el);
      add({ type: 'combobox', label, name: el.id || '', inputType: 'button', options: [], required: required(el, label),
            filled: !!clean(el.textContent) && !/^(select|choose)/i.test(clean(el.textContent)) }, [el]);
    }
    // Lone checkboxes that each have their own name but sit together under one question (a fieldset or group
    // with its own question text) are that question's choices. Long labels are separate consents and stay apart.
    const lone = new Map();
    for (const [key, g] of groups) {
      if (g.type !== 'checkbox' || g.els.length !== 1) continue;
      const box = g.els[0].closest('fieldset, [role="group"]') || g.els[0].closest('[class*="checkbox-group" i]:not([class*="option" i])');
      // The question: a legend or ARIA name, else a heading or label in the box that is not one of the options
      // (Ashby puts a <label class="...question-title"> at the top of the fieldset).
      const asks = box && clean(box.querySelector('legend')?.textContent || box.getAttribute('aria-label') ||
        (box.getAttribute('aria-labelledby') && document.getElementById(box.getAttribute('aria-labelledby'))?.textContent) ||
        [...box.querySelectorAll('label, [class*="question" i], [class*="title" i], h2, h3, h4, h5, p')]
          .find((n) => !n.querySelector('input') && !(n.htmlFor && document.getElementById(n.htmlFor)?.type === 'checkbox') &&
            !n.closest('[class*="option" i]') && clean(n.textContent))?.textContent);
      if (!asks || optionLabel(g.els[0]).length > 80) continue;
      if (!lone.has(box)) lone.set(box, []);
      lone.get(box).push(key);
    }
    for (const keys of lone.values()) {
      if (keys.length < 2) continue;
      groups.get(keys[0]).els = keys.flatMap((k) => groups.get(k).els);
      keys.slice(1).forEach((k) => groups.delete(k));
    }
    for (const g of groups.values()) {
      const options = g.els.map(optionLabel);
      if (g.type === 'checkbox' && g.els.length === 1) {
        const label = options[0] || labelOf(g.els[0]);
        add({ type: 'checkbox', label, name: g.els[0].name || '', filled: g.els[0].checked, required: required(g.els[0], label) }, g.els);
      } else {
        const label = groupLabel(g.els, options);
        add({ type: g.type === 'radio' ? 'radio' : 'checkbox-group', label, options, required: g.els.some((e) => e.required) || /\*|\(required\)/i.test(label),
              name: g.els[0].name || '', filled: g.els.some((e) => e.checked) }, g.els);
      }
    }
    return fields;
  }

  // ---- dropdowns that open a list --------------------------------------------------
  // The visible box of a custom dropdown (what a person clicks), for its inner input.
  function controlOf(el) {
    if (el.tagName !== 'INPUT') return el;
    for (let n = el.parentElement, i = 0; n && i < 5; n = n.parentElement, i++) {
      if (/(^|[\s_-])(control|select__control|trigger|field|wrapper)/i.test(n.className || '') && visible(n) && n.getBoundingClientRect().height < 120) return n;
    }
    return el;
  }
  function shownValue(el) {
    const shell = el.closest('[class*="select" i], [class*="combobox" i], [class*="dropdown" i]');
    const shown = shell && shell.querySelector('[class*="single-value" i], [class*="singleValue"], [class*="multi-value" i], [class*="multiValue"]');
    return clean(shown ? shown.textContent : el.tagName === 'INPUT' ? '' : el.textContent);
  }
  const EMPTY = /^(no (options|results|matches)|loading|searching|type to search|start typing|nothing found)/i;
  function optionEls(el) {
    const id = el.getAttribute('aria-controls') || el.getAttribute('aria-owns');
    const list = id && document.getElementById(id);
    const opts = list ? [...list.querySelectorAll('[role="option"]')] : [...document.querySelectorAll('[role="option"], [class*="option" i][id*="option" i]')].filter(visible);
    return opts.filter((o) => clean(o.textContent) && !EMPTY.test(clean(o.textContent)) && o.getAttribute('aria-disabled') !== 'true');
  }
  const isOpen = (el) => el.getAttribute('aria-expanded') === 'true' || optionEls(el).length > 0;
  async function openList(el) {
    if (isOpen(el)) return true;
    if (!(await realClick(controlOf(el)))) {
      // Without real clicks: the events most dropdowns open on.
      el.focus();
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, bubbles: true, cancelable: true }));
    }
    for (let i = 0; i < 8 && !isOpen(el); i++) await sleep(120);
    return isOpen(el);
  }
  async function closeList(el) {
    if (realOk) await realKey('Escape');
    else el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
    await sleep(120);
    if (document.activeElement === el) el.blur();
  }
  // Choices of a dropdown that lists them only when open. A search box that lists places or schools only after
  // typing has none until then: { search: true }.
  async function options(idx) {
    const item = scanned[idx];
    if (!item || item.type !== 'combobox') return { options: [] };
    const el = item.els[0];
    await openList(el);
    let found = [];
    for (let i = 0; i < 6 && !found.length; i++) { found = optionEls(el).map((o) => clean(o.textContent)); if (!found.length) await sleep(150); }
    await closeList(el);
    return { options: [...new Set(found)].slice(0, 200), search: !found.length };
  }

  // The choice that best fits `want`: the same text, then the same words, then words that are nearly the same
  // (a misspelled "Delware" still finds "Delaware"). Null when nothing fits well.
  function lev(a, b) {
    const d = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      let prev = d[0]; d[0] = i;
      for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = t; }
    }
    return d[b.length];
  }
  const near = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && lev(a, b) <= (Math.min(a.length, b.length) >= 7 ? 2 : 1));
  function bestChoice(texts, want) {
    const w = norm(want);
    if (!w) return -1;
    let i = texts.findIndex((t) => norm(t) === w);
    if (i >= 0) return i;
    i = texts.findIndex((t) => norm(t).startsWith(w + ' ') || w.startsWith(norm(t) + ' '));
    if (i >= 0) return i;
    const wt = w.split(' ');
    let best = -1, top = 0;
    texts.forEach((t, k) => {
      const tt = norm(t).split(' ');
      const hit = wt.filter((x) => tt.some((y) => near(x, y))).length / wt.length;
      const extra = tt.filter((y) => !wt.some((x) => near(x, y))).length / Math.max(tt.length, 1);
      const score = hit - extra * 0.3;
      if (score > top) { top = score; best = k; }
    });
    return top >= 0.6 ? best : -1;
  }

  async function pickOption(el, want) {
    const opts = optionEls(el);
    const k = bestChoice(opts.map((o) => o.textContent), want);
    if (k < 0) return false;
    const opt = opts[k];
    opt.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    await sleep(80);
    if (!(await realClick(opt))) {
      opt.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      opt.click();
    }
    await sleep(250);
    return true;
  }

  // value: one choice, or a list for a dropdown that takes several. search: text to type first (place names).
  async function fillCombobox(el, value, search) {
    const wants = Array.isArray(value) ? value : [value];
    let done = 0;
    for (const want of wants) {
      if (!(await openList(el)) && !search) { await closeList(el); continue; }
      if (search) {
        if (!(document.activeElement === el && realOk ? await realType(search) : false)) {
          if (el.tagName === 'INPUT') setValue(el, search);
        }
        for (let i = 0; i < 60 && !optionEls(el).length; i++) await sleep(170); // suggestions come from the site's server
        await sleep(300);
      }
      if (await pickOption(el, String(want))) done++;
      else await closeList(el);
    }
    return done > 0;
  }

  // ---- filling ------------------------------------------------------------------------
  // Set a value the way React/Vue controlled inputs expect.
  function setValue(el, value) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
  }

  // Some forms cap a field (maxlength, or their own script trims the value) and silently cut a long link,
  // e.g. "https://www.linkedin.com/in/andrew-k-622545313/" became "https://www.linkedin.com/in/andrew-k".
  // A link still works without "https://", "www." and the last "/", so that short form is tried before giving up.
  const isUrl = (v) => /^(https?:\/\/|www\.)\S+$/i.test(v);
  const shortUrl = (v) => v.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '');
  async function fillText(el, value) {
    const max = el.maxLength > 0 ? el.maxLength : Infinity;
    const tries = [value, isUrl(value) ? shortUrl(value) : null].filter((v, i, a) => v && v.length <= max && a.indexOf(v) === i);
    for (const v of tries) {
      setValue(el, v);
      await sleep(60); // let the page's own script react
      // Only a shortened copy counts as a failure: sites may reformat a value (phone numbers, line breaks).
      const got = el.value.replace(/\r\n/g, '\n'), want = v.replace(/\r\n/g, '\n');
      if (!(got.length < want.length && want.startsWith(got))) return true;
    }
    if (tries.length || value.length > max) setValue(el, ''); // never leave a cut-off value behind
    return false;
  }

  // A checkbox or radio set by a script click; if the page did not take it, a real click on the box (or on the
  // start of its label, away from any link in the label text).
  async function setChecked(el, on) {
    if (el.checked === on) return true;
    el.click();
    await sleep(120);
    if (el.checked === on) return true;
    const target = visible(el) ? el : el.closest('label') || (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`));
    if (target && await realClick(target, { left: target !== el })) await sleep(150);
    return el.checked === on;
  }

  function attachFile(el, file) {
    const bytes = Uint8Array.from(atob(file.b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], file.filename, { type: file.mime }));
    el.files = dt.files;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return el.files.length === 1;
  }

  const pickIndex = (texts, want) => bestChoice(texts, want);

  // values: { idx: { value, search? } | { file: {filename, mime, b64} } }. Returns the idx list actually filled.
  async function fill(values) {
    const done = [];
    for (const [idx, v] of Object.entries(values)) {
      const item = scanned[idx];
      if (!item || !item.els[0].isConnected) continue;
      const el = item.els[0];
      let ok = false;
      try {
        if (v.file) ok = attachFile(el, v.file);
        else if (item.type === 'text' || item.type === 'textarea') ok = await fillText(el, String(v.value));
        else if (item.type === 'select') {
          const opts = [...el.options];
          const k = pickIndex(opts.map((o) => o.textContent), String(v.value));
          if (k >= 0) { setValue(el, opts[k].value); ok = true; }
        } else if (item.type === 'checkbox-group') {
          for (const want of Array.isArray(v.value) ? v.value : [v.value]) {
            const k = pickIndex(item.els.map(optionLabel), want);
            if (k >= 0 && await setChecked(item.els[k], true)) ok = true;
          }
        } else if (item.type === 'radio') {
          const k = pickIndex(item.els.map(optionLabel), String(v.value));
          if (k >= 0) ok = await setChecked(item.els[k], true);
        } else if (item.type === 'checkbox') ok = await setChecked(el, true);
        else if (item.type === 'buttons') {
          const k = pickIndex(item.els.map((b) => b.textContent), String(v.value));
          if (k >= 0) {
            const b = item.els[k];
            const on = () => b.getAttribute('aria-pressed') === 'true' || b.getAttribute('aria-checked') === 'true';
            if (!on() && !(await realClick(b))) b.click();
            await sleep(150);
            ok = on() || !b.hasAttribute('aria-pressed');
          }
        } else if (item.type === 'combobox') ok = await fillCombobox(el, v.value, v.search);
      } catch (e) { ok = false; }
      if (ok) done.push(Number(idx));
    }
    return done;
  }

  globalThis.__bidAssist = { scan, fill, options };
})();
