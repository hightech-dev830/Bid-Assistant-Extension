/** Small fetch wrapper: JSON in and out, the login token, and errors with the backend's message. */
const BASE = ((import.meta.env.VITE_API_BASE as string | undefined) ?? '').replace(/\/$/, '');
const TOKEN_KEY = 'bid-dashboard.token';

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const tokenStore = {
  get: () => localStorage.getItem(TOKEN_KEY),
  set: (token: string) => localStorage.setItem(TOKEN_KEY, token),
  clear: () => localStorage.removeItem(TOKEN_KEY),
};

let onUnauthorized: () => void = () => {};
/** Called when the backend answers 401 (token expired or invalid). */
export function setUnauthorizedHandler(handler: () => void) {
  onUnauthorized = handler;
}

type Params = Record<string, string | number | boolean | undefined | null>;

function queryString(params?: Params) {
  if (!params) return '';
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '' || value === false) continue;
    qs.set(key, String(value));
  }
  const s = qs.toString();
  return s ? `?${s}` : '';
}

export async function api<T>(method: string, path: string, options: { body?: unknown; params?: Params } = {}): Promise<T> {
  const token = tokenStore.get();
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}${queryString(options.params)}`, {
      method,
      headers: {
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'Cannot reach the backend. Is backend\\run.bat running?');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && token) onUnauthorized();
    const detail = data && typeof data.detail === 'string' ? data.detail : res.statusText;
    throw new ApiError(res.status, detail || `Request failed (${res.status})`);
  }
  return data as T;
}
