/**
 * Small server-side helpers shared across services.
 */

export function slugify(value: string): string {
  const base = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base || 'org';
}

/** Appends -2, -3, ... until the slug is unique (checked by the caller). */
export async function uniqueSlug(base: string, exists: (slug: string) => Promise<boolean>): Promise<string> {
  let candidate = base;
  let suffix = 2;
  while (await exists(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

export function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Calendar date `YYYY-MM-DD` from a Postgres `date` column. */
export function toDateOnly(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (typeof value === 'string') return value.slice(0, 10);
  return dateOnlyUtc(value);
}

export function dateOnlyUtc(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export function clampPage(page: number, pageSize: number): { page: number; pageSize: number } {
  return { page: Math.max(1, Math.trunc(page)), pageSize: Math.max(1, Math.trunc(pageSize)) };
}

export function totalPages(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Strip characters that make an email header unsafe (CRLF injection). */
export function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  if (size < 1) throw new RangeError('chunk size must be >= 1');
  const output: T[][] = [];
  for (let i = 0; i < items.length; i += size) output.push(items.slice(i, i + size));
  return output;
}

/**
 * Field names stored on a schema-drift issue. The payload is redacted JSON,
 * so it is only trusted after the shape check: an older issue may have no
 * field list at all, and that must read as "none known", never crash.
 */
export function unknownFieldsFromPayload(
  payload: Record<string, unknown> | null | undefined,
): string[] {
  const value = payload?.unknownFields;
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string');
}