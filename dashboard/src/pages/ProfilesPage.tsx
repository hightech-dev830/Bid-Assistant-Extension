import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { saveBlob } from '../api/client';
import { adminApi, INFO_LINKS, INFO_PERSONAL, mailApi, type Mailbox, type ProfileChange, type ProfileWithStats } from '../api/admin';
import { useAllMailboxes, useMailAction, useProfileAction, useProfiles, useSaveProfile, useTemplates } from '../api/adminQueries';
import { MailboxesCard } from '../features/admin/MailboxesCard';
import { Icon } from '../components/Icon';
import { Empty, ErrorBox, Spinner, Tag } from '../components/ui';
import { num, timeAgo } from '../lib/format';

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';

/** The profile card's mailbox tag: how many work, or that one needs attention. */
function mailTag(boxes: Mailbox[]) {
  const used = boxes.filter((b) => b.enabled);
  if (!used.length) return null;
  const bad = used.filter((b) => b.status !== 'connected').length;
  return bad ? <Tag tone="red">Mailbox needs attention</Tag> : <Tag tone="green"><Icon name="mail" size={13} /> {used.length}</Tag>;
}

function readFile(file: File): Promise<string> {
  return new Promise((done, fail) => {
    const r = new FileReader();
    r.onload = () => done(String(r.result).split(',')[1] ?? '');
    r.onerror = () => fail(new Error('The file could not be read.'));
    r.readAsDataURL(file);
  });
}

function b64Blob(b64: string, mime: string) {
  return new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: mime });
}

/** Every profile: its details, initial resume, template and prompts; new, import, export, delete. */
export function ProfilesPage() {
  const { data: profiles, error, isLoading } = useProfiles();
  const [params, setParams] = useSearchParams();
  const selectedId = Number(params.get('id')) || profiles?.[0]?.id || 0;
  const selected = profiles?.find((p) => p.id === selectedId) ?? profiles?.[0] ?? null;
  const select = (id: number) => setParams({ id: String(id) }, { replace: true });

  const create = useProfileAction((name: string) => adminApi.createProfile(name));
  const importer = useProfileAction((data: unknown) => adminApi.importProfile(data));
  const importInput = useRef<HTMLInputElement>(null);
  const mailboxes = useAllMailboxes().data ?? [];
  const checkAll = useMailAction(() => mailApi.checkAll());

  const addProfile = () => {
    const name = window.prompt("The person's name:");
    if (name?.trim()) create.mutate(name.trim(), { onSuccess: (p) => select(p.id) });
  };
  const importFile = async (file: File) => {
    let data: unknown;
    try {
      data = JSON.parse(await file.text());
    } catch {
      window.alert('This file is not a Bid Assistant profile (not valid JSON).');
      return;
    }
    importer.mutate(data, { onSuccess: (p) => { select(p.id); window.alert(`Imported as "${p.name}".`); } });
  };

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Profiles</h1>
          <p className="muted">The people you apply for: details used on resumes and forms, the initial resume, the template and the AI prompts.</p>
        </div>
        <div className="row gap-sm">
          {mailboxes.length > 0 && (
            <button className="btn line" onClick={() => checkAll.mutate(undefined)} disabled={checkAll.isPending} title="Sign in to every mailbox now and see that each works">
              <Icon name="mail" /> {checkAll.isPending ? 'Checking mailboxes…' : 'Check all mailboxes'}
            </button>
          )}
          <button className="btn line" onClick={() => importInput.current?.click()} disabled={importer.isPending}><Icon name="upload" /> Import profile</button>
          <button className="btn" onClick={addProfile} disabled={create.isPending}><Icon name="plus" /> New profile</button>
          <input ref={importInput} type="file" accept=".json,application/json" hidden
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) importFile(f); }} />
        </div>
      </header>
      {(create.error || importer.error || checkAll.error) && <ErrorBox error={create.error ?? importer.error ?? checkAll.error} />}

      {isLoading ? <Spinner /> : error ? <ErrorBox error={error} /> : !profiles?.length ? (
        <section className="card"><Empty icon="user" title="No profiles yet">Add the person whose applications you manage, or import a profile file.</Empty></section>
      ) : (
        <div className="profiles">
          <nav className="profile-list" aria-label="Profiles">
            {profiles.map((p) => (
              <button key={p.id} className={`profile-card${p.id === selected?.id ? ' on' : ''}`} onClick={() => select(p.id)} aria-current={p.id === selected?.id}>
                <span className="avatar lg">{initials(p.name)}</span>
                <span className="profile-card-body">
                  <strong>{p.name}</strong>
                  <span className="small muted">{p.info.email || 'No email'}</span>
                  <span className="row gap-xs wrap">
                    {p.problems.length ? <Tag tone="amber">Not ready</Tag> : <Tag tone="green">Ready</Tag>}
                    <Tag>{num(p.stats.sent)} sent</Tag>
                    {p.stats.unanswered > 0 && <Tag tone="violet">{num(p.stats.unanswered)} to answer</Tag>}
                    {mailTag(mailboxes.filter((b) => b.profile_id === p.id))}
                  </span>
                </span>
              </button>
            ))}
          </nav>
          {selected && <ProfileEditor key={selected.id} profile={selected} onDeleted={() => setParams({}, { replace: true })} />}
        </div>
      )}
    </div>
  );
}

function ProfileEditor({ profile: p, onDeleted }: { profile: ProfileWithStats; onDeleted: () => void }) {
  const save = useSaveProfile();
  const upload = useProfileAction(({ file }: { file: File }) => readFile(file).then((b64) => adminApi.uploadResume(p.id, file.name, b64)));
  const remove = useProfileAction(() => adminApi.deleteProfile(p.id));
  const templates = useTemplates(p.id).data?.templates ?? [];
  const resumeInput = useRef<HTMLInputElement>(null);
  const [previewing, setPreviewing] = useState(false);

  const initial = useMemo(() => ({ name: p.name, info: { ...p.info }, deepseek_prompt: p.deepseek_prompt, claude_prompt: p.claude_prompt }), [p]);
  const [form, setForm] = useState(initial);
  // The saved profile changed (saved here, or a template change): take it, unless there are unsaved edits.
  const baseline = useRef(initial);
  useEffect(() => {
    setForm((f) => (JSON.stringify(f) === JSON.stringify(baseline.current) ? initial : f));
    baseline.current = initial;
  }, [initial]);
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const setInfo = (key: string, value: string) => setForm((f) => ({ ...f, info: { ...f.info, [key]: value } }));

  // Leaving the page with unsaved changes asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const submit = () => {
    const info = Object.fromEntries(Object.entries(form.info).map(([k, v]) => [k, (v ?? '').trim()]));
    save.mutate({ id: p.id, change: { ...form, name: form.name.trim() || p.name, info } });
  };
  const change = (c: ProfileChange) => save.mutate({ id: p.id, change: c });

  const exportProfile = async () => {
    const data = await adminApi.exportProfile(p.id);
    const name = p.name.replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '') || 'profile';
    saveBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), `${name}_bid-profile_${new Date().toISOString().slice(0, 10)}.json`);
  };
  const preview = async () => {
    const tab = window.open('', '_blank');
    setPreviewing(true);
    try {
      const f = await adminApi.previewTemplate(p.id, p.resume_template);
      const url = URL.createObjectURL(b64Blob(f.b64, f.mime));
      if (f.mime === 'application/pdf' && tab) tab.location.href = url;
      else { tab?.close(); saveBlob(b64Blob(f.b64, f.mime), f.filename); }
    } catch (e) {
      tab?.close();
      window.alert(e instanceof Error ? e.message : 'The preview could not be made.');
    } finally {
      setPreviewing(false);
    }
  };
  const del = () => {
    if (!window.confirm(`Delete ${p.name} and all of its saved answers? This cannot be undone.`)) return;
    remove.mutate(undefined, { onSuccess: onDeleted });
  };
  const template = templates.find((t) => t.id === p.resume_template);

  return (
    <div className="profile-editor">
      <section className="card">
        <div className="row between wrap">
          <div>
            <h2>{p.name}</h2>
            <p className="muted small">
              {num(p.stats.applications)} applications · {num(p.stats.sent)} sent
              {p.stats.last_application_at && ` · last ${timeAgo(p.stats.last_application_at)}`} ·{' '}
              <Link to={`/applications?profile=${p.id}`}>See applications</Link> · <Link to={`/questions?profile=${p.id}`}>Questions ({num(p.stats.unanswered)} to answer)</Link>
            </p>
          </div>
          <div className="row gap-sm">
            <button className="btn line sm" onClick={exportProfile} title="Download this profile as a file you can import later"><Icon name="download" size={16} /> Export</button>
            <button className="btn danger sm" onClick={del} disabled={remove.isPending}><Icon name="trash" size={16} /> Delete</button>
          </div>
        </div>
        {p.problems.length > 0 && (
          <div className="notice warn small"><Icon name="alert" size={16} /> Before this profile can make resumes: {p.problems.join(' ')}</div>
        )}
        {remove.error && <div className="notice danger-text small">{remove.error.message}</div>}
      </section>

      <section className="card">
        <h3>Personal info</h3>
        <p className="muted small">Used in the resume header and to fill in application forms.</p>
        <div className="form-grid">
          <label className="field wide"><span>Profile name</span><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          {INFO_PERSONAL.map(([k, l]) => (
            <label key={k} className="field"><span>{l}</span><input value={form.info[k] ?? ''} onChange={(e) => setInfo(k, e.target.value)} /></label>
          ))}
        </div>
        <h3>Links</h3>
        <div className="form-grid">
          {INFO_LINKS.map(([k, l, ph]) => (
            <label key={k} className="field"><span>{l}</span><input value={form.info[k] ?? ''} placeholder={ph} onChange={(e) => setInfo(k, e.target.value)} /></label>
          ))}
        </div>
      </section>

      <MailboxesCard profileId={p.id} profileName={p.name} />

      <div className="grid-2">
        <section className="card">
          <h3>Initial resume</h3>
          <p className="muted small">Sent with the DeepSeek prompt (step 1) as it is. Word or PDF.</p>
          <div className="row gap-sm wrap">
            <span className="file-btn static"><Icon name="file" size={16} /> {p.resume_name || 'No resume uploaded'}</span>
            <button className="btn soft sm" onClick={() => resumeInput.current?.click()} disabled={upload.isPending}>
              <Icon name="upload" size={16} /> {upload.isPending ? 'Uploading…' : p.resume_name ? 'Replace' : 'Upload'}
            </button>
            <input ref={resumeInput} type="file" accept=".docx,.pdf" hidden
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) upload.mutate({ file: f }); }} />
          </div>
          {upload.error && <span className="danger-text small">{upload.error.message}</span>}
        </section>
        <section className="card">
          <h3>Resume template</h3>
          <p className="muted small">The look of the resume and cover letter made for new applications.</p>
          <div className="row gap-sm wrap">
            <select aria-label="Resume template" value={p.resume_template} disabled={save.isPending}
              onChange={(e) => change({ resume_template: e.target.value })}>
              {templates.map((t) => <option key={t.id} value={t.id}>{t.name}{t.ats ? ' · ATS-friendly' : ''}</option>)}
            </select>
            <button className="btn line sm" onClick={preview} disabled={previewing}>{previewing ? 'Making…' : 'Preview'}</button>
            <label className="check">
              <input type="checkbox" checked={p.resume_template_mode === 'random'} disabled={save.isPending}
                onChange={(e) => change({ resume_template_mode: e.target.checked ? 'random' : 'manual' })} />
              Random for each application
            </label>
          </div>
          {template && <p className="muted small">{template.description}</p>}
        </section>
      </div>

      <div className="grid-2">
        <section className="card">
          <h3>DeepSeek prompt</h3>
          <p className="muted small">Step 1: sent with the initial resume and the job description.</p>
          <textarea className="mono prompt" rows={14} aria-label="DeepSeek prompt" value={form.deepseek_prompt}
            onChange={(e) => setForm({ ...form, deepseek_prompt: e.target.value })} />
        </section>
        <section className="card">
          <h3>Claude prompt</h3>
          <p className="muted small">Step 2: instructions for the final resume and cover letter.</p>
          <textarea className="mono prompt" rows={14} aria-label="Claude prompt" value={form.claude_prompt}
            onChange={(e) => setForm({ ...form, claude_prompt: e.target.value })} />
        </section>
      </div>

      <div className={`save-bar${dirty ? ' show' : ''}`}>
        <span>{dirty ? 'Unsaved changes' : save.isSuccess ? 'Saved' : ''}</span>
        {save.error && <span className="danger-text small">{save.error.message}</span>}
        <button className="btn line sm" onClick={() => setForm(initial)} disabled={!dirty || save.isPending}>Discard</button>
        <button className="btn sm" onClick={submit} disabled={!dirty || save.isPending}>{save.isPending ? 'Saving…' : 'Save profile'}</button>
      </div>
    </div>
  );
}
