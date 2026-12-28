// Workday application pages (*.myworkdayjobs.com): what Auto apply reads and presses on them. The run itself is in
// main.js (workdayFlow): job page -> Apply -> Autofill with Resume -> create account or sign in (the account is
// verified from the profile's mailbox) -> upload the resume -> My Information, My Experience, Application
// Questions, Voluntary Disclosures... (each filled, then Save and Continue) -> Review -> Submit.
// Built on autofill.js (loaded first in every frame); adds its functions to globalThis.__bidAssist.
(() => {
  const A = globalThis.__bidAssist;
  if (!A || !A._h || globalThis.__bidWorkday) return;
  if (!/(^|\.)(myworkdayjobs|myworkday|myworkdaysite)\.com$/i.test(location.hostname)) return;
  const { sleep, clean, visible, realClick, realKey, realType, setValue, bestChoice, setChecked, attachFile, withLock } = A._h;

  const all = (id) => [...document.querySelectorAll(`[data-automation-id="${id}"]`)].filter(visible);
  const one = (...ids) => { for (const id of ids) { const el = all(id)[0]; if (el) return el; } return null; };
  const byText = (sel, re, root = document) => [...root.querySelectorAll(sel)].find((el) => visible(el) && re.test(clean(el.innerText || el.textContent || el.value)));
  const pageText = () => (document.body ? document.body.innerText || '' : '');

  // ---- reading the page --------------------------------------------------------------
  const DONE = /application (has been |was )?(successfully )?submitted|successfully (submitted|applied)|you have (successfully )?applied|thank you for (applying|your application|submitting)|congratulations/i;
  const VERIFY = /email has been sent|verify your (account|email)|verification (email|link)|check your (email|inbox)|activate your account/i;

  function nextButton() {
    return one('bottom-navigation-next-button', 'pageFooterNextButton', 'wd-CommandButton_next') ||
      byText('[data-automation-id*="navigation" i] button, footer button', /^(save and continue|continue|next|submit)$/i);
  }
  function stepName() {
    const active = one('progressBarActiveStep');
    const t = active ? clean(active.innerText).replace(/^(current )?step \d+ of \d+\s*/i, '') : '';
    if (t) return t;
    const h = [...document.querySelectorAll('main h2, [data-automation-id*="applyFlow" i] h2, h2')].find(visible);
    return h ? clean(h.innerText) : '';
  }
  function errors() {
    const out = new Set();
    for (const n of document.querySelectorAll('[data-automation-id="errorMessage"], [data-automation-id="inputAlert"], [data-automation-id*="errorBanner" i] li, [role="alert"]')) {
      const t = clean(n.innerText || n.textContent);
      if (t && t.length < 300 && visible(n)) out.add(t);
    }
    return [...out].slice(0, 10);
  }
  // A finished application: a confirmation in a heading, dialog or notice, with no wizard step left on the page.
  function doneText() {
    if (nextButton()) return '';
    for (const n of document.querySelectorAll('h1, h2, h3, [role="dialog"], [role="alert"], [role="status"], [data-automation-id*="toast" i], [data-automation-id*="congrat" i], [data-automation-id*="success" i]')) {
      const t = clean(n.innerText || n.textContent);
      if (t && t.length < 400 && visible(n) && DONE.test(t)) return t.slice(0, 200);
    }
    return '';
  }
  const emailBox = () => one('email') || [...document.querySelectorAll('input[type="email"], input[autocomplete="email"], input[name*="email" i]')].find(visible);
  const passwordBox = () => one('password') || [...document.querySelectorAll('input[type="password"]')].find((el) => visible(el) && el.getAttribute('data-automation-id') !== 'verifyPassword');
  const verifyBox = () => one('verifyPassword') || [...document.querySelectorAll('input[type="password"]')].filter(visible)[1] || null;
  const fileBox = () => document.querySelector('input[data-automation-id="file-upload-input-ref"]') || [...document.querySelectorAll('input[type="file"]')][0] || null;
  const uploadedName = () => {
    const ok = one('file-upload-successful');
    if (ok) return clean(ok.innerText) || 'uploaded';
    const t = pageText();
    return /successfully uploaded/i.test(t) ? (t.match(/[\w ()[\].-]+\.(docx?|pdf|rtf|txt)\b/i) || ['uploaded'])[0] : '';
  };

  // Where the application is: job | start (the Apply dialog) | createAccount | signIn | step | done | loading.
  function wdState() {
    const out = { stage: 'loading', step: '', next: '', errors: errors(), verify: false, upload: false, uploaded: '', url: location.href, host: location.hostname };
    const done = doneText();
    if (done) return { ...out, stage: 'done', done };
    if (one('autofillWithResume', 'applyManually', 'useMyLastApplication')) return { ...out, stage: 'start', autofill: !!one('autofillWithResume') };
    const pass = passwordBox();
    if (one('createAccountSubmitButton') || (pass && verifyBox())) return { ...out, stage: 'createAccount' };
    if (one('signInSubmitButton') || (pass && emailBox())) return { ...out, stage: 'signIn', verify: VERIFY.test(pageText()) };
    const next = nextButton();
    if (next) {
      const step = stepName(), file = fileBox();
      return { ...out, stage: 'step', step, next: clean(next.innerText), upload: !!file && /resume|upload|autofill|quick apply|cv/i.test(step), uploaded: uploadedName() };
    }
    if (one('adventureButton') || byText('a, button', /^apply( now)?$/i)) return { ...out, stage: 'job' };
    return out;
  }

  // ---- pressing ----------------------------------------------------------------------
  // Workday lays an invisible layer (click_filter) over some buttons: the layer takes the click, not the button.
  async function press(el) {
    if (!el) return false;
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    await sleep(250);
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const layer = hit && hit.closest('[data-automation-id="click_filter"]');
    const target = layer || el;
    if (!(await realClick(target, { submit: true }))) target.click();
    return true;
  }
  async function wdOpen(which) {
    const el = {
      apply: () => one('adventureButton') || byText('a, button', /^apply( now)?$/i),
      autofill: () => one('autofillWithResume') || byText('a, button', /autofill with resume/i),
      manual: () => one('applyManually') || byText('a, button', /^apply manually$/i),
      signIn: () => one('signInLink') || byText('a, button', /^sign in$/i, document.querySelector('form, [role="main"], main') || document),
      create: () => one('createAccountLink') || byText('a, button', /^create account$/i, document.querySelector('form, [role="main"], main') || document),
    }[which]?.();
    if (!el) return 'none';
    await press(el);
    return 'clicked';
  }

  // Types into a text box the way a person does (Workday checks its own key events), with a script value as the
  // fallback.
  async function typeInto(el, value) {
    if (!el) return false;
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    el.focus();
    setValue(el, '');
    if (!((await realClick(el)) && (await realType(value)) && el.value === value)) setValue(el, value);
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    await sleep(150);
    return el.value === value;
  }
  // Create account ({create: true}) or sign in with the profile's email and the password from Settings.
  async function wdAccount({ email, password, create }) {
    if (!(await typeInto(emailBox(), email))) return 'no-email-box';
    if (!(await typeInto(passwordBox(), password))) return 'no-password-box';
    if (create) {
      const again = verifyBox();
      if (again && !(await typeInto(again, password))) return 'no-verify-box';
      const agree = document.querySelector('input[data-automation-id="createAccountCheckbox"]');
      if (agree && !agree.checked) await setChecked(agree, true);
    }
    const button = create
      ? one('createAccountSubmitButton') || byText('button, [role="button"]', /^create account$/i, emailBox().closest('form, [role="main"], main, div') || document)
      : one('signInSubmitButton') || byText('button, [role="button"]', /^sign in$/i, emailBox().closest('form, [role="main"], main, div') || document);
    if (!button) return 'no-button';
    await sleep(300);
    await press(button);
    return 'pressed';
  }

  // The resume into the upload box (the "Autofill with Resume" step reads it and fills the next steps).
  function wdUpload(file) {
    const input = fileBox();
    return !!input && attachFile(input, file);
  }
  // `submit`: the last button (Submit, on the Review step) is pressed only when Auto apply is allowed to submit.
  async function wdNext({ submit = false } = {}) {
    const b = nextButton();
    if (!b) return 'none';
    if (b.disabled || b.getAttribute('aria-disabled') === 'true') return 'disabled';
    if (/submit/i.test(clean(b.innerText)) && !submit) return 'submit';
    await press(b);
    return 'clicked';
  }

  // ---- Workday's searchable lists ("How did you hear about us?", "Country Phone Code", schools...) ----
  const popupOptions = () => [...document.querySelectorAll('[data-automation-id="promptOption"], [data-automation-id="promptLeafNode"], [data-automation-id="menuItem"], [role="option"]')]
    .filter((o) => visible(o) && !o.closest('[data-automation-id="selectedItemList"]') && clean(o.innerText || o.textContent));
  const promptBox = (input) => input.closest('[data-automation-id^="formField"]') || input.closest('[data-automation-id="multiSelectContainer"]')?.parentElement || input.parentElement;
  const hasPick = (input) => !!promptBox(input).querySelector('[data-automation-id="selectedItem"], [data-automation-id="selectedItemList"] li');
  async function choose(want) {
    let opts = [];
    for (let i = 0; i < 25 && !opts.length; i++) { opts = popupOptions(); if (!opts.length) await sleep(200); }
    const k = bestChoice(opts.map((o) => o.innerText || o.textContent), want);
    if (k < 0) return false;
    await press(opts[k]);
    await sleep(600);
    return true;
  }
  // Picks `want` in a searchable list: search for it first; if the search finds nothing, walk `path` (category,
  // then the choice inside it, e.g. Social Media > LinkedIn).
  async function prompt(input, want, path = []) {
    if (!input || hasPick(input)) return hasPick(input);
    input.scrollIntoView({ block: 'center', behavior: 'instant' });
    if (!(await realClick(input))) input.click();
    await sleep(300);
    setValue(input, '');
    if (!(await realType(want))) setValue(input, want);
    if (!(await realKey('Enter'))) input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
    await sleep(900);
    if (await choose(want) && hasPick(input)) { await realKey('Escape'); return true; }
    // No search hit: open the list and walk the categories.
    setValue(input, '');
    for (const p of path) {
      if (!popupOptions().length) { if (!(await realClick(input))) input.click(); await sleep(600); }
      if (!(await choose(p))) break;
    }
    if (popupOptions().length) await realKey('Escape');
    await sleep(300);
    return hasPick(input);
  }
  const fieldInput = (labelRe) => {
    const lab = byText('label, legend, [data-automation-id="formLabel"]', labelRe);
    const box = lab && (lab.closest('[data-automation-id^="formField"]') || lab.parentElement?.parentElement);
    return box ? box.querySelector('input[data-automation-id="searchBox"], input:not([type="hidden"]):not([type="radio"]):not([type="checkbox"])') : null;
  };

  // Fixes Workday wants on the current step, before and after the general fill:
  // - "How did you hear about us?": Social Media > LinkedIn.
  // - Phone number: digits only, without the country code (Workday asks for the country code on its own).
  async function wdPrep() {
    const did = [];
    const heard = fieldInput(/how did you hear/i);
    if (heard && !hasPick(heard) && await prompt(heard, 'LinkedIn', ['Social Media', 'LinkedIn'])) did.push('How did you hear about us: LinkedIn');
    const phone = document.querySelector('input[data-automation-id="phone-number"]') || fieldInput(/^phone number/i);
    const hasCode = one('countryPhoneCode', 'phone-country-code') || byText('label', /country phone code/i);
    if (phone && hasCode && phone.value && /[^\d]/.test(phone.value)) {
      let digits = phone.value.replace(/\D/g, '');
      const plus = phone.value.trim().match(/^\+(\d{1,3})[\s.-]/);
      if (plus) digits = digits.slice(plus[1].length);
      else if (digits.length === 11 && digits[0] === '1') digits = digits.slice(1);
      if (await typeInto(phone, digits)) did.push(`Phone number: ${digits}`);
    }
    return did;
  }

  globalThis.__bidWorkday = { prompt };
  Object.assign(A, {
    wdState,
    wdOpen: (which) => withLock(() => wdOpen(which)),
    wdAccount,
    wdUpload: (file) => withLock(async () => wdUpload(file)),
    wdNext,
    wdPrep: () => withLock(wdPrep),
  });
})();
