// Job detail extraction. Order: selected text (manual override) > JSON-LD JobPosting >
// site adapter selectors > generic heuristics.
(() => {
  const clean = (s) => (s || '').replace(/[ \t\u00a0]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim();
  const text = (sel, root = document) => { const el = root.querySelector(sel); return el ? clean(el.innerText || el.textContent) : ''; };
  const first = (...sels) => { for (const s of sels) { const t = text(s); if (t) return t; } return ''; };

  // Selectors per site. Unlisted sites and missing fields fall through to the generic path.
  const ADAPTERS = [
    { host: /greenhouse\.io/, source: 'Greenhouse', title: ['h1.section-header', '.job__title h1', 'h1.app-title', 'h1'], company: ['.company-name', '.job__company'], location: ['.job__location', '.location'], description: ['.job__description', '#content', '#app_body'] },
    { host: /lever\.co/, source: 'Lever', title: ['.posting-headline h2', 'h2'], location: ['.posting-categories .location', '.sort-by-time'], description: ['[data-qa="job-description"]', '.section-wrapper.page-full-width', '.content'] },
    { host: /ashbyhq\.com/, source: 'Ashby', title: ['h1'], description: ['[class*="descriptionText"]', '#overview', 'main'] },
    { host: /icims\.com/, source: 'iCIMS', title: ['h1.iCIMS_Header', 'h1'], description: ['.iCIMS_JobContent', '.iCIMS_InfoMsg_Job', 'main'] },
    { host: /dice\.com/, source: 'Dice', title: ['h1[data-cy="jobTitle"]', 'h1'], company: ['[data-cy="companyNameLink"]', 'a[data-cy="companyNameLink"]'], location: ['[data-cy="location"]', 'li[data-cy="location"]'], description: ['[data-testid="jobDescriptionHtml"]', '#jobDescription', '[data-cy="jobDescription"]'] },
    { host: /builtin\.com/, source: 'Built In', title: ['h1'], company: ['[data-id="company-title"]', 'h2 a[href*="/company/"]', 'a[href*="/company/"]'], description: ['#job-post-body-', '[id^="job-post-body"]', '.job-description', 'main'] },
    { host: /remotive\.com/, source: 'Remotive', title: ['h1'], description: ['.job-description', '.tw-prose', 'main'] },
    { host: /jobicy\.com/, source: 'Jobicy', title: ['h1'], description: ['.job__desc', '.job-description', 'article', 'main'] },
    { host: /himalayas\.app/, source: 'Himalayas', title: ['h1'], description: ['article', 'main'] },
    { host: /remoteok\.com/, source: 'Remote OK', title: ['h1', 'h2[itemprop="title"]'], company: ['h3[itemprop="name"]'], description: ['.description', '.markdown'] },
    { host: /arbeitnow\.com/, source: 'Arbeitnow', title: ['h1'], description: ['[itemprop="description"]', 'main'] },
    { host: /adzuna\./, source: 'Adzuna', title: ['h1'], description: ['.adp-body', 'section.adp-body', 'main'] },
    { host: /jobright\.ai/, source: 'Jobright', title: ['h1', '[class*="job-title" i]'], company: ['[class*="company-name" i]', 'h2'], description: ['[class*="job-detail" i]', '[class*="description" i]', 'main'] },
    { host: /hiring\.cafe/, source: 'HiringCafe', title: ['h1', 'h2'], description: ['article', '[class*="prose"]', 'main'] },
    { host: /linkedin\.com/, source: 'LinkedIn', title: ['.job-details-jobs-unified-top-card__job-title', '.top-card-layout__title', 'h1'], company: ['.job-details-jobs-unified-top-card__company-name', '.topcard__org-name-link'], description: ['#job-details', '.jobs-description__content', '.show-more-less-html__markup'] },
    { host: /myworkdayjobs\.com|workday\.com/, source: 'Workday', title: ['[data-automation-id="jobPostingHeader"]', 'h1', 'h2'], location: ['[data-automation-id="locations"]'], description: ['[data-automation-id="jobPostingDescription"]'] },
  ];

  function jsonLd() {
    for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const data = JSON.parse(s.textContent);
        const nodes = [].concat(data['@graph'] || data);
        const job = nodes.find((n) => n && [].concat(n['@type']).includes('JobPosting'));
        if (job) return job;
      } catch (e) { /* ignore malformed blocks */ }
    }
    return null;
  }

  // Inert parse: nothing in the HTML loads or runs. Greenhouse sends its HTML entity-encoded, so decode that first.
  function htmlToText(html) {
    const parse = (h) => new DOMParser().parseFromString(h, 'text/html').body.textContent || '';
    let h = String(html);
    if (/&lt;\/?[a-z]/i.test(h) && !/<[a-z]/i.test(h)) h = parse(h);
    return clean(parse(h.replace(/<(br\s*\/?|\/p|\/li|\/h\d|\/div)>/gi, '$&\n')));
  }

  function ldSalary(job) {
    const b = job.baseSalary;
    const v = b && (b.value || b);
    if (!v) return '';
    const cur = b.currency || v.currency || '';
    const range = v.minValue && v.maxValue ? `${v.minValue} - ${v.maxValue}` : v.value || v.minValue || v.maxValue || '';
    return range ? clean(`${cur} ${range} ${v.unitText ? '/ ' + v.unitText.toLowerCase() : ''}`) : '';
  }

  function ldLocation(job) {
    return [].concat(job.jobLocation || []).map((l) => {
      const a = (l && l.address) || {};
      return typeof a === 'string' ? a : [a.addressLocality, a.addressRegion, a.addressCountry && (a.addressCountry.name || a.addressCountry)].filter(Boolean).join(', ');
    }).filter(Boolean).join(' / ');
  }

  // Cookie banners, consent and privacy dialogs, chat widgets and modals: never the posting.
  const NOT_JOB = '[id*="onetrust" i], [class*="onetrust" i], [id*="cookie" i], [class*="cookie" i], [id*="consent" i], [class*="consent" i], '
    + '[id*="gdpr" i], [class*="gdpr" i], [id*="privacy" i], [class*="privacy-banner" i], #truste-consent-track, .truste_box_overlay, '
    + '[role="dialog"], [aria-modal="true"], dialog, header, footer, nav, [class*="intercom" i], [id*="drift" i]';
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 50 && r.height > 50 && getComputedStyle(el).visibility !== 'hidden'; };
  // Text that is a cookie notice or a legal page, not a job.
  const legalText = (t) => (t.slice(0, 3000).match(/cookie|consent|privacy (policy|preference|notice|choices)|opt[- ]out|tracking technolog|do not sell|personal information/gi) || []).length >= 4;

  // Largest block of readable text that looks like a job description.
  function genericDescription() {
    let best = null, bestScore = 0;
    for (const el of document.querySelectorAll('main, article, section, div')) {
      const t = el.innerText || '';
      if (t.length < 400 || t.length > 30000) continue;
      if (el.closest(NOT_JOB) || !shown(el) || legalText(t)) continue;
      const keywords = (t.match(/responsibilit|requirement|qualification|experience|about (the|this) (role|job|position)|what you|benefits|we are looking/gi) || []).length;
      const linkChars = [...el.querySelectorAll('a')].reduce((n, a) => n + (a.innerText || '').length, 0);
      const score = (keywords + 1) * Math.min(t.length, 8000) * (1 - Math.min(0.9, linkChars / t.length)) / (1 + el.querySelectorAll('div').length / 40);
      if (score > bestScore) { best = el; bestScore = score; }
    }
    return best ? clean(best.innerText) : '';
  }

  // Company career sites that show a Greenhouse posting in an embedded frame (?gh_jid=123).
  // The board name comes from the embed's for= parameter, board links, or the site's name.
  function greenhouseHint() {
    const q = new URLSearchParams(location.search);
    const id = (q.getAll('gh_jid')[0] || (/greenhouse\.io/.test(location.hostname) && q.get('token')) || '').replace(/\D/g, '');
    if (!id) return null;
    const boards = new Set();
    for (const el of document.querySelectorAll('iframe[src*="greenhouse.io"], script[src*="greenhouse.io"], a[href*="greenhouse.io/"]')) {
      const src = el.src || el.href || '';
      try {
        const u = new URL(src, location.href);
        if (u.searchParams.get('for')) boards.add(u.searchParams.get('for'));
        const m = u.pathname.match(/^\/(?!embed\b)([a-z0-9_-]+)\/jobs\b/i);
        if (m) boards.add(m[1]);
      } catch (e) { /* bad link */ }
    }
    const site = document.querySelector('meta[property="og:site_name"]')?.content || '';
    const host = location.hostname.replace(/^(www|careers|jobs)\./, '').split('.')[0];
    for (const b of [host, site.toLowerCase().replace(/[^a-z0-9]/g, ''), site.toLowerCase().split(/\s/)[0]]) if (b) boards.add(b);
    return { id, boards: [...boards].slice(0, 6) };
  }

  // Page titles that name the careers page, not a role.
  const GENERIC_TITLE = /^(careers?|jobs?|job (list|search|board|openings)|open (positions|roles)|employment|work with us|join (us|our team)|come work with us|current openings)\b|careers? (&|and) employment|^\s*$/i;

  // Pay only: skips stipends and benefits such as "$600/year for learning".
  function findSalary(t) {
    const money = '(?:[$€£]|USD|CAD|EUR|GBP)\\s?(\\d{1,3}(?:,\\d{3})+|\\d+(?:\\.\\d+)?)\\s?([kK])?';
    const re = new RegExp(money + '(?:\\s?(?:-|–|—|to)\\s?(?:[$€£]|USD|CAD|EUR|GBP)?\\s?(\\d{1,3}(?:,\\d{3})+|\\d+(?:\\.\\d+)?)\\s?([kK])?)?\\s?((?:\\/|per|an?)\\s?(?:year|yr|hour|hr|month|annum))?', 'g');
    const amount = (n, k) => (n ? Number(n.replace(/,/g, '')) * (k ? 1000 : 1) : 0);
    let best = '', bestScore = 0;
    for (const m of t.matchAll(re)) {
      const low = amount(m[1], m[2] || m[4]), high = amount(m[3], m[4]);
      const hourly = /hour|hr/.test(m[5] || '');
      if (hourly ? low < 7 || low > 500 : low < 20000 || low > 1000000) continue;
      const context = t.slice(Math.max(0, m.index - 80), m.index);
      const score = 1 + (high > low ? 2 : 0) + (m[5] ? 1 : 0) + (/salary|compensation|pay|base|range/i.test(context) ? 2 : 0) - (/revenue|funding|raised|bonus|stipend|budget/i.test(context) ? 3 : 0);
      if (score > bestScore) { best = clean(m[0]); bestScore = score; }
    }
    return best;
  }

  // true = remote, false = clearly not remote, null = unknown.
  function detectRemote(job, ld) {
    if (ld && /TELECOMMUTE/i.test(String(ld.jobLocationType || ''))) return true;
    const head = `${job.title} ${job.location}`.toLowerCase();
    const body = job.description.toLowerCase();
    if (/\bremote\b|work from home|\bwfh\b|anywhere|distributed/.test(head)) return true;
    if (/\b(hybrid|on-?site|in-?office)\b/.test(head)) return false;
    const remoteHits = (body.match(/\b(fully remote|100% remote|remote[- ]first|remote (role|position|job|work|opportunity)|work(ing)? remotely|work from (home|anywhere)|this is a remote|location:? remote)\b/g) || []).length;
    const onsiteHits = (body.match(/\b(hybrid|on-?site|in[- ]office|in the office|days? (a|per) week in|relocat)/g) || []).length;
    if (remoteHits && remoteHits >= onsiteHits) return true;
    if (onsiteHits) return false;
    return /\bremote\b/.test(body) ? true : null;
  }

  function extractJob() {
    const adapter = ADAPTERS.find((a) => a.host.test(location.hostname)) || {};
    const ld = jsonLd();
    const sel = (keys) => (keys ? first(...keys) : '');
    const selection = clean(String(getSelection()));
    const ogSite = clean(document.querySelector('meta[property="og:site_name"]')?.content || '');
    const pageTitle = document.title || '';
    const fromTitle = clean(pageTitle.split(/[|\-–—@]/)[0]);

    const job = {
      url: location.href.split('#')[0],
      source: adapter.source || location.hostname.replace(/^www\./, ''),
      title: clean((ld && ld.title) || sel(adapter.title) || text('h1') || (GENERIC_TITLE.test(fromTitle) ? '' : fromTitle)),
      company: clean((ld && ld.hiringOrganization && (ld.hiringOrganization.name || ld.hiringOrganization)) || sel(adapter.company)),
      location: clean((ld && ldLocation(ld)) || sel(adapter.location)),
      salary: ld ? ldSalary(ld) : '',
      description: '',
    };
    if (typeof job.company !== 'string') job.company = '';
    job.description = selection.length > 300 ? selection
      : (ld && ld.description && htmlToText(ld.description)) || sel(adapter.description) || genericDescription();
    if (legalText(job.description)) job.description = '';
    if (!job.company) {
      // "Title at Company", "Title - Company", or the board subdomain/path (boards.greenhouse.io/acme).
      const at = pageTitle.match(/(?:\bat|@)\s+([^|\-–—]+)/i);
      const parts = pageTitle.split(/\s[|\-–—]\s/).map(clean).filter((p) => p && !GENERIC_TITLE.test(p));
      const slug = new URLSearchParams(location.search).get('for') || location.pathname.split('/').filter((x) => x && x !== 'embed')[0];
      job.company = clean((at && at[1]) || (adapter.source && /greenhouse|lever|ashby/i.test(adapter.source) && slug) || ogSite || parts[1] || '');
      if (GENERIC_TITLE.test(job.company)) job.company = '';
    }
    if (!job.salary) job.salary = findSalary(job.description);
    job.is_remote = detectRemote(job, ld);
    job.title = job.title.slice(0, 250);
    job.company = job.company.slice(0, 200);
    // Where a better copy of the posting may be: a Greenhouse posting id, or a page with no clear job of its own.
    job.hint = { greenhouse: selection.length > 300 ? null : greenhouseHint(), weak: !ld && !adapter.source && selection.length <= 300 };
    return job;
  }

  // Takes title, company, location and text found elsewhere (Greenhouse API, an embedded frame).
  function mergeJob(job, found) {
    const out = { ...job };
    for (const k of ['title', 'company', 'location', 'salary']) if (found[k]) out[k] = clean(String(found[k])).slice(0, k === 'title' ? 250 : 200);
    if (found.description) out.description = /<\/?[a-z][^>]*>|&lt;\/?[a-z]/i.test(found.description) ? htmlToText(found.description) : clean(found.description);
    if (found.source) out.source = found.source;
    if (!found.salary) out.salary = findSalary(out.description) || job.salary;
    const remote = detectRemote(out, null);
    out.is_remote = remote === null ? job.is_remote : remote;
    return out;
  }

  globalThis.__bidExtract = { extractJob, mergeJob, htmlToText };
})();
