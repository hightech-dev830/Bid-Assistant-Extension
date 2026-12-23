// HTML preview of a resume template. Mirrors backend/app/services/docgen.py: same spec, same section order,
// drawn on a US Letter page (816 x 1056 px at 96 dpi) that the gallery scales down.
const TPL_PAGE = { w: 816, h: 1056 };

function tint(hex, amount) {
  const c = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return '#' + c.map((v) => Math.round(v + (255 - v) * amount).toString(16).padStart(2, '0')).join('');
}

function resumePreview(t, resume, info) {
  const r = resume || {}, i = info || {};
  const list = (v) => (Array.isArray(v) ? v : v ? [v] : []);
  const name0 = `${i.first_name || ''} ${i.last_name || ''}`.trim() || r.name || '';
  const name = t.name_caps ? name0.toUpperCase() : name0;
  const contact = [i.email, i.phone, [i.city, i.state].filter(Boolean).join(', '), i.linkedin, i.github, i.website].filter(Boolean);
  const ink = '#' + t.ink, muted = '#' + t.muted, accent = '#' + t.accent;
  const head = `font-family:'${t.head_font}',sans-serif`;
  const dates = (e) => e.dates || [e.start_date, e.end_date].filter(Boolean).join(' – ');

  // One writer per column, as in docgen._Writer.
  function writer({ side = false, dark = false, cell = false } = {}) {
    const W = { side, out: [], first: true, ink: dark ? '#fff' : ink, muted: dark ? '#D1D5DB' : muted, accent: dark ? tint(t.accent, 0.55) : accent };
    W.heading = (title) => {
      const kind = t.heading, gap = W.first && cell ? 0 : t.gap;
      W.first = false;
      const label = t.heading_case === 'upper' ? title.toUpperCase() : title.replace(/\w\S*/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
      let box = '', color = W.accent;
      if (kind === 'band' && !side) { box = `background:${accent};padding-left:4pt;`; color = '#fff'; }
      else if (kind === 'bar') box = `border-left:3pt solid ${W.accent};padding-left:6pt;`;
      else if (kind === 'rule') box = `border-bottom:.75pt solid ${W.accent};`;
      else if (kind === 'boxed') box = `border-top:.5pt solid ${W.accent};border-bottom:.5pt solid ${W.accent};padding:2pt 0;`;
      else if (kind === 'underline') box = `border-bottom:.5pt solid ${side ? W.accent : tint(t.accent, 0.6)};`;
      const size = t.size + (kind === 'title' ? 3 : 1);
      W.out.push(`<div style="margin:${gap}pt 0 4pt;${box}${head};font-weight:700;font-size:${size}pt;color:${color};${t.heading_case === 'small' ? 'font-variant:small-caps;' : ''}">${esc(label)}</div>`);
    };
    W.text = (v, justify) => W.out.push(`<div style="margin-bottom:2pt;${justify && !side ? 'text-align:justify;' : ''}">${esc(v)}</div>`);
    W.bullet = (v) => W.out.push(`<div style="display:flex;margin-bottom:1.5pt"><span style="width:13pt;flex:none;color:${W.accent}">${esc(t.bullet)}</span><span>${esc(v)}</span></div>`);
    W.entry = (left, right, first = true) => {
      const style = first ? 'font-weight:700' : `font-style:italic;color:${W.muted}`;
      const top = first ? 'margin-top:5pt;' : '';
      if (side) {
        W.out.push(`<div style="${top}${style}">${esc(left)}</div>`);
        if (right) W.out.push(`<div style="color:${W.muted};font-size:${t.size - 1}pt">${esc(right)}</div>`);
      } else if (right && t.dates === 'inline') {
        W.out.push(`<div style="${top}"><span style="${style}">${esc(left)}</span><span style="color:${W.muted};${first ? '' : 'font-style:italic'}">  ·  ${esc(right)}</span></div>`);
      } else {
        W.out.push(`<div style="${top}display:flex;justify-content:space-between;gap:8pt"><span style="${style}">${esc(left)}</span><span style="color:${W.muted};${first ? '' : 'font-style:italic'}">${esc(right || '')}</span></div>`);
      }
    };
    W.html = () => W.out.join('');
    return W;
  }

  const sections = {
    summary(W) { if (r.summary) { W.heading('Professional Summary'); list(r.summary).forEach((p) => W.text(p, true)); } },
    skills(W) {
      const s = r.skills;
      if (!s || (typeof s === 'object' && !Object.keys(s).length)) return;
      W.heading('Skills');
      const groups = Array.isArray(s) ? [['', s]] : Object.entries(s);
      for (const [cat, items] of groups) {
        const text = list(items).join(', ');
        if (W.side) { if (cat) W.out.push(`<div style="margin-top:3pt;font-weight:700">${esc(cat)}</div>`); W.text(text); }
        else W.out.push(`<div style="margin-bottom:2pt">${cat ? `<b>${esc(cat)}: </b>` : ''}${esc(text)}</div>`);
      }
    },
    experience(W) {
      const jobs = list(r.experience);
      if (!jobs.length) return;
      W.heading('Professional Experience');
      for (const j of jobs) { W.entry(j.title || '', dates(j)); W.entry(j.company || '', j.location || '', false); list(j.bullets).forEach(W.bullet); }
    },
    education(W) {
      const eds = list(r.education);
      if (!eds.length) return;
      W.heading('Education');
      for (const e of eds) {
        const title = [e.degree, e.field].filter(Boolean).join(', ') || e.school || '';
        W.entry(title, dates(e));
        if ((e.school && e.school !== title) || e.location) W.entry(e.school !== title ? e.school || '' : '', e.location || '', false);
      }
    },
    certifications(W) {
      const c = list(r.certifications);
      if (!c.length) return;
      W.heading('Certifications');
      c.forEach((x) => (W.side ? W.text(x) : W.bullet(x)));
    },
  };

  function header(style, withContact) {
    const items = withContact ? contact : [];
    if (style === 'band') {
      return `<div style="background:${accent};padding:10pt;margin-bottom:12pt;color:#fff">
        <div style="${head};font-weight:700;font-size:${t.name_size}pt;line-height:1.15">${esc(name)}</div>
        ${r.headline ? `<div style="font-size:${t.size + 1.5}pt;color:${tint(t.accent, 0.75)}">${esc(r.headline)}</div>` : ''}
        ${items.length ? `<div style="font-size:${t.size - 0.5}pt">${items.map(esc).join('  |  ')}</div>` : ''}</div>`;
    }
    if (style === 'split' && items.length) {
      return `<div style="display:flex;justify-content:space-between;gap:12pt;padding-bottom:4pt;border-bottom:1pt solid ${accent};margin-bottom:6pt">
        <div><div style="${head};font-weight:700;font-size:${t.name_size}pt;line-height:1.15;color:${accent}">${esc(name)}</div>
        ${r.headline ? `<div style="font-size:${t.size + 1}pt;color:${muted}">${esc(r.headline)}</div>` : ''}</div>
        <div style="text-align:right;font-size:${t.size - 0.5}pt;color:${muted}">${items.map((x) => `<div>${esc(x)}</div>`).join('')}</div></div>`;
    }
    const align = style === 'center' ? 'text-align:center;' : '';
    return `<div style="${align}${t.header_rule ? `border-bottom:1pt solid ${ink};padding-bottom:4pt;margin-bottom:4pt;` : ''}">
      <div style="${head};font-weight:700;font-size:${t.name_size}pt;line-height:1.15;color:${t.heading === 'title' ? accent : ink}">${esc(name)}</div>
      ${r.headline ? `<div style="font-size:${t.size + 1}pt;color:${accent}">${esc(r.headline)}</div>` : ''}
      ${items.length ? `<div style="font-size:${t.size - 0.5}pt;color:${muted}">${items.map(esc).join('  |  ')}</div>` : ''}</div>`;
  }

  let body;
  if (t.layout === 'single') {
    const W = writer();
    ['summary', 'skills', 'experience', 'education', 'certifications'].forEach((k) => sections[k](W));
    body = header(t.header, true) + W.html();
  } else {
    const S = writer({ side: true, dark: t.sidebar_dark, cell: true }), M = writer({ cell: true });
    S.heading('Contact');
    contact.forEach((c) => S.out.push(`<div style="font-size:${t.size - 0.5}pt;margin-bottom:2pt;overflow-wrap:anywhere">${esc(c)}</div>`));
    ['skills', 'education', 'certifications'].forEach((k) => sections[k](S));
    ['summary', 'experience'].forEach((k) => sections[k](M));
    const fill = t.sidebar_fill ? '#' + t.sidebar_fill : tint(t.accent, 0.9);
    const side = `<div style="width:31%;flex:none;background:${fill};color:${S.ink};padding:10pt">${S.html()}</div>`;
    const main = `<div style="flex:1;min-width:0;${t.layout === 'sidebar' ? 'padding:3pt 0 0 14pt' : 'padding:3pt 14pt 0 0'}">${M.html()}</div>`;
    body = header(t.header, false) + `<div style="display:flex;align-items:stretch;margin-top:6pt">${t.layout === 'sidebar' ? side + main : main + side}</div>`;
  }
  const vMargin = Math.min(t.margin, 0.7);
  return `<div class="tpl-page" style="width:${TPL_PAGE.w}px;height:${TPL_PAGE.h}px;padding:${vMargin}in ${t.margin}in;font-family:'${t.font}',sans-serif;font-size:${t.size}pt;line-height:1.3;color:${ink}">${body}</div>`;
}

// A page scaled to `width` pixels, clipped to one page.
function resumeThumb(t, resume, info, width) {
  const scale = width / TPL_PAGE.w;
  return `<div class="tpl-thumb" style="width:${width}px;height:${Math.round(TPL_PAGE.h * scale)}px"><div style="transform:scale(${scale});transform-origin:0 0">${resumePreview(t, resume, info)}</div></div>`;
}
