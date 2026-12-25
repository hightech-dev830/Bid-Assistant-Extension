import { useState } from 'react';
import { Link } from 'react-router-dom';
import { shortDate } from '../../lib/format';

/** New jobs per day: one series, one hue, a tooltip on hover or focus. */
/** unit: what a bar counts, in the tooltip ("new" jobs, "sent" applications). */
export function DailyBars({ data, unit = 'new', noun = 'jobs' }: { data: { date: string; count: number }[]; unit?: string; noun?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((d) => d.count));
  const total = data.reduce((sum, d) => sum + d.count, 0);
  return (
    <figure className="daily">
      <div className="daily-plot" onMouseLeave={() => setHover(null)}>
        <span className="daily-max mono">{max.toLocaleString()}</span>
        {data.map((d, i) => (
          <button key={d.date} className="daily-col" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
            aria-label={`${shortDate(d.date + 'T12:00')}: ${d.count} ${unit} ${noun}`}>
            <span className={`daily-bar${d.count === 0 ? ' zero' : ''}`} style={{ height: `${(d.count / max) * 100}%` }} />
            {hover === i && (
              <span className={`tip${i > data.length / 2 ? ' left' : ''}`}>
                <strong>{d.count.toLocaleString()}</strong> {unit} · {shortDate(d.date + 'T12:00')}
              </span>
            )}
          </button>
        ))}
      </div>
      <div className="daily-axis muted small">
        <span>{shortDate(data[0]?.date + 'T12:00')}</span>
        <span>Today</span>
      </div>
      <figcaption className="sr-only">{total} {unit} {noun} in the last {data.length} days</figcaption>
    </figure>
  );
}

/** Labeled horizontal bars; each row can link to the filtered job list. */
export function BarList({ rows }: { rows: { label: string; value: number; to?: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="barlist">
      {rows.map((r) => {
        const inner = (
          <>
            <span className="barlist-label">{r.label}</span>
            <span className="barlist-track">{r.value > 0 && <span className="barlist-bar" style={{ width: `${(r.value / max) * 100}%` }} />}</span>
            <span className="barlist-value mono">{r.value.toLocaleString()}</span>
          </>
        );
        return <li key={r.label}>{r.to ? <Link to={r.to}>{inner}</Link> : <div>{inner}</div>}</li>;
      })}
    </ul>
  );
}
