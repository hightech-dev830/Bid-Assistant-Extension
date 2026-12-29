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
  // Choices with no question of their own ("Please check one of the boxes below"), as on the US self-identification
  // forms: what they are about shows in the choices or the field name.
  function groupQuestion(els, options) {
    const label = groupLabel(els, options);
    if (label && !/^(please )?(check|select|choose|tick|mark) (one|all|any)\b/i.test(label)) return label;
    const about = `${options.join(' ')} ${els[0].name || ''}`;
    return /disabilit/i.test(about) ? 'Disability status' : /veteran/i.test(about) ? 'Veteran status' : label;
  }
  const required = (el, label) => el.required || el.getAttribute('aria-required') === 'true' || /\*|\(required\)/i.test(label || '');

  // The part of the page that holds one question: the nearest ancestor with no other question's control in it.
  function questionBox(els) {
    let box = null;
    for (let node = els[0].parentElement, i = 0; node && node !== document.body && i < 6; node = node.parentElement, i++) {
      const other = [...node.querySelectorAll('input, textarea, select')].some((c) => !els.includes(c) && !els.some((e) => e.contains(c)) &&
        !SKIP_TYPES.has((c.getAttribute('type') || '').toLowerCase()) && !helper(c) && (c.type === 'file' || visible(c)));
      if (other) break;
      box = node;
    }
    return box;
  }
  // Required as the page shows it: Ashby puts a "_required_" class on the question title, Greenhouse a "*" or
  // aria-required on the group, others a trailing "*". Labels lose the "*" when cleaned, so the page is read again.
  function requiredMark(els) {
    const box = questionBox(els);
    if (!box) return false;
    if (box.matches('[aria-required="true"]') || box.querySelector('[aria-required="true"]:not([aria-hidden="true"])')) return true;
    return [...box.querySelectorAll('label, legend, [class*="label" i], [class*="question" i], [class*="title" i]')].some((n) =>
      /(^|[\s_-])required\b|_required_/i.test(String(n.className)) || n.querySelector('[class*="required" i], abbr[title*="required" i]') ||
      /[*✱]\s*$/.test((n.textContent || '').trim()));
  }
  const ERROR_TEXT = /required|missing|please (enter|select|choose|complete|fill|provide|upload|answer|add)|invalid|can['’]?t be (blank|empty)|must (be|have|include)|is not (a )?valid|too (short|long)|needs? (an )?answer/i;
  // A field the page marks as wrong (after a Submit): aria-invalid, or an error message in its question box.
  function invalidOf(els) {
    if (els.some((e) => e.getAttribute('aria-invalid') === 'true')) return true;
    const box = questionBox(els);
    if (box && (box.matches('.has-error') || box.querySelector('.has-error'))) return true; // Bootstrap forms (JazzHR)
    return !!box && [...box.querySelectorAll('[class*="error" i], [role="alert"], [class*="invalid" i]')]
      .some((n) => visible(n) && (n.textContent || '').length < 200 && ERROR_TEXT.test(n.textContent || ''));
  }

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
  // `submit`: only the Submit step may click a submit button; the service worker refuses it otherwise.
  async function realClick(el, { left = false, submit = false } = {}) {
    if (!(await realReady())) return false;
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    await sleep(200);
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    const x = left ? r.left + Math.min(10, r.width / 2) : r.left + r.width / 2, y = r.top + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    const lab = el.closest('label') || (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`));
    if (!hit || !(el === hit || el.contains(hit) || (lab && lab.contains(hit)))) return false;
    const mark = Math.random().toString(36).slice(2);
    el.setAttribute('data-bid-click', mark); // the service worker checks the point is still on this element
    try { return !!(await send({ type: 'real.click', x, y, mark, submit })); } finally { el.removeAttribute('data-bid-click'); }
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
      fields.push({ idx: scanned.length - 1, ...field, required: !!field.required || requiredMark(els), invalid: invalidOf(els) });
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
        // Greenhouse names the upload on its group ("Resume/CV") and labels the input with its button ("Attach").
        const group = el.closest('[role="group"][aria-labelledby], [role="group"][aria-label], fieldset');
        const groupName = group && clean(group.getAttribute('aria-label') || (group.getAttribute('aria-labelledby') || '').split(/\s+/)
          .map((i) => document.getElementById(i)?.textContent || '').join(' ') || group.querySelector('legend')?.textContent);
        let label = labelOf(el);
        if (!label || /^(attach|upload|upload (a )?file|choose (a )?file|browse|select (a )?file|drop files?( here)?|add file)$/i.test(label)) label = groupName || label;
        const box = questionBox([el]);
        // A file already attached shows its name next to the button (the input itself is often emptied).
        const shownFile = /[\w)\]-]\.(pdf|docx?|rtf|txt|odt)\b/i.test(clean(box ? box.innerText : ''));
        add({ type: 'file', label: label || clean(el.closest('div, section')?.textContent).slice(0, 120), name: el.name || el.id || '',
              filled: el.files.length > 0 || shownFile }, [el]);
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
      // Workday's searchable list (a search box with chosen items shown as pills next to it): a dropdown that is
      // filled when it shows a pill, whatever the search box holds. Filled by workday.js (search, then pick).
      const wdBox = el.closest('[data-automation-id="multiSelectContainer"], [data-automation-id="multiselectInputContainer"]');
      if (wdBox) {
        const box = wdBox.closest('[data-automation-id^="formField"]') || wdBox.parentElement || wdBox;
        const label = labelOf(el) || clean(box.querySelector('label, legend')?.textContent);
        add({ type: 'combobox', label, name: el.id || '', inputType: 'search', options: [], required: required(el, label),
              filled: !!box.querySelector('[data-automation-id="selectedItem"], [data-automation-id="selectedItemList"] li') }, [el], { wdPrompt: true });
        continue;
      }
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
        const label = groupQuestion(g.els, options);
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
  // The choice a custom dropdown shows next to its input. Searched from the input's parents: the input itself may
  // carry a "select" class (Greenhouse's "select__input"), which stopped the search before the value was reached.
  const VALUE_SEL = '[class*="single-value" i], [class*="singleValue"], [class*="multi-value" i], [class*="multiValue"]';
  function shownValue(el) {
    for (let n = el.parentElement, i = 0; n && i < 5; n = n.parentElement, i++) {
      const shown = n.querySelector(VALUE_SEL);
      if (shown) return clean(shown.textContent) || (shown.querySelector('[class*="flag" i]') ? 'flag' : '');
      if (n.querySelectorAll('input:not([type=hidden]), select, textarea').length > 2) break; // reached the next question
    }
    return el.tagName === 'INPUT' ? '' : clean(el.textContent);
  }
  const EMPTY = /^(no (options|results|matches)|loading|searching|type to search|start typing|nothing found)/i;
  // A choice already made in another field, shown as a pill: Workday marks its pills role="option" too
  // ("United States of America (+1)" under Country Phone Code). Not a choice of the list being read.
  const picked = (o) => !!o.closest('[data-automation-id="selectedItemList"], [data-automation-id="selectedItem"], [class*="multi-value" i], [class*="multiValue"]');
  function optionEls(el) {
    const id = el.getAttribute('aria-controls') || el.getAttribute('aria-owns');
    const list = id && document.getElementById(id);
    const opts = list ? [...list.querySelectorAll('[role="option"]')] : [...document.querySelectorAll('[role="option"], [class*="option" i][id*="option" i]')].filter((o) => visible(o) && !picked(o));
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
    if (item.wdPrompt) return { options: [], search: true }; // choices come from searching (workday.js)
    const el = item.els[0];
    if (optionEls(el).length && el.getAttribute('aria-expanded') !== 'true') await closeList(el); // a list another field left open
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
    // Checked before the events: a site may read the file and empty its box at once, so the same file can be
    // picked again (Workday does). The file was attached all the same.
    const attached = el.files.length === 1;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return attached;
  }

  // Some forms (JazzHR) show only small links, "Attach resume or Paste resume", and keep the file box hidden, or
  // add it only after the link is pressed. Presses each such link once, so the box is there to scan and fill and
  // the attached file's name shows. The computer's own file window is kept from opening.
  const pressed = new WeakSet();
  async function openUploads() {
    if (controls().length < 3) return 0;
    const links = [...document.querySelectorAll('a, button, [role="button"]')].filter((b) => {
      const t = textOf(b);
      if (pressed.has(b) || t.length > 40 || !/^(attach|upload|add|choose|select|browse)\b.*\b(resume|résumé|cv|cover letter)\b/i.test(t)) return false;
      if (/dropbox|google|drive|linkedin|indeed|paste|autofill/i.test(t) || !visible(b) || !staysHere(b) || b.type === 'submit' && b.closest('form') && b.hasAttribute('type')) return false;
      // The nearest part of the page with a file box: when that box is already on show there is nothing to open.
      for (let n = b.parentElement, i = 0; n && n !== document.body && i < 4; n = n.parentElement, i++) {
        const file = n.querySelector('input[type="file"]');
        if (file) return !visible(file) && !file.files.length;
      }
      return true;
    });
    const noWindow = (e) => { if (e.target.matches && e.target.matches('input[type="file"]')) e.preventDefault(); };
    document.addEventListener('click', noWindow, true);
    try {
      for (const b of links) { pressed.add(b); b.click(); await sleep(300); }
    } finally { document.removeEventListener('click', noWindow, true); }
    return links.length;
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
        else if (item.wdPrompt && globalThis.__bidWorkday) ok = await globalThis.__bidWorkday.prompt(el, Array.isArray(v.value) ? v.value[0] : String(v.value));
        // Workday's "Select One" buttons: picked and checked by workday.js (the button must show the choice).
        else if (item.type === 'combobox' && globalThis.__bidWorkday && el.matches('button[aria-haspopup="listbox"]')) ok = await globalThis.__bidWorkday.select(el, v.value, v.label || labelOf(el));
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

  // ---- the application as a whole: open it, read its state, submit it ------------------
  const SUCCESS = /\b(application|submission) (was|has been|is) (successfully )?(submitted|received|sent|complete)|successfully submitted|thank you for (applying|your application|submitting)|thanks for (applying|your application)|we['’]?ve received your application|we have received your application|application (received|complete)\b/i;
  const CODE = /security code|verification code|one[- ]time (code|password|passcode)|enter (the|your) (\d+[- ]character |\d+[- ]digit )?code|confirmation code|verify your email|we (sent|emailed) (you )?(a|an|the) .{0,30}code/i;
  const controls = () => [...document.querySelectorAll('input, textarea, select')].filter((el) =>
    !SKIP_TYPES.has((el.getAttribute('type') || el.tagName).toLowerCase()) && !helper(el) && !el.disabled && (visible(el) || el.type === 'file'));
  const textOf = (b) => clean(b.innerText || b.value || b.getAttribute('aria-label') || '');
  // A link that acts on this page instead of leading to another one.
  const staysHere = (b) => b.tagName !== 'A' || /^(#.*|javascript:.*|)$/i.test((b.getAttribute('href') || '').trim());
  function submitButton() {
    // JazzHR's Submit is a link: <a href="#" class="btn">Submit Application</a>.
    const cands = [...document.querySelectorAll('button, input[type="submit"], [role="button"], a')].filter((b) => staysHere(b) && visible(b));
    return cands.find((b) => /^(submit( (your |my |the )?application)?|send( (my|your))? application|submit and apply|complete( (my|your))? application|finish application)$/i.test(textOf(b)))
      || cands.find((b) => b.type === 'submit' && b.closest('form') && /submit|send|apply/i.test(textOf(b)) && !/linkedin|indeed|google|autofill/i.test(textOf(b)));
  }
  // An application form by its fields: name, email, and a resume upload or phone. It may sit next to or under the
  // job description, with no Apply button and a Submit this script does not recognize.
  function applicationForm() {
    const list = controls();
    if (list.length < 3) return false;
    const has = (re, type) => list.some((el) => el.type === type || re.test(`${labelOf(el)} ${el.name || ''} ${el.id || ''}`));
    return has(/e-?mail/i, 'email') && has(/\bname\b|first_?name|last_?name|full_?name/i) && (has(/phone|mobile/i, 'tel') || has(/resume|\bcv\b/i, 'file'));
  }
  // An "I'm not a robot" box on the form that is not ticked yet. Only a person ticks it.
  function humanBox() {
    const box = [...document.querySelectorAll('iframe')].find((f) => /recaptcha\/(api2|enterprise)\/anchor|hcaptcha\.com/.test(f.src) &&
      !/size=invisible/.test(f.src) && !f.closest('.grecaptcha-badge') && visible(f) && f.getBoundingClientRect().width > 140);
    if (!box) return null;
    const answers = [...document.querySelectorAll('textarea[name="g-recaptcha-response"], textarea[name="h-captcha-response"]')];
    return answers.some((a) => a.value) ? null : box;
  }
  function showHuman() {
    const box = humanBox();
    if (box) box.scrollIntoView({ block: 'center', behavior: 'instant' });
    return !!box;
  }
  // What this frame shows: a form, a Submit button, a success message, errors, a check for a person, work in progress.
  function status() {
    const out = { fields: controls().length, submit: !!submitButton(), application: applicationForm(), human: !!humanBox(), success: '', errors: [], invalid: 0, check: '', busy: false, url: location.href };
    if (/\/confirmation\b|\/thank[-_]?you\b|\/success\b/i.test(location.pathname)) out.success = 'Confirmation page: ' + location.pathname;
    const page = document.body ? document.body.innerText || '' : ''; // one read: most pages need no closer look
    for (const n of SUCCESS.test(page) ? document.querySelectorAll('[role="alert"], [role="status"], [class*="success" i], [class*="confirm" i], [class*="thank" i], h1, h2, h3, h4, p, div, span') : []) {
      if (out.success) break;
      if ((n.textContent || '').length > 400 || !SUCCESS.test(n.textContent || '') || !visible(n)) continue;
      const t = clean(n.innerText);
      if (t && t.length < 300 && SUCCESS.test(t)) out.success = t.slice(0, 200);
    }
    const errs = new Set();
    for (const n of document.querySelectorAll('[class*="error" i], [role="alert"], [class*="invalid" i], [aria-live]')) {
      const t = clean(n.textContent);
      if (t && t.length < 200 && ERROR_TEXT.test(t) && visible(n) && !n.querySelector('[class*="error" i]')) errs.add(t);
    }
    out.errors = [...errs].slice(0, 12);
    out.invalid = [...document.querySelectorAll('[aria-invalid="true"], .has-error')].filter((el) => visible(el) || el.type === 'file').length;
    // A person must act: a CAPTCHA challenge window, or a code sent by email.
    const big = (f, w, h) => { const r = f.getBoundingClientRect(); return r.width > w && r.height > h && visible(f); };
    if ([...document.querySelectorAll('iframe')].some((f) => (/recaptcha\/(api2|enterprise)\/bframe|hcaptcha\.com/.test(f.src) && big(f, 150, 150)) ||
        (/challenges\.cloudflare\.com/.test(f.src) && big(f, 250, 50)))) out.check = 'captcha';
    else if (controls().some((el) => el.autocomplete === 'one-time-code' || CODE.test(`${labelOf(el)} ${el.placeholder || ''} ${el.name || ''} ${el.id || ''}`)) ||
        (CODE.test(page) && [...document.querySelectorAll('h1, h2, h3, p, [role="alert"], [role="dialog"] *')].some((n) => (n.textContent || '').length < 300 && CODE.test(n.textContent || '') && visible(n)))) out.check = 'code';
    out.busy = [...document.querySelectorAll('[aria-busy="true"], [class*="spinner" i], [class*="loading" i], [class*="uploading" i], [class*="progress" i]')].some(visible) ||
      [...document.querySelectorAll('button, p, span, div')].some((n) => (n.textContent || '').length < 60 && /^\s*(autofilling|parsing|uploading|submitting|processing)\b/i.test(n.textContent || '') && visible(n));
    return out;
  }
  // Shows the application form: already here, or behind an Apply button or an Application tab (Ashby).
  async function openForm() {
    if ((controls().length >= 3 && submitButton()) || applicationForm()) return 'here';
    const BAD = /linkedin|indeed|seek|autofill|my ?greenhouse|google|dropbox|share|save|refer|sign ?in|log ?in/i;
    const score = (b) => {
      const t = textOf(b);
      if (!t || t.length > 40 || BAD.test(t)) return 0;
      if (b.matches('[role="tab"]') && /^application$/i.test(t)) return 5;
      if (/^apply for this (job|position|role)$/i.test(t)) return 4;
      if (/^(apply|apply now|apply here|apply today|start (your |my )?application|i['’]?m interested)$/i.test(t)) return 3;
      return /^application$/i.test(t) ? 2 : 0;
    };
    const best = [...document.querySelectorAll('a, button, [role="tab"], input[type="button"]')].filter((b) => visible(b) && !b.disabled)
      .map((b) => [score(b), b]).filter(([n]) => n).sort((a, b) => b[0] - a[0])[0];
    if (!best) return 'none';
    best[1].scrollIntoView({ block: 'center', behavior: 'instant' });
    await sleep(150);
    best[1].click();
    return 'clicked';
  }
  // Presses Submit with a real click (a script click is fine too, but some anti-spam checks score it lower).
  async function submitForm() {
    const b = submitButton();
    if (!b) return 'none';
    if (b.disabled || b.getAttribute('aria-disabled') === 'true') return 'disabled';
    for (let i = 0; i < 30 && locked; i++) await sleep(100); // a fill that just ended keeps the lock briefly
    b.scrollIntoView({ block: 'center', behavior: 'instant' });
    await sleep(300);
    if (!(await realClick(b, { submit: true }))) b.click();
    return 'clicked';
  }

  // Types an emailed code into the page: one code box, or a row of one-character boxes. 'entered' | 'none'.
  async function enterCode(code) {
    const isCode = (el) => el.autocomplete === 'one-time-code' || CODE.test(`${labelOf(el)} ${el.placeholder || ''} ${el.name || ''} ${el.id || ''} ${el.getAttribute('aria-label') || ''}`);
    const boxes = controls().filter((el) => el.tagName === 'INPUT' && !['checkbox', 'radio', 'file'].includes(el.type));
    const single = boxes.filter((el) => el.maxLength === 1);
    const row = single.filter((el) => el.parentElement && single.filter((x) => x.closest('form, fieldset, [role="group"], div') === el.closest('form, fieldset, [role="group"], div')).length >= 4);
    if (row.length >= Math.min(code.length, 4)) {
      for (const [i, el] of row.slice(0, code.length).entries()) {
        el.focus();
        setValue(el, code[i]);
        el.dispatchEvent(new KeyboardEvent('keyup', { key: code[i], bubbles: true }));
        await sleep(60);
      }
      return 'entered';
    }
    const el = boxes.find(isCode);
    if (!el) return 'none';
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    el.focus();
    setValue(el, code);
    await sleep(100);
    return el.value === code ? 'entered' : 'none';
  }

  // ---- reCAPTCHA v2 audio challenge ------------------------------------------------
  // Runs inside Google's reCAPTCHA iframes (anchor and bframe), reached from the top content script via
  // frames.call. Nothing here tries to bypass a CAPTCHA Google has refused (the "Try again later" screen):
  // the top script sees it and hands the step to the person.
  function captchaRole() {
    const url = location.href;
    if (/\/recaptcha\/(api2|enterprise)\/anchor/.test(url)) return 'anchor';
    if (/\/recaptcha\/(api2|enterprise)\/bframe/.test(url)) return 'bframe';
    return '';
  }
  function captchaChecked() {
    const box = document.querySelector('#recaptcha-anchor');
    return !!(box && (box.getAttribute('aria-checked') === 'true' || box.classList.contains('recaptcha-checkbox-checked')));
  }
  async function captchaClickCheckbox() {
    const box = document.querySelector('#recaptcha-anchor');
    if (!box) return 'none';
    if (captchaChecked()) return 'checked';
    box.scrollIntoView({ block: 'center', behavior: 'instant' });
    await sleep(120);
    if (!(await realClick(box))) box.click();
    for (let i = 0; i < 20; i++) { await sleep(150); if (captchaChecked()) return 'checked'; }
    return 'challenge';
  }
  function captchaBframeState() {
    if (document.querySelector('.rc-doscaptcha-header-text, .rc-doscaptcha-body-text')) return 'blocked';
    const err = document.querySelector('.rc-audiochallenge-error-message');
    if (err && visible(err)) return 'wrong';
    const audio = document.querySelector('#audio-response');
    if (audio && visible(audio)) return 'audio';
    if (document.querySelector('#recaptcha-audio-button')) return 'image';
    return 'empty';
  }
  async function captchaOpenAudio() {
    for (let i = 0; i < 20 && !document.querySelector('#recaptcha-audio-button'); i++) await sleep(150);
    const state = captchaBframeState();
    if (state === 'blocked') return 'blocked';
    if (state === 'audio') return 'audio';
    const b = document.querySelector('#recaptcha-audio-button');
    if (!b) return 'none';
    b.scrollIntoView({ block: 'center', behavior: 'instant' });
    await sleep(150);
    if (!(await realClick(b))) b.click();
    for (let i = 0; i < 30; i++) { await sleep(150); if (document.querySelector('#audio-response, .rc-doscaptcha-header-text')) break; }
    return captchaBframeState();
  }
  function captchaAudioUrl() {
    const link = document.querySelector('.rc-audiochallenge-tdownload-link');
    if (link && link.href) return link.href;
    const audio = document.querySelector('#audio-source') || document.querySelector('audio source') || document.querySelector('audio');
    const src = audio && (audio.src || audio.getAttribute('src'));
    return src && /^https?:/.test(src) ? src : '';
  }
  async function captchaEnterAnswer(text) {
    const input = document.querySelector('#audio-response');
    const verify = document.querySelector('#recaptcha-verify-button');
    if (!input || !verify) return 'none';
    input.focus();
    await fillText(input, text);
    await sleep(200);
    if (!(await realClick(verify))) verify.click();
    for (let i = 0; i < 25; i++) { await sleep(200); const s = captchaBframeState(); if (s === 'wrong' || s === 'blocked' || s === 'empty') return s; }
    return captchaBframeState();
  }

  // ---- reCAPTCHA v2 image challenge (vision AI fallback) -------------------
  function captchaImageInfo() {
    const desc = document.querySelector('.rc-imageselect-desc-no-canonical') || document.querySelector('.rc-imageselect-desc') || document.querySelector('.rc-imageselect-instructions');
    const prompt = desc ? clean(desc.innerText || desc.textContent || '') : '';
    const table = document.querySelector('table.rc-imageselect-table');
    const rows = table ? table.rows.length : 0;
    const cols = rows && table.rows[0] ? table.rows[0].cells.length : 0;
    return { prompt, rows, cols };
  }
  async function captchaClickTiles(tiles) {
    const table = document.querySelector('table.rc-imageselect-table');
    if (!table) return 0;
    const cols = table.rows[0] ? table.rows[0].cells.length : 3;
    let clicked = 0;
    for (const t of tiles) {
      const r = Math.floor((t - 1) / cols), c = (t - 1) % cols;
      if (!table.rows[r] || !table.rows[r].cells[c]) continue;
      table.rows[r].cells[c].click();
      clicked++;
      await sleep(350);
    }
    return clicked;
  }
  async function captchaSwitchToImage() {
    const btn = document.querySelector('#recaptcha-image-button');
    if (btn) { btn.click(); await sleep(600); }
    return !!document.querySelector('table.rc-imageselect-table');
  }
  async function captchaVerifyImage() {
    const verify = document.querySelector('#recaptcha-verify-button');
    if (!verify) return 'none';
    verify.click();
    for (let i = 0; i < 30; i++) {
      await sleep(300);
      if (document.querySelector('.rc-doscaptcha-header-text')) return 'blocked';
    }
    if (document.querySelector('table.rc-imageselect-table')) return 'image';
    return 'empty';
  }

  // While fields are read or filled, nothing may submit the form: a click that lands on a submit button, or an
  // Enter key in a text box (the browser then submits the form), is stopped here before the page sees it.
  // Only the Submit step (submitForm) runs without this lock.
  let locked = 0;
  const submitControl = (t) => {
    const b = t && t.closest ? t.closest('button, input[type="submit"], input[type="image"], [role="button"], a') : null;
    return !!b && (b.type === 'submit' || b.type === 'image' || b === submitButton());
  };
  const block = (e) => {
    if (!locked || !(e.type === 'submit' || submitControl(e.target))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  for (const type of ['submit', 'click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup']) addEventListener(type, block, true);
  const withLock = async (fn) => { locked++; try { return await fn(); } finally { setTimeout(() => { locked--; }, 500); } };

  globalThis.__bidAssist = { scan, fill: (v) => withLock(() => fill(v)), options: (i) => withLock(() => options(i)), status, openForm, submitForm, showHuman,
    openUploads: () => withLock(openUploads),
    enterCode: (c) => withLock(() => enterCode(c)),
    captchaRole, captchaChecked, captchaClickCheckbox, captchaBframeState, captchaOpenAudio, captchaAudioUrl, captchaEnterAnswer,
    captchaImageInfo, captchaClickTiles, captchaSwitchToImage, captchaVerifyImage,
    // For workday.js (loaded after this file): the helpers it builds on.
    _h: { sleep, clean, visible, realClick, realKey, realType, realReady, setValue, fillText, bestChoice, setChecked, attachFile, withLock } };
})();
