/**
 * Field-mapping safety.
 *
 * Destination paths are operator input, so they must never be able to walk
 * the JavaScript prototype chain, and reads only ever see own properties of
 * the source payload.
 */

import { afterEach, describe, expect, it } from 'vitest';

import { syncMappingInputSchema } from '@syncfix/shared';

import { readPath, writePath } from '../src/services/mapping.service.js';

const POLLUTED = '__syncfix_test_polluted__';

afterEach(() => {
  delete (Object.prototype as Record<string, unknown>)[POLLUTED];
});

describe('writePath', () => {
  it('refuses to pollute Object.prototype through __proto__', () => {
    expect(() => writePath({}, `__proto__.${POLLUTED}`, 'yes')).toThrow();
    expect(({} as Record<string, unknown>)[POLLUTED]).toBeUndefined();
  });

  it('refuses the constructor and prototype segments too', () => {
    expect(() => writePath({}, `constructor.prototype.${POLLUTED}`, 'yes')).toThrow();
    expect(({} as Record<string, unknown>)[POLLUTED]).toBeUndefined();
  });

  it('still writes ordinary nested paths and bracket indexes', () => {
    const target: Record<string, unknown> = {};
    writePath(target, 'address.city', 'Berlin');
    writePath(target, 'items[0].sku', 'A-1');
    expect(target).toEqual({ address: { city: 'Berlin' }, items: [{ sku: 'A-1' }] });
  });
});

describe('readPath', () => {
  it('reads own properties only, never the prototype chain', () => {
    expect(readPath({}, 'constructor')).toBeUndefined();
    expect(readPath({}, 'toString')).toBeUndefined();
    expect(readPath({ a: { b: 2 } }, 'a.b')).toBe(2);
  });
});

describe('mapping schema', () => {
  it('rejects a prototype-polluting destination path before it is stored', () => {
    const result = syncMappingInputSchema.safeParse({
      sourcePath: 'customer.name',
      destinationPath: `__proto__.${POLLUTED}`,
      transformType: 'none',
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path.includes('destinationPath'))).toBe(true);
    }
  });
});
