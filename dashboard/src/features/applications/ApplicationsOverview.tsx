import { Link } from 'react-router-dom';
import { useTrackerStats } from '../../api/trackerQueries';
import { ErrorBox } from '../../components/ui';
import { num } from '../../lib/format';
import { DailyBars } from '../overview/charts';

function Stat({ label, value, to, hint }: { label: string; value: number; to: string; hint?: string }) {
  return (
    <Link className="stat" to={to}>
      <span className="stat-label">{label}</span>
      <span className="stat-value">{num(value)}</span>
      {hint && <span className="stat-hint">{hint}</span>}
    </Link>
  );
}

const pct = (rate: number | null) => (rate === null ? '—' : `${Math.round(rate * 100)}%`);

/** Applications sent with the extension: counts, per day, and how each profile is doing. */
export function ApplicationsOverview() {
  const { data, error } = useTrackerStats();
  if (error) return <ErrorBox error={error} />;
  if (!data) return null;
  const t = data.totals;
  return (
    <>
      <div className="stats">
        <Stat label="Sent today" value={data.sent_today} to="/applications?group=applied&sort=sent" hint={`${num(t.sent_7d)} this week · ${num(t.sent_30d)} in 30 days`} />
        <Stat label="Needs follow-up" value={t.follow_up ?? 0} to="/applications?follow_up=1&sort=waiting" hint={`Sent ${data.follow_up_days}+ days ago, no answer`} />
        <Stat label="In progress" value={t.in_progress ?? 0} to="/applications?group=in_progress" hint="Resume made, not sent" />
        <Stat label="Interviews" value={t.interview ?? 0} to="/applications?group=interview" />
        <Stat label="Offers" value={t.offer ?? 0} to="/applications?group=offer" />
        <Stat label="Rejected" value={t.rejected ?? 0} to="/applications?group=rejected" />
      </div>
      <div className="grid-apps">
        <section className="card">
          <h2>Applications sent per day</h2>
          <p className="muted small">All profiles, last 14 days.</p>
          <DailyBars data={data.daily} unit="sent" noun="applications" />
        </section>
        <section className="card">
          <div className="row between">
            <h2>Profiles</h2>
            <Link to="/applications" className="small">All applications</Link>
          </div>
          <p className="muted small">Response rate: interviews and offers per application sent.</p>
          <div className="table-wrap">
            <table className="table runs">
              <thead>
                <tr>
                  <th>Profile</th><th className="num">7 days</th><th className="num">Sent</th>
                  <th className="num">Companies</th><th className="num">Interviews</th><th className="num">Response</th><th className="num">Follow-up</th>
                </tr>
              </thead>
              <tbody>
                {data.profiles.map((p) => (
                  <tr key={p.id}>
                    <td className="nowrap"><Link to={`/applications?profile=${p.id}`}>{p.name}</Link></td>
                    <td className="num">{num(p.sent_7d)}</td>
                    <td className="num">{num(p.sent)}</td>
                    <td className="num">{num(p.companies)}</td>
                    <td className="num">{num(p.interview + p.offer)}</td>
                    <td className="num">{pct(p.response_rate)}</td>
                    <td className="num">{p.follow_up ? <Link to={`/applications?profile=${p.id}&follow_up=1&sort=waiting`}>{num(p.follow_up)}</Link> : '0'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </>
  );
}
