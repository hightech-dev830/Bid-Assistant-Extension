import { useEffect, useState } from 'react';
import type { AnswerType } from '../../api/admin';

/** A typed answer, as the extension's answer editor: choices save on click, typed answers on Enter or leaving the field.
 * Several choices are stored joined by "; ". */
export function AnswerEditor({ type, options, value, onCommit, label, disabled }: {
  type: AnswerType; options: string[]; value: string; onCommit: (v: string) => void; label: string; disabled?: boolean;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const choices = type === 'boolean' ? ['Yes', 'No'] : options;

  if (type === 'boolean' || type === 'multiselect' || (type === 'select' && choices.length <= 4)) {
    const multi = type === 'multiselect';
    const picked = value ? (multi ? value.split('; ') : [value]) : [];
    const toggle = (c: string) => {
      const next = picked.includes(c) ? picked.filter((x) => x !== c) : multi ? [...picked, c] : [c];
      onCommit(next.join('; '));
    };
    return (
      <div className="achips" role="group" aria-label={label}>
        {[...new Set([...choices, ...picked])].map((c) => (
          <button key={c} type="button" className={picked.includes(c) ? 'on' : ''} aria-pressed={picked.includes(c)} disabled={disabled} onClick={() => toggle(c)}>
            {c}
          </button>
        ))}
      </div>
    );
  }
  if (type === 'select') {
    const extra = value && !choices.includes(value) ? [value] : [];
    return (
      <select className="aselect" aria-label={label} value={value} disabled={disabled} onChange={(e) => onCommit(e.target.value)}>
        <option value="">Choose an answer</option>
        {[...choices, ...extra].map((c) => <option key={c} value={c}>{c}</option>)}
      </select>
    );
  }
  const commit = () => draft.trim() !== value && onCommit(draft.trim());
  const dirty = draft.trim() !== value;
  if (type === 'textarea') {
    return (
      <textarea className={`ainput${dirty ? ' dirty' : ''}`} rows={2} aria-label={label} placeholder="Type the answer" value={draft} disabled={disabled}
        onChange={(e) => setDraft(e.target.value)} onBlur={commit} />
    );
  }
  return (
    <input className={`ainput${dirty ? ' dirty' : ''}`} aria-label={label} placeholder="Type the answer" value={draft} disabled={disabled}
      type={type === 'number' ? 'number' : type === 'date' ? 'date' : 'text'}
      onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
  );
}
