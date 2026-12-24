export class HttpError extends Error {
  status: number;
  body: string;
  constructor(status: number, body: string) {
    super(body || `HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

const TIMEOUT_MS = 30_000;
const UNREACHABLE = [408, 429, 502, 503, 504];

export const isUnauthorized = (err: unknown): err is HttpError => err instanceof HttpError && err.status === 401;

export const isUnreachable = (err: unknown): boolean =>
  !(err instanceof HttpError) || UNREACHABLE.includes(err.status);

export type Method = "GET" | "POST" | "PATCH" | "DELETE";

export async function request<T>(method: Method, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = {
    method,
    credentials: "same-origin",
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  };
  const resp = await fetch(path, init);
  const text = await resp.text();
  if (!resp.ok) {
    throw new HttpError(resp.status, text);
  }
  if (!text) {
    return undefined as T;
  }
  return JSON.parse(text) as T;
}

export const get = <T>(path: string) => request<T>("GET", path);
export const post = <T = unknown>(path: string, body?: unknown) => request<T>("POST", path, body);
export const del = <T = unknown>(path: string) => request<T>("DELETE", path);
