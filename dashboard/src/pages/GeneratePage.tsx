import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { saveBlob } from '../api/client';
import { generatorApi, type GeneratedDoc, type GeneratedDocFull, type GenFileKind } from '../api/generator';
import { useCreateDoc, useDocAction, useFileUrl, useGeneratedDoc, useGeneratedDocs } from '../api/generatorQueries';
import { useProfiles, useTemplates } from '../api/adminQueries';
import { Icon } from '../components/Icon';
import { Empty, ErrorBox, Spinner, Tag } from '../components/ui';
import { duration, timeAgo } from '../lib/format';

const STEPS: { stage: string; label: string }[] = [
  { stage: 'drafting', label: 'First draft from the initial resume' },
  { stage: 'writing', label: 'Final resume and cover letter' },
  { stage: 'documents', label: 'Word and PDF files' },
];
const STATUS_TAG: Record<string, { tone: 'green' | 'red' | 'violet' | 'amber' | 'plain'; label: string }> = {
  generating: { tone: 'violet', label: 'Generating' },
  done: { tone: 'green', label: 'Ready' },
  error: { tone: 'red', label: 'Failed' },
  stopped: { tone: 'plain', label: 'Stopped' },
};
const DOC_NAME: Record<string, string> = { resume_docx: 'Resume', cover_docx: 'Cover_Letter' };

/** Downloads a generated Word file under the name it has on disk. */
async function download(doc: GeneratedDoc | GeneratedDocFull, kind: 'resume_docx' | 'cover_docx') {
  try {
    const blob = await generatorApi.file(doc.id, kind);
    const known = 'file_names' in doc ? doc.file_names[kind] : undefined;
    saveBlob(blob, known || `${doc.profile_name.trim().replace(/\s+/g, '_')}_${DOC_NAME[kind]}.docx`);
  } catch (e) {
    window.alert(e instanceof Error ? e.message : 'The file could not be downloaded.');
  }
}

async function openFolder(id: number) {
  try {
    await generatorApi.openFolder(id);
  } catch (e) {
    window.alert(e instanceof Error ? e.message : 'The folder could not be opened.');
  }
}

interface Form { profileId: number; template: string; title: string; company: string; description: string }
const EMPTY: Form = { profileId: 0, template: '', title: '', company: '', description: '' };

/** A resume and cover letter for any job, typed in: pick the profile, paste the job, then preview and download. */
export function GeneratePage() {
  const [params, setParams] = useSearchParams();
  const selected = Number(params.get('id')) || null;
  const select = (id: number | null) =>
    setParams((prev) => { const n = new URLSearchParams(prev); if (id) n.set('id', String(id)); else n.delete('id'); return n; });

  const profiles = useProfiles();
  const [form, setForm] = useState<Form>(EMPTY);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  // The first ready profile until one is chosen.
  useEffect(() => {
    if (!form.profileId && profiles.data?.length) {
      set('profileId', (profiles.data.find((p) => !p.problems.length) ?? profiles.data[0]).id);
    }
  }, [profiles.data, form.profileId]);
  const profile = profiles.data?.find((p) => p.id === form.profileId);
  const templates = useTemplates(form.profileId);
  const own = templates.data?.templates.find((t) => t.id === profile?.resume_template);
  const ownLabel = profile?.resume_template_mode === 'random' ? 'random each time' : own?.name ?? 'Modern';

  const create = useCreateDoc();
  const descriptionShort = form.description.trim().length < 50;
  const canGenerate = !!profile && !profile.problems.length && form.title.trim() && !descriptionShort && !create.isPending;
  const generate = () =>
    create.mutate(
      { profile_id: form.profileId, title: form.title.trim(), company: form.company.trim(), description: form.description.trim(), template: form.template },
      { onSuccess: (doc) => select(doc.id) },
    );
  const reuse = (d: GeneratedDocFull) =>
    setForm({ profileId: d.profile_id, template: d.template, title: d.title, company: d.company, description: d.description });

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Generate resume</h1>
          <p className="muted">
            A resume and cover letter for any job: choose the profile, enter the job title and paste the description.
            The same AI steps and templates as the extension; the files are also saved in the profile's folder.
          </p>
        </div>
      </header>

      <div className="gen">
        <section className="card gen-form">
          <h2>Job</h2>
          <div className="form-grid">
            <label className="field">
              <span>Profile</span>
              <select value={form.profileId || ''} onChange={(e) => setForm((f) => ({ ...f, profileId: Number(e.target.value), template: '' }))}>
                {profiles.data?.map((p) => <option key={p.id} value={p.id}>{p.name}{p.problems.length ? ' (not ready)' : ''}</option>)}
              </select>
            </label>
            <label className="field">
              <span>Template</span>
              <select value={form.template} onChange={(e) => set('template', e.target.value)}>
                <option value="">Profile's setting ({ownLabel})</option>
                <option value="random">Random</option>
                {templates.data?.templates.map((t) => <option key={t.id} value={t.id}>{t.name}{t.ats ? ' · ATS-friendly' : ''}</option>)}
              </select>
            </label>
          </div>
          {profile && profile.problems.length > 0 && (
            <p className="notice warn small"><Icon name="alert" size={16} /> {profile.name} is not ready: {profile.problems.join(' ')} Fix it on the Profiles page.</p>
          )}
          <label className="field">
            <span>Job title</span>
            <input value={form.title} onChange={(e) => set('title', e.target.value)} placeholder="Senior Software Engineer" />
          </label>
          <label className="field">
            <span>Company <span className="muted">(optional, used in the cover letter and folder name)</span></span>
            <input value={form.company} onChange={(e) => set('company', e.target.value)} placeholder="Acme Inc." />
          </label>
          <label className="field">
            <span>Job description</span>
            <textarea rows={14} value={form.description} onChange={(e) => set('description', e.target.value)}
              placeholder="Paste the whole job description: responsibilities, requirements, nice to haves…" />
          </label>
          <div className="row gap-sm wrap">
            <button className="btn" disabled={!canGenerate} onClick={generate}>
              <Icon name="sparkle" /> {create.isPending ? 'Starting…' : 'Generate'}
            </button>
            {(form.title || form.description) && <button className="btn line" onClick={() => setForm((f) => ({ ...EMPTY, profileId: f.profileId }))}>Clear</button>}
            {form.description && descriptionShort && <span className="muted small">Paste the whole description.</span>}
            {create.error && <span className="danger-text small">{create.error.message}</span>}
          </div>
        </section>

        <Result id={selected} onReuse={reuse} />
      </div>

      <History selected={selected} onSelect={select} />
    </div>
  );
}

function Result({ id, onReuse }: { id: number | null; onReuse: (d: GeneratedDocFull) => void }) {
  const { data: doc, error, isLoading } = useGeneratedDoc(id);
  const [tab, setTab] = useState<'resume' | 'cover'>('resume');
  const stop = useDocAction((docId: number) => generatorApi.stop(docId));
  const [, tick] = useState(0);
  useEffect(() => {
    if (doc?.status !== 'generating') return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [doc?.status]);

  if (!id) {
    return (
      <section className="card gen-result">
        <Empty icon="file" title="The resume and cover letter appear here">
          <p className="muted small">Generating takes a minute or two. You can leave the page; it keeps going.</p>
        </Empty>
      </section>
    );
  }
  if (isLoading) return <section className="card gen-result"><Spinner /></section>;
  if (error || !doc) return <section className="card gen-result"><ErrorBox error={error} /></section>;

  const status = STATUS_TAG[doc.status];
  const step = STEPS.findIndex((s) => s.stage === doc.stage);
  const pdf: GenFileKind = tab === 'resume' ? 'resume_pdf' : 'cover_pdf';
  return (
    <section className="card gen-result">
      <header className="gen-head">
        <div className="stack gap-xs">
          <h2>{doc.title}{doc.company && <span className="muted"> · {doc.company}</span>}</h2>
          <div className="row gap-xs wrap small muted">
            <Tag tone={status.tone}>{status.label}</Tag>
            <span>{doc.profile_name}</span>
            {doc.template_name && <span>· {doc.template_name} template</span>}
            <span>· {doc.status === 'generating' ? `${duration(doc.created_at, new Date().toISOString())} so far` : timeAgo(doc.created_at)}</span>
          </div>
        </div>
        <button className="btn line sm" onClick={() => onReuse(doc)} title="Put this job in the form to change it and generate again">
          <Icon name="edit" size={16} /> Edit and redo
        </button>
      </header>

      {doc.status === 'generating' && (
        <div className="gen-progress">
          <ol className="steps">
            {STEPS.map((s, i) => (
              <li key={s.stage} className={i < step ? 'done' : i === step ? 'now' : ''}>
                <span className="step-dot">{i < step ? <Icon name="check" size={14} /> : i + 1}</span>
                {s.label}
              </li>
            ))}
          </ol>
          <button className="btn line sm" disabled={stop.isPending} onClick={() => stop.mutate(doc.id)}>
            <Icon name="stop" size={14} /> {stop.isPending || stop.isSuccess ? 'Stopping after this step…' : 'Stop'}
          </button>
        </div>
      )}
      {doc.status === 'error' && <p className="notice danger-text small">{doc.error}</p>}
      {doc.status === 'stopped' && <p className="muted small">Stopped before the files were made.</p>}

      {doc.status === 'done' && (
        <>
          {doc.warnings.length > 0 && <p className="notice warn small"><Icon name="alert" size={16} /> {doc.warnings.join('. ')}</p>}
          <div className="row between wrap">
            <div className="tabs" role="tablist" aria-label="Document">
              <button role="tab" aria-selected={tab === 'resume'} className={tab === 'resume' ? 'active' : ''} onClick={() => setTab('resume')}>Resume</button>
              <button role="tab" aria-selected={tab === 'cover'} className={tab === 'cover' ? 'active' : ''} onClick={() => setTab('cover')}>Cover letter</button>
            </div>
            <div className="row gap-xs wrap">
              <button className="btn sm" disabled={!doc.files.includes('resume_docx')} onClick={() => download(doc, 'resume_docx')}>
                <Icon name="download" size={16} /> Resume .docx
              </button>
              <button className="btn soft sm" disabled={!doc.files.includes('cover_docx')} onClick={() => download(doc, 'cover_docx')}>
                <Icon name="download" size={16} /> Cover letter .docx
              </button>
              <button className="icon-btn" title={doc.output_dir} aria-label="Open the folder" onClick={() => openFolder(doc.id)}>
                <Icon name="folder" />
              </button>
            </div>
          </div>
          <Preview doc={doc} kind={pdf} />
        </>
      )}
    </section>
  );
}

/** The PDF made with the Word file; the cover letter's text when there is no PDF (no Word or LibreOffice to convert). */
function Preview({ doc, kind }: { doc: GeneratedDocFull; kind: GenFileKind }) {
  const has = doc.files.includes(kind);
  const { url, error, isLoading } = useFileUrl(doc.id, kind, has);
  if (!has) {
    return kind === 'cover_pdf' && doc.cover_letter ? (
      <div className="gen-text">{doc.cover_letter}</div>
    ) : (
      <Empty icon="file" title="No PDF to preview">
        <p className="muted small">The PDF could not be made on this computer. Download the Word file to see it.</p>
      </Empty>
    );
  }
  if (isLoading) return <Spinner label="Loading the preview" />;
  if (error || !url) return <ErrorBox error={error} />;
  return <iframe className="gen-preview" title={kind === 'resume_pdf' ? 'Resume preview' : 'Cover letter preview'} src={`${url}#navpanes=0&view=FitH`} />;
}

function History({ selected, onSelect }: { selected: number | null; onSelect: (id: number | null) => void }) {
  const { data, error, isLoading } = useGeneratedDocs();
  const remove = useDocAction(({ id, files }: { id: number; files: boolean }) => generatorApi.remove(id, files));
  const del = (d: GeneratedDoc) => {
    if (!window.confirm(`Remove "${d.title}" for ${d.profile_name} from this list?`)) return;
    const files = !!d.output_dir && window.confirm(`Also delete its folder and files?\n${d.output_dir}\n\nCancel keeps the files.`);
    remove.mutate({ id: d.id, files }, { onSuccess: () => selected === d.id && onSelect(null) });
  };
  if (isLoading) return null;
  if (error) return <ErrorBox error={error} />;
  if (!data?.docs.length) return null;
  return (
    <>
    <h2 className="section-title">Generated</h2>
    <section className="card flush">
      <div className="table-wrap">
        <table className="table gen-history">
          <thead><tr><th>Job</th><th>Profile</th><th>Status</th><th>Made</th><th className="col-actions">Files</th></tr></thead>
          <tbody>
            {data.docs.map((d) => {
              const s = STATUS_TAG[d.status];
              return (
                <tr key={d.id} className={d.id === selected ? 'selected' : ''} onClick={() => onSelect(d.id)}>
                  <td>
                    <div className="job-title">{d.title}</div>
                    {d.company && <div className="muted small">{d.company}</div>}
                  </td>
                  <td className="nowrap">{d.profile_name}</td>
                  <td><Tag tone={s.tone}>{s.label}</Tag></td>
                  <td className="nowrap muted small" title={d.created_at ?? ''}>{timeAgo(d.created_at)}</td>
                  <td className="col-actions" onClick={(e) => e.stopPropagation()}>
                    <div className="actions">
                      <button className="icon-btn" disabled={!d.files.includes('resume_docx')} title="Download the resume (.docx)" aria-label={`Download the resume for ${d.title}`} onClick={() => download(d, 'resume_docx')}><Icon name="download" /></button>
                      <button className="icon-btn" disabled={!d.files.includes('cover_docx')} title="Download the cover letter (.docx)" aria-label={`Download the cover letter for ${d.title}`} onClick={() => download(d, 'cover_docx')}><Icon name="mail" /></button>
                      <button className="icon-btn" disabled={!d.output_dir} title="Open the folder" aria-label={`Open the folder for ${d.title}`} onClick={() => openFolder(d.id)}><Icon name="folder" /></button>
                      <button className="icon-btn danger" disabled={d.status === 'generating'} title="Remove" aria-label={`Remove ${d.title}`} onClick={() => del(d)}><Icon name="trash" /></button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
    </>
  );
}
