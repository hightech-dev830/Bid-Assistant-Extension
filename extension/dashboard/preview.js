// The generated resume (or cover letter) of one application, as a PDF in Chrome's viewer.
// Opened as preview.html?app=<application id>[&kind=resume_pdf|cover_pdf].
(async () => {
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const appId = Number(params.get('app'));
  const { apiBase, token } = await chrome.storage.local.get(['apiBase', 'token']);
  const base = apiBase || 'http://127.0.0.1:8765';
  const urls = {};

  async function api(path) {
    let res;
    try {
      res = await fetch(base + path, { headers: token ? { Authorization: 'Bearer ' + token } : {} });
    } catch (e) { throw new Error(`Cannot reach the backend at ${base}. Start backend/run.bat, then reload this page.`); }
    const data = await res.json().catch(() => null);
    if (res.status === 401) throw new Error('Log in to the dashboard first, then reload this page.');
    if (!res.ok) throw new Error((data && typeof data.detail === 'string' && data.detail) || res.statusText);
    return data;
  }
  const blobUrl = (f) => URL.createObjectURL(new Blob([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], { type: f.mime }));
  function message(text) {
    $('main').textContent = '';
    $('main').appendChild(Object.assign(document.createElement('div'), { className: 'msg', textContent: text }));
  }

  async function show(kind) {
    for (const k of ['resume_pdf', 'cover_pdf']) $(k).classList.toggle('on', k === kind);
    try {
      urls[kind] = urls[kind] || blobUrl(await api(`/api/applications/${appId}/files/${kind}`));
      $('main').textContent = '';
      $('main').appendChild(Object.assign(document.createElement('iframe'), { src: urls[kind], title: kind === 'cover_pdf' ? 'Cover letter' : 'Resume' }));
    } catch (e) { message(e.message); }
  }

  try {
    if (!appId) throw new Error('No application was given to preview.');
    const a = await api(`/api/applications/${appId}`);
    const who = [a.job.title, a.job.company].filter(Boolean).join(' at ');
    document.title = `Resume: ${who || 'preview'}`;
    $('title').textContent = who || 'Resume preview';
    $('sub').textContent = [a.profile_name, a.resume_name].filter(Boolean).join(' · ');
    const files = new Set(a.files || []);
    for (const k of ['resume_pdf', 'cover_pdf']) { $(k).hidden = !files.has(k); $(k).onclick = () => show(k); }
    if (files.has('resume_docx')) {
      $('word').hidden = false;
      $('word').onclick = async () => {
        try {
          const f = await api(`/api/applications/${appId}/files/resume_docx`);
          Object.assign(document.createElement('a'), { href: blobUrl(f), download: f.filename }).click();
        } catch (e) { message(e.message); }
      };
    }
    const want = params.get('kind') === 'cover_pdf' ? 'cover_pdf' : 'resume_pdf';
    if (files.has(want)) await show(want);
    else if (files.has('resume_docx')) message('There is no PDF for this resume (the PDF conversion failed). Use Download Word to open it.');
    else message('This application has no generated resume yet.');
  } catch (e) { message(e.message); }
})();
