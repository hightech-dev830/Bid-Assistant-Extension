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

  function htmlToText(html) {
    const div = document.createElement('div');
    div.innerHTML = String(html).replace(/<(br|\/p|\/li|\/h\d|\/div)>/gi, '$&\n');
    return clean(div.textContent);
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

  // Largest block of readable text that looks like a job description.
  function genericDescription() {
    let best = null, bestScore = 0;
    for (const el of document.querySelectorAll('main, article, section, div')) {
      const t = el.innerText || '';
      if (t.length < 400 || t.length > 30000) continue;
      const keywords = (t.match(/responsibilit|requirement|qualification|experience|about (the|this) (role|job|position)|what you|benefits|we are looking/gi) || []).length;
      const linkChars = [...el.querySelectorAll('a')].reduce((n, a) => n + (a.innerText || '').length, 0);
      const score = (keywords + 1) * Math.min(t.length, 8000) * (1 - Math.min(0.9, linkChars / t.length)) / (1 + el.querySelectorAll('div').length / 40);
      if (score > bestScore) { best = el; bestScore = score; }
    }
    return best ? clean(best.innerText) : '';
  }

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
    const ogSite = document.querySelector('meta[property="og:site_name"]')?.content || '';
    const pageTitle = document.title || '';

    const job = {
      url: location.href.split('#')[0],
      source: adapter.source || location.hostname.replace(/^www\./, ''),
      title: clean((ld && ld.title) || sel(adapter.title) || text('h1') || pageTitle.split(/[|\-–—@]/)[0]),
      company: clean((ld && ld.hiringOrganization && (ld.hiringOrganization.name || ld.hiringOrganization)) || sel(adapter.company)),
      location: clean((ld && ldLocation(ld)) || sel(adapter.location)),
      salary: ld ? ldSalary(ld) : '',
      description: '',
    };
    if (typeof job.company !== 'string') job.company = '';
    job.description = selection.length > 300 ? selection
      : (ld && ld.description && htmlToText(ld.description)) || sel(adapter.description) || genericDescription();
    if (!job.company) {
      // "Title at Company", "Title - Company", or the board subdomain/path (boards.greenhouse.io/acme).
      const at = pageTitle.match(/(?:\bat|@)\s+([^|\-–—]+)/i);
      const parts = pageTitle.split(/\s[|\-–—]\s/).map(clean).filter(Boolean);
      const slug = location.pathname.split('/').filter(Boolean)[0];
      job.company = clean((at && at[1]) || (adapter.source && /greenhouse|lever|ashby/i.test(adapter.source) && slug) || parts[1] || ogSite);
    }
    if (!job.salary) job.salary = findSalary(job.description);
    job.is_remote = detectRemote(job, ld);
    job.title = job.title.slice(0, 250);
    job.company = job.company.slice(0, 200);
    return job;
  }

  globalThis.__bidExtract = { extractJob };
})();
