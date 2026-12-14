import { NextResponse, type NextRequest } from 'next/server';
import { HttpError, badRequest } from './errors';
import { log } from './logger';

export type RouteContext<P extends Record<string, string> = Record<string, string>> = {
  params: Promise<P>;
};

let requestCounter = 0;
const nextRequestId = () => `req_${(++requestCounter).toString(16).padStart(6, '0')}`;

/**
 * Wraps a route handler: turns thrown HttpErrors into JSON responses and
 * logs one line per request.
 */
export function handle<P extends Record<string, string> = Record<string, string>>(
  fn: (req: NextRequest, ctx: RouteContext<P>) => Promise<Response>,
) {
  return async (req: NextRequest, ctx: RouteContext<P>): Promise<Response> => {
    const started = Date.now();
    const req_id = nextRequestId();
    const path = req.nextUrl.pathname + req.nextUrl.search;
    try {
      const res = await fn(req, ctx);
      log.info('request', { req: req_id, method: req.method, path, status: res.status, dur: `${Date.now() - started}ms` });
      return res;
    } catch (err) {
      const dur = `${Date.now() - started}ms`;
      if (err instanceof HttpError) {
        log.info('request', { req: req_id, method: req.method, path, status: err.status, dur });
        return NextResponse.json(
          { error: err.message, code: err.code, details: err.details },
          { status: err.status },
        );
      }
      log.error('[api] unhandled error', { req: req_id, method: req.method, path, status: 500, dur, err });
      return NextResponse.json({ error: 'Internal error' }, { status: 500 });
    }
  };
}

export async function readJson<T = unknown>(req: NextRequest): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw badRequest('Request body must be valid JSON');
  }
}

export function json(data: unknown, status = 200): Response {
  return NextResponse.json(data, { status });
}

export function intParam(value: string | null | undefined, name: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw badRequest(`${name} must be a positive integer`);
  return n;
}

export function query(req: NextRequest, name: string): string | undefined {
  const value = req.nextUrl.searchParams.get(name);
  return value === null || value === '' ? undefined : value;
}
