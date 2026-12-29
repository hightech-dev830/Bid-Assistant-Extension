/** The resume generator (backend routers/generator.py): a resume and cover letter from a typed-in job. */
import { api, apiBlob } from './client';

export type GenStatus = 'generating' | 'done' | 'error' | 'stopped';
export type GenStage = 'queued' | 'drafting' | 'writing' | 'documents' | 'done';
export type GenFileKind = 'resume_docx' | 'resume_pdf' | 'cover_docx' | 'cover_pdf';

export interface GeneratedDoc {
  id: number;
  profile_id: number;
  profile_name: string;
  title: string;
  company: string;
  template: string;
  template_name: string;
  status: GenStatus;
  stage: GenStage;
  error: string;
  warnings: string[];
  /** The files that exist on disk. */
  files: GenFileKind[];
  output_dir: string;
  created_at: string | null;
  finished_at: string | null;
}

export interface GeneratedDocFull extends GeneratedDoc {
  description: string;
  cover_letter: string;
  file_names: Partial<Record<GenFileKind, string>>;
}

export interface NewDoc {
  profile_id: number;
  title: string;
  company: string;
  description: string;
  /** A template id, "random", or "" for the profile's own setting. */
  template: string;
}

export const generatorApi = {
  list: () => api<{ docs: GeneratedDoc[] }>('GET', '/api/generator/docs'),
  get: (id: number) => api<GeneratedDocFull>('GET', `/api/generator/docs/${id}`),
  create: (doc: NewDoc) => api<GeneratedDocFull>('POST', '/api/generator/docs', { body: doc }),
  stop: (id: number) => api<{ ok: boolean }>('POST', `/api/generator/docs/${id}/stop`),
  remove: (id: number, deleteFiles: boolean) =>
    api<{ ok: boolean }>('DELETE', `/api/generator/docs/${id}`, { params: { delete_files: deleteFiles } }),
  file: (id: number, kind: GenFileKind) => apiBlob(`/api/generator/docs/${id}/files/${kind}`),
  openFolder: (id: number) => api<{ path: string }>('POST', `/api/generator/docs/${id}/open-folder`),
};
