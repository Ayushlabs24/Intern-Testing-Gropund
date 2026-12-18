/**
 * Browser-side fetch helpers. Retries transient server errors so users don't
 * see a red banner for a one-off blip.
 */
export async function fetchWithRetry(input: RequestInfo | URL, init?: RequestInit, retries = 5): Promise<Response> {
  const method = (init?.method ?? 'GET').toUpperCase();
  const maxRetries = method === 'GET' || method === 'HEAD' || method === 'OPTIONS' ? retries : 0;
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(input, init);
    if (res.ok || res.status < 500 || attempt >= maxRetries) return res;
  }
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  const res = await fetchWithRetry(path, {
    ...rest,
    body: json === undefined ? rest.body : JSON.stringify(json),
    headers: { 'content-type': 'application/json', ...rest.headers },
  });
  const body = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const details = Array.isArray(body?.details)
      ? body.details.map((d: unknown) => (typeof d === 'string' ? d : `${(d as { path: string }).path} ${(d as { message: string }).message}`))
      : undefined;
    throw new ApiError(res.status, body?.error ?? `Request failed (${res.status})`, details);
  }
  return body as T;
}

export const post = <T>(path: string, json?: unknown) => api<T>(path, { method: 'POST', json: json ?? {} });
export const patch = <T>(path: string, json: unknown) => api<T>(path, { method: 'PATCH', json });
export const del = <T>(path: string) => api<T>(path, { method: 'DELETE' });

export function qs(params: Record<string, string | number | undefined | null>): string {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') s.set(k, String(v));
  const str = s.toString();
  return str ? `?${str}` : '';
}
