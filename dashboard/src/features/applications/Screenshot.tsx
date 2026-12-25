import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { trackerApi, type TrackedApplication } from '../../api/tracker';
import { trackerKeys, useScreenshotUrl } from '../../api/trackerQueries';
import { Icon } from '../../components/Icon';
import { shortDate } from '../../lib/format';
import { STATUS_LABEL } from './constants';

/** The top of the job page, loaded when it scrolls into view. */
export function ScreenshotThumb({ app, onOpen }: { app: TrackedApplication; onOpen: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setSeen(true), { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);
  const { url, error } = useScreenshotUrl(app.id, 'thumb', seen && app.has_screenshot);
  if (!app.has_screenshot) {
    return <span className="thumb none" title="No screenshot was taken for this application"><Icon name="image" /></span>;
  }
  return (
    <button ref={ref} className="thumb" onClick={(e) => { e.stopPropagation(); onOpen(); }}
      title="View the job page screenshot" aria-label={`Screenshot of ${app.job.title}`}>
      {url ? <img src={url} alt="" /> : error ? <Icon name="alert" /> : <span className="thumb-loading" />}
    </button>
  );
}

/** The whole job page as captured, over the page. Arrow keys go through the applications in `items`. */
export function ScreenshotViewer({ items, index, onIndex, onClose, onDetails }: {
  items: TrackedApplication[]; index: number; onIndex: (i: number) => void; onClose: () => void; onDetails?: (id: number) => void;
}) {
  const app = items[index];
  const { url, error, isLoading } = useScreenshotUrl(app.id, 'full');
  const qc = useQueryClient();
  const body = useRef<HTMLDivElement>(null);
  const withShot = (from: number, step: number) => {
    for (let i = from + step; i >= 0 && i < items.length; i += step) if (items[i].has_screenshot) return i;
    return -1;
  };
  const prev = withShot(index, -1);
  const next = withShot(index, 1);

  useEffect(() => {
    body.current?.scrollTo({ top: 0 });
    // Load the next picture ahead.
    if (next >= 0) qc.prefetchQuery({ queryKey: trackerKeys.shot(items[next].id, 'full'), queryFn: () => trackerApi.screenshot(items[next].id, 'full'), staleTime: Infinity });
  }, [app.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft' && prev >= 0) onIndex(prev);
      else if (e.key === 'ArrowRight' && next >= 0) onIndex(next);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [prev, next, onClose, onIndex]);

  return (
    <div className="viewer" role="dialog" aria-modal="true" aria-label="Job page screenshot">
      <header className="viewer-bar">
        <div className="viewer-title">
          <strong>{app.job.title}</strong>
          <span>{app.job.company} · {app.profile_name} · {STATUS_LABEL[app.status] ?? app.status}{app.sent_at ? ` ${shortDate(app.sent_at)}` : ''}</span>
        </div>
        <div className="row gap-sm">
          <button className="icon-btn light" disabled={prev < 0} onClick={() => onIndex(prev)} aria-label="Previous screenshot" title="Previous (←)">
            <Icon name="chevronLeft" />
          </button>
          <button className="icon-btn light" disabled={next < 0} onClick={() => onIndex(next)} aria-label="Next screenshot" title="Next (→)">
            <Icon name="chevronRight" />
          </button>
          {onDetails && <button className="btn soft sm" onClick={() => onDetails(app.id)}>Details</button>}
          <a className="btn sm" href={app.job.url} target="_blank" rel="noreferrer"><Icon name="external" size={16} /> Job page</a>
          <button className="icon-btn light" onClick={onClose} aria-label="Close" title="Close (Esc)"><Icon name="x" /></button>
        </div>
      </header>
      <div className="viewer-body" ref={body} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        {url ? <img src={url} alt={`The job page of ${app.job.title} at ${app.job.company}`} />
          : <div className="viewer-msg">{isLoading ? <span className="spinner" /> : error ? (error as Error).message : 'No screenshot'}</div>}
      </div>
    </div>
  );
}

/** The full page in a scrolling box, for the details panel. */
export function ScreenshotPreview({ app, onExpand }: { app: TrackedApplication; onExpand: () => void }) {
  const { url, error, isLoading } = useScreenshotUrl(app.id, 'full', app.has_screenshot);
  if (!app.has_screenshot) return <p className="muted small">No screenshot was taken for this application.</p>;
  return (
    <div className="shot-preview">
      {url ? <img src={url} alt={`The job page of ${app.job.title}`} onClick={onExpand} />
        : <div className="viewer-msg dark">{isLoading ? <span className="spinner" /> : (error as Error)?.message}</div>}
      <button className="btn soft sm shot-expand" onClick={onExpand}><Icon name="image" size={16} /> Full size</button>
    </div>
  );
}
