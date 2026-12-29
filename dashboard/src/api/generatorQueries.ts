import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { generatorApi, type GenFileKind, type NewDoc } from './generator';

export const genKeys = {
  all: ['generator'] as const,
  list: ['generator', 'list'] as const,
  doc: (id: number) => ['generator', 'doc', id] as const,
  file: (id: number, kind: GenFileKind) => ['generator-file', id, kind] as const,
};

/** Polls while something is being made. */
export const useGeneratedDocs = () =>
  useQuery({
    queryKey: genKeys.list,
    queryFn: generatorApi.list,
    refetchInterval: (q) => (q.state.data?.docs.some((d) => d.status === 'generating') ? 3000 : false),
  });

export const useGeneratedDoc = (id: number | null) =>
  useQuery({
    queryKey: genKeys.doc(id ?? 0),
    queryFn: () => generatorApi.get(id!),
    enabled: id !== null,
    refetchInterval: (q) => (q.state.data?.status === 'generating' ? 2000 : false),
  });

export function useCreateDoc() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (doc: NewDoc) => generatorApi.create(doc),
    onSuccess: (doc) => {
      qc.setQueryData(genKeys.doc(doc.id), doc);
      qc.invalidateQueries({ queryKey: genKeys.list });
    },
  });
}

export function useDocAction<T, R>(fn: (arg: T) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: genKeys.all }) });
}

/** An object URL of a generated file, for the PDF preview; freed when no longer shown. */
export function useFileUrl(id: number, kind: GenFileKind, enabled: boolean) {
  const { data: blob, error, isLoading } = useQuery({
    queryKey: genKeys.file(id, kind),
    queryFn: () => generatorApi.file(id, kind),
    enabled,
    staleTime: Infinity,
    gcTime: 5 * 60_000,
    retry: false,
  });
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) return setUrl(null);
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return { url, error, isLoading: enabled && isLoading };
}
