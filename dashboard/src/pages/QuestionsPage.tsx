import { Fragment, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { adminApi, ANSWER_TYPES, type AnswerType, type NewQuestion, type Question } from '../api/admin';
import { useQuestionAction, useQuestions, useSetAnswer } from '../api/adminQueries';
import { Drawer } from '../components/Drawer';
import { Icon } from '../components/Icon';
import { Empty, ErrorBox, Spinner, Tag } from '../components/ui';
import { AnswerEditor } from '../features/admin/AnswerEditor';
import { firstName } from '../features/jobLinks/useProfileChoice';
import { num } from '../lib/format';

const TYPE_LABEL: Record<string, string> = Object.fromEntries(ANSWER_TYPES);
const CHOICE_TYPES: AnswerType[] = ['select', 'multiselect'];

/** Every profile's form questions in one table: a row per question, a column per profile. */
export function QuestionsPage() {
  const { data, error, isLoading } = useQuestions();
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? '';
  const set = (k: string, v: string) => setParams((prev) => { const n = new URLSearchParams(prev); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });

  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Question | 'new' | null>(null);
  const setAnswer = useSetAnswer();
  const copy = useQuestionAction(({ key, from }: { key: string; from: number }) => adminApi.copyAnswer(key, from));
  const remove = useQuestionAction((key: string) => adminApi.deleteQuestion(key));

  const profileFilter = Number(get('profile')) || 0;
  const columns = useMemo(() => (data?.profiles ?? []).filter((p) => !profileFilter || p.id === profileFilter), [data, profileFilter]);
  const todo = get('todo') === '1';
  const category = get('category');

  const shown = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    return (data?.questions ?? []).filter((q) => {
      if (category && q.category !== category) return false;
      // Unanswered: a shown profile has the question with no answer.
      if (todo && !columns.some((p) => q.answers[p.id] && !q.answers[p.id].answer)) return false;
      if (profileFilter && !q.answers[profileFilter]) return false;
      if (!words.length) return true;
      const text = `${q.question} ${Object.values(q.answers).map((a) => a.answer).join(' ')}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [data, search, category, todo, columns, profileFilter]);

  const unanswered = (pid: number) => (data?.questions ?? []).filter((q) => q.answers[pid] && !q.answers[pid].answer).length;
  const groups = useMemo(() => {
    const out: [string, Question[]][] = [];
    for (const q of shown) {
      const last = out[out.length - 1];
      if (last && last[0] === q.category) last[1].push(q);
      else out.push([q.category, [q]]);
    }
    return out;
  }, [shown]);

  const copyFrom = (q: Question, pid: number, name: string) => {
    const empty = (data?.profiles ?? []).filter((p) => p.id !== pid && !q.answers[p.id]?.answer).length;
    if (!empty) return window.alert('Every other profile already has an answer to this question.');
    if (window.confirm(`Give ${empty} other profile${empty > 1 ? 's' : ''} ${name}'s answer "${q.answers[pid].answer}"? Answers they already have are kept.`)) {
      copy.mutate({ key: q.key, from: pid });
    }
  };
  const del = (q: Question) => {
    const n = Object.keys(q.answers).length + (q.shared ? 1 : 0);
    if (window.confirm(`Delete "${q.question}" from ${n} profile${n > 1 ? 's' : ''}? Autofill will ask it again when a form has it.`)) remove.mutate(q.key);
  };

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Questions</h1>
          <p className="muted">
            The answers autofill puts into application forms, for every profile. New questions found on forms are added here to answer once.
            Choices save on click; typed answers save when you leave the field.
          </p>
        </div>
        <button className="btn" onClick={() => setEditing('new')}><Icon name="plus" /> Add question</button>
      </header>

      {data && (
        <div className="stats">
          {data.profiles.map((p) => (
            <button key={p.id} className={`stat${profileFilter === p.id ? ' on' : ''}`} onClick={() => set('profile', profileFilter === p.id ? '' : String(p.id))}>
              <span className="stat-label">{p.name}</span>
              <span className="stat-value">{num(unanswered(p.id))}</span>
              <span className="stat-hint">to answer · {num(data.questions.filter((q) => q.answers[p.id]).length)} questions</span>
            </button>
          ))}
        </div>
      )}

      <div className="filters">
        <label className="search">
          <Icon name="search" />
          <input type="search" placeholder="Search questions and answers…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <select aria-label="Profile" value={get('profile')} onChange={(e) => set('profile', e.target.value)}>
          <option value="">All profiles side by side</option>
          {data?.profiles.map((p) => <option key={p.id} value={p.id}>{p.name} only</option>)}
        </select>
        <select aria-label="Category" value={category} onChange={(e) => set('category', e.target.value)}>
          <option value="">All categories</option>
          {data?.categories.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <label className="check">
          <input type="checkbox" checked={todo} onChange={(e) => set('todo', e.target.checked ? '1' : '')} />
          Only unanswered
        </label>
        <span className="muted small">{num(shown.length)} of {num(data?.questions.length ?? 0)} questions</span>
      </div>
      {(setAnswer.error || copy.error || remove.error) && <ErrorBox error={setAnswer.error ?? copy.error ?? remove.error} />}

      {isLoading ? <Spinner /> : error ? <ErrorBox error={error} /> : !shown.length ? (
        <section className="card"><Empty icon="help" title={todo ? 'Every question has an answer' : 'No questions match'} /></section>
      ) : (
        <section className="card flush">
          <div className="table-wrap">
            <table className="table qtable">
              <thead>
                <tr>
                  <th className="col-q">Question</th>
                  {columns.map((p) => <th key={p.id} className="col-a">{p.name}</th>)}
                  <th className="col-actions" />
                </tr>
              </thead>
              <tbody>
                {groups.map(([cat, rows]) => (
                  <Fragment key={cat}>
                    <tr className="group-row"><td colSpan={columns.length + 2}>{cat} <span className="muted">· {rows.length}</span></td></tr>
                    {rows.map((q) => (
                      <tr key={q.key}>
                        <td className="col-q">
                          <div className="qtext">{q.question}</div>
                          <div className="row gap-xs wrap">
                            <Tag>{TYPE_LABEL[q.type] ?? q.type}</Tag>
                            {q.shared && <Tag tone="violet" >Shared: {q.shared.answer || '—'}</Tag>}
                          </div>
                        </td>
                        {columns.map((p) => {
                          const cell = q.answers[p.id];
                          if (!cell) {
                            return (
                              <td key={p.id} className="col-a">
                                <button className="btn soft sm" title={`Add this question to ${p.name}`}
                                  onClick={() => setAnswer.mutate({ profileId: p.id, key: q.key, answer: '' })}>
                                  <Icon name="plus" size={14} /> Add for {firstName(p.name)}
                                </button>
                              </td>
                            );
                          }
                          return (
                            <td key={p.id} className={`col-a${cell.answer ? '' : ' unanswered'}`}>
                              <div className="acell">
                                <AnswerEditor type={q.type} options={q.options} value={cell.answer} label={`${p.name}: ${q.question}`}
                                  onCommit={(answer) => setAnswer.mutate({ profileId: p.id, key: q.key, answer })} />
                                {cell.answer && data!.profiles.length > 1 && (
                                  <button className="icon-btn sm" title={`Give the other profiles this answer (where they have none)`}
                                    aria-label="Copy to other profiles" onClick={() => copyFrom(q, p.id, p.name)}>
                                    <Icon name="copy" size={15} />
                                  </button>
                                )}
                              </div>
                            </td>
                          );
                        })}
                        <td className="col-actions">
                          <div className="actions">
                            <button className="icon-btn" title="Edit the question" aria-label={`Edit ${q.question}`} onClick={() => setEditing(q)}><Icon name="edit" /></button>
                            <button className="icon-btn danger" title="Delete the question" aria-label={`Delete ${q.question}`} onClick={() => del(q)}><Icon name="trash" /></button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {data && (
        <QuestionForm open={editing !== null} question={editing === 'new' ? null : editing} profiles={data.profiles} categories={data.categories}
          onClose={() => setEditing(null)} />
      )}
    </div>
  );
}

/** Adds a question to chosen profiles, or changes one for every profile that has it. */
function QuestionForm({ open, question, profiles, categories, onClose }: {
  open: boolean; question: Question | null; profiles: { id: number; name: string }[]; categories: string[]; onClose: () => void;
}) {
  const [text, setText] = useState('');
  const [type, setType] = useState<AnswerType>('text');
  const [options, setOptions] = useState('');
  const [category, setCategory] = useState('Your questions');
  const [targets, setTargets] = useState<number[]>([]);
  const [opened, setOpened] = useState<Question | null | undefined>(undefined);
  if (open && opened !== question) {
    setOpened(question);
    setText(question?.question ?? '');
    setType(question?.type ?? 'text');
    setOptions((question?.options ?? []).join('\n'));
    setCategory(question?.category ?? 'Your questions');
    setTargets(profiles.map((p) => p.id));
  }
  const save = useQuestionAction(async () => {
    const opts = CHOICE_TYPES.includes(type) ? options.split('\n').map((o) => o.trim()).filter(Boolean) : [];
    if (question) return adminApi.editQuestion(question.key, { question: text, type, options: opts, category });
    const q: NewQuestion = { question: text, type, options: opts, category, profile_ids: targets };
    return adminApi.addQuestion(q);
  });
  const close = () => { setOpened(undefined); save.reset(); onClose(); };
  const valid = text.trim() && (!CHOICE_TYPES.includes(type) || options.trim()) && (question || targets.length);

  return (
    <Drawer open={open} onClose={close} label={question ? 'Edit question' : 'Add question'}>
      <div className="detail">
        <header className="detail-head">
          <h2>{question ? 'Edit question' : 'Add question'}</h2>
          <p className="muted small">{question ? `Changes it for every profile that has it (${Object.keys(question.answers).length}). Answers are kept.` : 'Word it as forms do, so autofill can match it.'}</p>
        </header>
        <label className="field"><span>Question</span><textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} /></label>
        <div className="form-grid">
          <label className="field"><span>Answer type</span>
            <select value={type} onChange={(e) => setType(e.target.value as AnswerType)}>
              {ANSWER_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>
          <label className="field"><span>Category</span>
            <select value={category} onChange={(e) => setCategory(e.target.value)}>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
        </div>
        {CHOICE_TYPES.includes(type) && (
          <label className="field"><span>Choices, one per line</span><textarea rows={5} value={options} onChange={(e) => setOptions(e.target.value)} /></label>
        )}
        {!question && (
          <fieldset className="field">
            <span>Add to</span>
            <div className="row gap-sm wrap">
              {profiles.map((p) => (
                <label key={p.id} className="check">
                  <input type="checkbox" checked={targets.includes(p.id)}
                    onChange={(e) => setTargets(e.target.checked ? [...targets, p.id] : targets.filter((t) => t !== p.id))} />
                  {p.name}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <div className="row gap-sm">
          <button className="btn" disabled={!valid || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: close })}>
            {save.isPending ? 'Saving…' : question ? 'Save question' : 'Add question'}
          </button>
          <button className="btn line" onClick={close}>Cancel</button>
          {save.error && <span className="danger-text small">{save.error.message}</span>}
        </div>
      </div>
    </Drawer>
  );
}
