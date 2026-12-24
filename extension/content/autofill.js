// Runs in every frame. Exposes scan() and fill() to the service worker via executeScript.
(() => {
  if (globalThis.__bidAssist) return;
  const SKIP_TYPES = new Set(['hidden', 'submit', 'button', 'image', 'reset', 'password', 'search']);
  let scanned = []; // index -> { type, els }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clean = (s) => (s || '').replace(/\s+/g, ' ').replace(/[*✱]/g, '').trim();

  function visible(el) {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  }

  function labelOf(el) {
    const byId = (ids) => ids.split(/\s+/).map((id) => document.getElementById(id)).filter(Boolean).map((n) => n.textContent).join(' ');
    let text = '';
    if (el.getAttribute('aria-labelledby')) text = byId(el.getAttribute('aria-labelledby'));
    if (!clean(text) && el.id) {
      const lab = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (lab) text = lab.textContent;
    }
    if (!clean(text) && el.closest('label')) text = el.closest('label').textContent;
    if (!clean(text)) text = el.getAttribute('aria-label') || '';
    if (!clean(text)) {
      // Nearest ancestor that carries a label-like element for this single control.
      let node = el.parentElement;
      for (let i = 0; i < 4 && node && !clean(text); i++, node = node.parentElement) {
        if (node.querySelectorAll('input:not([type=hidden]), textarea, select').length > 1) break;
        const lab = node.querySelector('label, legend, [class*="label" i], [class*="question" i]');
        if (lab && !lab.contains(el)) text = lab.textContent;
      }
    }
    if (!clean(text)) text = el.placeholder || el.getAttribute('title') || '';
    return clean(text).slice(0, 300);
  }

  function optionLabel(el) {
    const lab = (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)) || el.closest('label');
    return clean(lab ? lab.textContent : el.value);
  }

  // Question text for a radio/checkbox group: container text minus the option labels.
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
      if ([...node.querySelectorAll('input:not([type=hidden]), textarea, select')].some((c) => !els.includes(c))) break;
      let text = clean(node.textContent);
      for (const o of optionTexts) text = text.replace(o, ' ');
      text = clean(text);
      if (text.length > 2) return text.slice(0, 300);
    }
    return '';
  }

  function scan() {
    scanned = [];
    const fields = [];
    const groups = new Map();
    const add = (field, els) => {
      scanned.push({ type: field.type, els });
      fields.push({ idx: scanned.length - 1, ...field });
    };
    for (const el of document.querySelectorAll('input, textarea, select')) {
      const type = (el.getAttribute('type') || el.tagName).toLowerCase();
      if (SKIP_TYPES.has(type) || el.disabled || el.readOnly) continue;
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
      if (!visible(el)) continue;
      const base = { label: labelOf(el), name: el.name || el.id || '', autocomplete: el.autocomplete || '', inputType: type, filled: !!el.value };
      if (el.tagName === 'SELECT') {
        const options = [...el.options].filter((o) => o.value !== '' && !o.disabled).map((o) => clean(o.textContent));
        add({ ...base, type: 'select', options, filled: el.selectedIndex > 0 && el.value !== '' }, [el]);
      } else if (el.getAttribute('role') === 'combobox' || el.getAttribute('aria-autocomplete') || el.getAttribute('aria-haspopup') === 'listbox') {
        const shown = el.closest('[class*="select" i]')?.querySelector('[class*="single-value" i], [class*="singleValue"]');
        add({ ...base, type: 'combobox', options: [], filled: !!el.value || !!shown }, [el]);
      } else {
        // An input with a suggestion list (<datalist>) offers those choices.
        const listed = el.list ? [...el.list.options].map((o) => clean(o.value || o.textContent)).filter(Boolean) : [];
        add({ ...base, type: el.tagName === 'TEXTAREA' ? 'textarea' : 'text', ...(listed.length ? { options: listed } : {}) }, [el]);
      }
    }
    // Lone checkboxes that each have their own name but sit together under one question (a fieldset or group
    // with its own question text) are that question's choices. Long labels are separate consents and stay apart.
    const lone = new Map();
    for (const [key, g] of groups) {
      if (g.type !== 'checkbox' || g.els.length !== 1) continue;
      const box = g.els[0].closest('fieldset, [role="group"]');
      const asks = box && clean(box.querySelector('legend')?.textContent || box.getAttribute('aria-label') ||
        (box.getAttribute('aria-labelledby') && document.getElementById(box.getAttribute('aria-labelledby'))?.textContent));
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
        add({ type: 'checkbox', label: options[0] || labelOf(g.els[0]), name: g.els[0].name || '', filled: g.els[0].checked }, g.els);
      } else {
        add({ type: g.type === 'radio' ? 'radio' : 'checkbox-group', label: groupLabel(g.els, options), options,
              name: g.els[0].name || '', filled: g.els.some((e) => e.checked) }, g.els);
      }
    }
    return fields;
  }

  // Set a value the way React/Vue controlled inputs expect.
  function setValue(el, value) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
  }

  const same = (a, b) => clean(a).toLowerCase() === clean(b).toLowerCase();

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

  async function fillCombobox(el, value) {
    el.focus();
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    setValue(el, value);
    for (let i = 0; i < 12; i++) {
      await sleep(150);
      const options = [...document.querySelectorAll('[role="option"], [class*="option" i][id*="option" i]')].filter(visible);
      const hit = options.find((o) => same(o.textContent, value)) ||
        options.find((o) => clean(o.textContent).toLowerCase().startsWith(value.toLowerCase())) ||
        (i > 6 && options.length === 1 ? options[0] : null);
      if (hit) {
        hit.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        hit.click();
        return true;
      }
    }
    return false;
  }

  // The choices of a dropdown that shows them only when opened (React Select and similar). Search boxes that
  // fetch suggestions as you type have none until then and are typed into instead.
  const EMPTY = /^(no (options|results|matches)|loading|searching|type to search)/i;
  function listOf(el) {
    const id = el.getAttribute('aria-controls') || el.getAttribute('aria-owns');
    const list = id && document.getElementById(id);
    const opts = list ? [...list.querySelectorAll('[role="option"]')] : [...document.querySelectorAll('[role="option"], [class*="option" i][id*="option" i]')].filter(visible);
    return opts.map((o) => clean(o.textContent)).filter((t) => t && !EMPTY.test(t));
  }
  async function options(idx) {
    const item = scanned[idx];
    if (!item || item.type !== 'combobox') return [];
    const el = item.els[0];
    const key = (k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true, cancelable: true }));
    el.focus();
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    let found = [];
    for (let i = 0; i < 10 && !found.length; i++) {
      if (i === 3) key('ArrowDown');
      await sleep(120);
      found = listOf(el);
    }
    key('Escape');
    el.blur();
    return [...new Set(found)].slice(0, 200);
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

  // values: { idx: { value } | { file: {filename, mime, b64} } }. Returns the idx list actually filled.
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
          const opt = [...el.options].find((o) => same(o.textContent, v.value));
          if (opt) { setValue(el, opt.value); ok = true; }
        } else if (item.type === 'checkbox-group') {
          for (const want of Array.isArray(v.value) ? v.value : [v.value]) {
            const box = item.els.find((e) => same(optionLabel(e), want));
            if (box) { if (!box.checked) box.click(); ok = true; }
          }
        } else if (item.type === 'radio') {
          const target = item.els.find((e) => same(optionLabel(e), v.value));
          if (target) { if (!target.checked) target.click(); ok = true; }
        } else if (item.type === 'checkbox') { if (!el.checked) el.click(); ok = true; }
        else if (item.type === 'combobox') ok = await fillCombobox(el, v.value);
      } catch (e) { ok = false; }
      if (ok) done.push(Number(idx));
    }
    return done;
  }

  globalThis.__bidAssist = { scan, fill, options };
})();
