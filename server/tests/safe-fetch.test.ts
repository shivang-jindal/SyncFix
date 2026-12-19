/**
 * Outbound SSRF classification.
 *
 * Transition addresses (IPv4-mapped, NAT64, Teredo) must be unwrapped and the
 * embedded IPv4 judged, so a private address cannot hide inside an IPv6
 * literal.
 */

import { describe, expect, it } from 'vitest';

import { classifyAddress } from '../src/lib/safe-fetch.js';

describe('classifyAddress', () => {
  it('blocks an IPv4-mapped loopback address', () => {
    expect(classifyAddress('::ffff:127.0.0.1').blocked).toBe(true);
  });

  it('unwraps Teredo and blocks the embedded loopback address', () => {
    // Teredo stores the client IPv4 in the last 32 bits, bitwise complemented:
    // ~0x80fffffe = 127.0.0.1.
    const verdict = classifyAddress('2001:0:4136:e378:8000:63bf:80ff:fffe');
    expect(verdict.blocked).toBe(true);
    expect(verdict.reason).toMatch(/127\.0\.0\.1|loopback|embeds/i);
  });

  it('unwraps NAT64 written in hex form', () => {
    // 64:ff9b::7f00:1 is the same address as 64:ff9b::127.0.0.1.
    expect(classifyAddress('64:ff9b::7f00:1').blocked).toBe(true);
  });

  it('keeps a globally routable address allowed', () => {
    expect(classifyAddress('8.8.8.8').blocked).toBe(false);
    expect(classifyAddress('2606:4700:4700::1111').blocked).toBe(false);
  });
});
