import { useCallback, useSyncExternalStore } from 'react';
import { useJobLinksMeta } from '../../api/queries';
import type { ProfileOption } from '../../api/types';

/** The profile chosen on the job links page: kept in this browser, not in the address bar, so
 * "Clear filters" keeps it. Opening a job link or marking it applied is recorded for this profile. */
const KEY = 'jobLinks.profileId';
let current = Number(localStorage.getItem(KEY)) || 0;
const listeners = new Set<() => void>();

function choose(id: number) {
  current = id;
  if (id) localStorage.setItem(KEY, String(id));
  else localStorage.removeItem(KEY);
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The stored profile id, 0 for all profiles. */
export const useStoredProfileId = () => useSyncExternalStore(subscribe, () => current);

/** profileId is 0 (all profiles) when the stored profile no longer exists. */
export function useProfileChoice(): {
  profileId: number;
  profile: ProfileOption | null;
  profiles: ProfileOption[];
  setProfileId: (id: number) => void;
} {
  const stored = useStoredProfileId();
  const profiles = useJobLinksMeta().data?.profiles ?? [];
  const profile = profiles.find((p) => p.id === stored) ?? null;
  const setProfileId = useCallback((id: number) => choose(id), []);
  return { profileId: profiles.length && !profile ? 0 : stored, profile, profiles, setProfileId };
}

export const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;
