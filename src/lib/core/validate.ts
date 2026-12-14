/**
 * A deliberately tiny validation helper so request parsing reads the same
 * everywhere. Each validator returns the parsed value or throws a 400 with the
 * list of problems.
 */
import { badRequest } from './errors';

type Issue = { path: string; message: string };
type Result<T> = { ok: true; value: T } | { ok: false; issues: Issue[] };

export interface Validator<T> {
  parse(value: unknown, path?: string): Result<T>;
  optional(): Validator<T | undefined>;
}

function make<T>(parse: (value: unknown, path: string) => Result<T>): Validator<T> {
  return {
    parse: (value, path = '') => parse(value, path),
    optional() {
      return make<T | undefined>((value, path) =>
        value === undefined || value === null ? { ok: true, value: undefined } : parse(value, path),
      );
    },
  };
}

const fail = (path: string, message: string): Result<never> => ({
  ok: false,
  issues: [{ path: path || '(root)', message }],
});

export const v = {
  string(opts: { min?: number; max?: number; pattern?: RegExp; trim?: boolean } = {}) {
    return make<string>((value, path) => {
      if (typeof value !== 'string') return fail(path, 'must be a string');
      const s = opts.trim === false ? value : value.trim();
      if (opts.min !== undefined && s.length < opts.min) return fail(path, `must be at least ${opts.min} characters`);
      if (opts.max !== undefined && s.length > opts.max) return fail(path, `must be at most ${opts.max} characters`);
      if (opts.pattern && !opts.pattern.test(s)) return fail(path, 'has an invalid format');
      return { ok: true, value: s };
    });
  },

  number(opts: { min?: number; max?: number; integer?: boolean; positive?: boolean } = {}) {
    return make<number>((value, path) => {
      const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
      if (typeof n !== 'number' || !Number.isFinite(n)) return fail(path, 'must be a number');
      if (opts.integer && !Number.isInteger(n)) return fail(path, 'must be a whole number');
      if (opts.positive && n <= 0) return fail(path, 'must be greater than zero');
      if (opts.min !== undefined && n < opts.min) return fail(path, `must be at least ${opts.min}`);
      if (opts.max !== undefined && n > opts.max) return fail(path, `must be at most ${opts.max}`);
      return { ok: true, value: n };
    });
  },

  boolean() {
    return make<boolean>((value, path) =>
      typeof value === 'boolean' ? { ok: true, value } : fail(path, 'must be true or false'),
    );
  },

  oneOf<const T extends readonly string[]>(options: T) {
    return make<T[number]>((value, path) =>
      typeof value === 'string' && options.includes(value)
        ? { ok: true, value: value as T[number] }
        : fail(path, `must be one of: ${options.join(', ')}`),
    );
  },

  date() {
    return make<string>((value, path) => {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return fail(path, 'must be a date (YYYY-MM-DD)');
      const d = new Date(`${value}T00:00:00Z`);
      if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) return fail(path, 'is not a real date');
      return { ok: true, value };
    });
  },

  email() {
    return v.string({ max: 200, pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ });
  },

  array<T>(item: Validator<T>, opts: { min?: number; max?: number } = {}) {
    return make<T[]>((value, path) => {
      if (!Array.isArray(value)) return fail(path, 'must be a list');
      if (opts.min !== undefined && value.length < opts.min) return fail(path, `must have at least ${opts.min} items`);
      if (opts.max !== undefined && value.length > opts.max) return fail(path, `must have at most ${opts.max} items`);
      const out: T[] = [];
      const issues: Issue[] = [];
      value.forEach((el, i) => {
        const r = item.parse(el, `${path}[${i}]`);
        if (r.ok) out.push(r.value);
        else issues.push(...r.issues);
      });
      return issues.length ? { ok: false, issues } : { ok: true, value: out };
    });
  },

  object<S extends Record<string, Validator<unknown>>>(shape: S) {
    type Out = { [K in keyof S]: S[K] extends Validator<infer T> ? T : never };
    return make<Out>((value, path) => {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail(path, 'must be an object');
      const out: Record<string, unknown> = {};
      const issues: Issue[] = [];
      for (const [key, validator] of Object.entries(shape)) {
        const r = validator.parse((value as Record<string, unknown>)[key], path ? `${path}.${key}` : key);
        if (r.ok) {
          if (r.value !== undefined) out[key] = r.value;
        } else issues.push(...r.issues);
      }
      return issues.length ? { ok: false, issues } : { ok: true, value: out as Out };
    });
  },
};

/** Parse or throw a 400 listing every problem. */
export function parse<T>(validator: Validator<T>, value: unknown): T {
  const r = validator.parse(value);
  if (!r.ok) throw badRequest('Validation failed', r.issues);
  return r.value;
}
