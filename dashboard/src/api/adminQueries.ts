import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { adminApi, mailApi, type ProfileChange, type QuestionsData } from './admin';

export const adminKeys = {
  profiles: ['admin', 'profiles'] as const,
  questions: ['admin', 'questions'] as const,
  templates: (id: number) => ['admin', 'templates', id] as const,
};

export const useProfiles = () => useQuery({ queryKey: adminKeys.profiles, queryFn: adminApi.profiles });
export const useQuestions = () => useQuery({ queryKey: adminKeys.questions, queryFn: adminApi.questions });
export const useTemplates = (profileId: number) =>
  useQuery({ queryKey: adminKeys.templates(profileId), queryFn: () => adminApi.templates(profileId), staleTime: 10 * 60_000 });

/** Profiles appear in other pages' filters too (job links, applications). */
function useRefreshProfiles() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ['admin'] });
    qc.invalidateQueries({ queryKey: ['job-links', 'meta'] });
  };
}

export function useSaveProfile() {
  const refresh = useRefreshProfiles();
  return useMutation({ mutationFn: ({ id, change }: { id: number; change: ProfileChange }) => adminApi.updateProfile(id, change), onSuccess: refresh });
}

export function useProfileAction<T, R>(fn: (arg: T) => Promise<R>) {
  const refresh = useRefreshProfiles();
  return useMutation({ mutationFn: fn, onSuccess: refresh });
}

/** One answer: shown at once, saved in the background, put back on error. */
export function useSetAnswer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ profileId, key, answer }: { profileId: number; key: string; answer: string }) => adminApi.setAnswer(profileId, key, answer),
    onMutate: async ({ profileId, key, answer }) => {
      await qc.cancelQueries({ queryKey: adminKeys.questions });
      const before = qc.getQueryData<QuestionsData>(adminKeys.questions);
      qc.setQueryData<QuestionsData>(adminKeys.questions, (d) => d && {
        ...d,
        questions: d.questions.map((q) => (q.key !== key ? q : {
          ...q, answers: { ...q.answers, [profileId]: { id: q.answers[profileId]?.id ?? 0, hits: q.answers[profileId]?.hits ?? 0, answer } },
        })),
      });
      return { before };
    },
    onError: (_e, _v, ctx) => ctx?.before && qc.setQueryData(adminKeys.questions, ctx.before),
    onSettled: () => qc.invalidateQueries({ queryKey: ['admin', 'profiles'] }),
  });
}

/** Changes to whole questions: reload the list afterwards. */
export function useQuestionAction<T, R>(fn: (arg: T) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: ['admin'] }) });
}

export const mailKeys = {
  all: ['mail', 'all'] as const,
  profile: (id: number) => ['mail', 'profile', id] as const,
  msClientId: ['mail', 'ms-client-id'] as const,
};
export const useAllMailboxes = () => useQuery({ queryKey: mailKeys.all, queryFn: mailApi.all });
export const useProfileMailboxes = (profileId: number) =>
  useQuery({ queryKey: mailKeys.profile(profileId), queryFn: () => mailApi.ofProfile(profileId) });
export const useMsClientId = () => useQuery({ queryKey: mailKeys.msClientId, queryFn: mailApi.msClientId });

/** Any mailbox change: reload every mailbox list (the profile's and the overview). */
export function useMailAction<T, R>(fn: (arg: T) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => qc.invalidateQueries({ queryKey: ['mail'] }) });
}
