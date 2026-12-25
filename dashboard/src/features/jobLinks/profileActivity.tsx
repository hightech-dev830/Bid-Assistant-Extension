import type { MouseEvent } from 'react';
import { useMarkOpened, useSetApplied } from '../../api/queries';
import type { JobLink, ProfileActivity } from '../../api/types';
import { dateTime, shortDate } from '../../lib/format';
import { firstName, useProfileChoice } from './useProfileChoice';

/** A backend from before profile tracking sends no profiles. */
const profilesOf = (job: JobLink): ProfileActivity[] => job.profiles ?? [];

/** What a profile's entry on a job means, in a few words and in full. */
function describe(p: ProfileActivity): { tone: 'applied' | 'company' | 'opened'; short: string; full: string } {
  if (p.applied_at) {
    return { tone: 'applied', short: 'applied', full: `Applied with ${p.profile} ${dateTime(p.applied_at)}${p.applied_via === 'extension' ? ' (with the extension)' : ''}` };
  }
  if (p.company_applied) {
    const c = p.company_applied;
    return { tone: 'company', short: 'same company', full: `${p.profile} already applied to ${c.company} for "${c.title}" ${dateTime(c.at)}` };
  }
  return { tone: 'opened', short: 'opened', full: `Opened ${p.profile_id === null ? 'with no profile chosen' : `with ${p.profile}`} ${dateTime(p.opened_at)}` };
}

/** One chip per profile that opened or applied for the job, or applied to its company for another job. */
export function ProfileChips({ job, profileId }: { job: JobLink; profileId: number }) {
  const profiles = profilesOf(job);
  if (!profiles.length) return <span className="muted">—</span>;
  return (
    <div className="pchips">
      {profiles.map((p) => {
        const d = describe(p);
        const name = p.profile_id === null ? 'No profile' : firstName(p.profile);
        return (
          <span key={p.profile_id ?? 0} className={`pchip pchip-${d.tone}${p.profile_id === profileId ? ' mine' : ''}`} title={d.full}>
            <b>{name}</b> {d.short}
          </span>
        );
      })}
    </div>
  );
}

/** skip: a profile whose entry is shown elsewhere (in a warning). */
export function ProfileActivityList({ job, skip }: { job: JobLink; skip?: number }) {
  const profiles = profilesOf(job);
  const shown = profiles.filter((p) => p.profile_id !== skip || !skip);
  if (!profiles.length) return <p className="muted small">No profile has opened this job or applied to {job.company} yet.</p>;
  if (!shown.length) return null;
  return (
    <ul className="plist">
      {shown.map((p) => {
        const d = describe(p);
        return <li key={p.profile_id ?? 0}><span className={`pdot pchip-${d.tone}`} />{d.full}</li>;
      })}
    </ul>
  );
}

/** Opening a job link and marking it applied, for the profile chosen on the page. Both ask first when
 * that profile already applied for the job or to its company, so a company gets one application per profile. */
export function useJobActions() {
  const { profileId, profile } = useProfileChoice();
  const opened = useMarkOpened();
  const applied = useSetApplied();

  const mine = (job: JobLink) => (profileId ? profilesOf(job).find((p) => p.profile_id === profileId) : undefined);

  /** Why the chosen profile should not apply here, or null. */
  const warning = (job: JobLink): string | null => {
    const m = mine(job);
    if (!m || !profile) return null;
    if (m.applied_at) return `${profile.name} already applied for this job (${shortDate(m.applied_at)}).`;
    if (m.company_applied) {
      return `${profile.name} already applied to ${m.company_applied.company} for "${m.company_applied.title}" (${shortDate(m.company_applied.at)}).`;
    }
    return null;
  };

  /** For the link's onClick: records the click, or cancels it when the user says no. */
  const onOpen = (e: MouseEvent, job: JobLink) => {
    const w = warning(job);
    if (w && !window.confirm(`${w}\n\nOpen this job link anyway?`)) {
      e.preventDefault();
      return;
    }
    opened.mutate({ id: job.id, profile_id: profileId || null });
  };

  const isApplied = (job: JobLink) => Boolean(mine(job)?.applied_at);
  /** Applied with the extension: the extension's application decides, not this button. */
  const byExtension = (job: JobLink) => mine(job)?.applied_via === 'extension';

  const toggleApplied = (job: JobLink) => {
    if (!profileId || byExtension(job)) return;
    const on = !isApplied(job);
    const w = on && warning(job);
    if (w && !window.confirm(`${w}\n\nMark this job applied anyway?`)) return;
    applied.mutate({ id: job.id, profile_id: profileId, applied: on });
  };

  const appliedTitle = (job: JobLink) =>
    !profile ? 'Choose a profile above to mark jobs applied'
      : byExtension(job) ? `Applied with ${profile.name} using the extension`
        : isApplied(job) ? `Applied with ${profile.name}: click to undo` : `Mark applied with ${profile.name}`;

  return { profileId, profile, onOpen, toggleApplied, isApplied, byExtension, appliedTitle, warning, applying: applied, opening: opened };
}
