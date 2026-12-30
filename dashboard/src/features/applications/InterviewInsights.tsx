import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useJobLinksMeta } from '../../api/queries';
import type { InterviewStats, RateRow } from '../../api/tracker';
import { useInterviewStats } from '../../api/trackerQueries';
import { ErrorBox, Spinner, Tag } from '../../components/ui';
import { num, shortDate } from '../../lib/format';
import { BarList } from '../overview/charts';
import { STATUS_LABEL } from './constants';

const PERIODS = [{ value: 0, label: 'All time' }, { value: 90, label: 'Last 90 days' }, { value: 30, label: 'Last 30 days' }, { value: 14, label: 'Last 14 days' }];

/** 1.7%, 12%: a decimal while small, so low rates can be told apart. */
export function pct(rate: number | null | undefined) {
  if (rate === null || rate === undefined) return '—';
  const p = rate * 100;
  return `${p > 0 && p < 10 ? p.toFixed(1) : Math.round(p)}%`;
}

function Tile({ label, value, hint, to }: { label: string; value: string; hint?: string; to?: string }) {
  const body = (
    <>
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      {hint && <span className="stat-hint">{hint}</span>}
    </>
  );
  return to ? <Link className="stat" to={to}>{body}</Link> : <div className="stat">{body}</div>;
}

/** Interview rate per group: a bar for the rate (scaled to the highest shown), the rate, and interviews of sent. */
function RateTable({ title, note, rows, few, limit = 0 }: { title: string; note?: string; rows: RateRow[]; few: number; limit?: number }) {
  const [all, setAll] = useState(false);
  const shown = limit && !all ? rows.slice(0, limit) : rows;
  const max = Math.max(0.0001, ...rows.map((r) => r.rate ?? 0));
  return (
    <section className="card">
      <h3>{title}</h3>
      {note && <p className="muted small">{note}</p>}
      {rows.length === 0 ? <p className="muted small">Nothing sent in this period.</p> : (
        <ul className="ratelist">
          {shown.map((r) => {
            const label = r.to ? <Link to={r.to}>{r.label}</Link> : r.label;
            return (
              <li key={r.label} className={r.few ? 'few' : ''} title={`${r.label}: ${r.interviews} interview${r.interviews === 1 ? '' : 's'}${r.offers ? `, ${r.offers} offer${r.offers === 1 ? '' : 's'}` : ''} from ${r.sent} sent${r.few ? ` (fewer than ${few}: the rate says little)` : ''}`}>
                <span className="ratelist-label">{label}</span>
                <span className="barlist-track">{(r.rate ?? 0) > 0 && <span className="barlist-bar" style={{ width: `${((r.rate ?? 0) / max) * 100}%` }} />}</span>
                <span className="ratelist-rate mono">{pct(r.rate)}</span>
                <span className="ratelist-n muted small">{r.interviews} of {num(r.sent)}</span>
              </li>
            );
          })}
        </ul>
      )}
      {limit > 0 && rows.length > limit && (
        <button className="btn soft sm self-start" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${rows.length}`}</button>
      )}
    </section>
  );
}

/** Interview rate of the applications sent each week (by the week they were sent). */
function WeeklyRate({ weeks }: { weeks: InterviewStats['weekly'] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(0.0001, ...weeks.map((w) => w.rate ?? 0));
  return (
    <figure className="daily wrate">
      <div className="daily-plot" onMouseLeave={() => setHover(null)}>
        {weeks.map((w, i) => (
          <button key={w.week} className="daily-col" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
            aria-label={`Week of ${shortDate(w.week + 'T12:00')}: ${w.interviews} interviews from ${w.sent} sent, ${pct(w.rate)}`}>
            {w.sent > 0 && <span className="wrate-value mono" style={{ bottom: `${((w.rate ?? 0) / max) * 100}%` }}>{pct(w.rate)}</span>}
            <span className={`daily-bar${!w.rate ? ' zero' : ''}${w.few ? ' few' : ''}`} style={{ height: `${((w.rate ?? 0) / max) * 100}%` }} />
            {hover === i && (
              <span className={`tip${i > weeks.length / 2 ? ' left' : ''}`}>
                Week of {shortDate(w.week + 'T12:00')}: <strong>{w.interviews}</strong> of {num(w.sent)} sent
              </span>
            )}
          </button>
        ))}
      </div>
      <div className="wrate-axis muted small">
        {weeks.map((w) => <span key={w.week}>{shortDate(w.week + 'T12:00')}</span>)}
      </div>
    </figure>
  );
}

/** How often applications lead to interviews, and where they do more often. */
export function InterviewInsights() {
  const [days, setDays] = useState(0);
  const [profileId, setProfileId] = useState(0);
  const profiles = useJobLinksMeta().data?.profiles ?? [];
  const { data, error, isLoading, isPlaceholderData } = useInterviewStats(days, profileId);

  const head = (
    <div className="row between wrap">
      <h2 className="section-title">Interview rate</h2>
      <div className="row gap-sm wrap">
        <select aria-label="Period (by date sent)" value={days} onChange={(e) => setDays(Number(e.target.value))}>
          {PERIODS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
        </select>
        <select aria-label="Profile" value={profileId} onChange={(e) => setProfileId(Number(e.target.value))}>
          <option value={0}>All profiles</option>
          {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </div>
    </div>
  );
  if (error) return <>{head}<ErrorBox error={error} /></>;
  if (isLoading || !data) return <>{head}<Spinner /></>;
  const t = data.totals;
  const wait = data.time_to_interview;
  const funnelMax = Math.max(1, t.sent);

  return (
    <div className={`stack gap-lg${isPlaceholderData ? ' stale' : ''}`}>
      {head}
      <div className="stats">
        <Tile label="Interview rate" value={pct(t.interview_rate)} to="/applications?group=interview,offer"
          hint={`${num(t.interviews)} of ${num(t.sent)} sent${t.sent_per_interview ? ` · 1 in ${t.sent_per_interview}` : ''}`} />
        <Tile label="Answer rate" value={pct(t.response_rate)} hint={`${num(t.answered)} answered: interview, offer or rejection`} />
        <Tile label="Offers" value={num(t.offers)} to="/applications?group=offer" hint={t.interviews ? `${pct(t.offer_rate)} of interviews` : 'No interviews yet'} />
        <Tile label="Rejected" value={pct(t.rejection_rate)} to="/applications?group=rejected" hint={`${num(t.rejected)} of ${num(t.sent)} sent`} />
        <Tile label="Days to interview" value={wait.median === null ? '—' : `${wait.median}`}
          hint={wait.count ? `Median · fastest ${wait.min}, slowest ${wait.max} days` : 'From sent to the interview status'} />
        <Tile label="No answer yet" value={num(t.no_answer)} to="/applications?group=applied" hint={`${pct(t.sent ? t.no_answer / t.sent : null)} of sent`} />
      </div>

      <div className="grid-3">
        <section className="card">
          <h3>From sent to offer</h3>
          <ul className="funnel">
            {data.funnel.map((f, i) => (
              <li key={f.label}>
                <span className="funnel-label">{f.label}</span>
                <span className="barlist-track"><span className="barlist-bar" style={{ width: `${Math.max(f.count ? 0.6 : 0, (f.count / funnelMax) * 100)}%` }} /></span>
                <span className="mono funnel-value">{num(f.count)}</span>
                <span className="muted small funnel-pct">{i === 0 ? '' : pct(t.sent ? f.count / t.sent : null)}</span>
              </li>
            ))}
          </ul>
          <p className="muted small">Percent of the applications sent. An interview counts even if a rejection came after it.</p>
        </section>
        <section className="card">
          <h3>Time to interview</h3>
          {wait.count ? <BarList rows={wait.buckets.map((b) => ({ label: b.label, value: b.count }))} />
            : <p className="muted small">No interviews in this period yet.</p>}
          <p className="muted small">Days from sending to setting the status to Interview, so set it when the invitation comes.</p>
        </section>
        <section className="card">
          <h3>By week sent</h3>
          {data.weekly.some((w) => w.sent) ? <WeeklyRate weeks={data.weekly} /> : <p className="muted small">Nothing sent in this period.</p>}
          <p className="muted small">Interview rate of each week's applications. Recent weeks may still get answers.</p>
        </section>
      </div>

      <div className="grid-2">
        {!profileId && <RateTable title="By profile" rows={data.by_profile} few={data.few} />}
        <RateTable title="By platform" rows={data.by_platform} few={data.few} limit={8} note="Where the job was posted; platforms with fewer than 3 applications are in Other." />
        <RateTable title="By way of applying" rows={data.by_how} few={data.few} />
        <RateTable title="By seniority in the job title" rows={data.by_seniority} few={data.few} />
        <RateTable title="By resume template" rows={data.by_template} few={data.few} limit={8} note="Templates with fewer than 3 applications are in Other." />
      </div>
      <p className="muted small">Faded rows have fewer than {data.few} applications: their rate can change a lot with one answer.</p>

      <section className="card flush">
        <div className="card-head">
          <h3>Interviews</h3>
          <span className="muted small">{data.interviews.length ? `${data.interviews.length} in this period` : ''}</span>
        </div>
        {data.interviews.length === 0 ? (
          <p className="muted small card-pad">No interviews yet in this period. Set an application's status to Interview on the Applications page when one comes.</p>
        ) : (
          <div className="table-wrap">
            <table className="table runs">
              <thead>
                <tr><th>Job</th><th>Profile</th><th>Platform</th><th>Sent</th><th>Interview</th><th className="num">Days</th><th>Now</th></tr>
              </thead>
              <tbody>
                {data.interviews.map((r) => (
                  <tr key={r.id}>
                    <td><Link to={`/applications?open=${r.id}`}><strong>{r.company}</strong></Link><div className="muted small">{r.title}</div></td>
                    <td className="nowrap">{r.profile_name}</td>
                    <td className="nowrap">{r.platform}</td>
                    <td className="nowrap">{r.sent_at ? shortDate(r.sent_at) : '—'}</td>
                    <td className="nowrap">{r.interview_at ? shortDate(r.interview_at) : '—'}</td>
                    <td className="num">{r.days ?? '—'}</td>
                    <td><Tag tone={r.status === 'offer' ? 'green' : r.status === 'rejected' ? 'red' : 'violet'}>{STATUS_LABEL[r.status]}</Tag></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
