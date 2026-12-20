import { describe, it, expect } from 'vitest';
import {
  formatMinorAsDecimal,
  multiplyMinor,
  parseToMinor,
  sumMinor,
  SUPPORTED_CURRENCIES,
} from './money.js';

describe('Money Utilities', () => {
  describe('parseToMinor', () => {
    it('should parse valid money strings to minor units', () => {
      expect(parseToMinor('12.34', 'USD')).toBe(1234);
      expect(parseToMinor('0', 'USD')).toBe(0);
      expect(parseToMinor('-5.05', 'USD')).toBe(-505);
      expect(parseToMinor('100', 'JPY')).toBe(100);
      expect(parseToMinor('1.234', 'BHD')).toBe(1234);
    });

    it('should round half away from zero', () => {
      expect(parseToMinor('10.005', 'USD')).toBe(1001);
      expect(parseToMinor('-10.005', 'USD')).toBe(-1001);
      expect(parseToMinor('10.004', 'USD')).toBe(1000);
    });

    it('should return null for invalid strings', () => {
      expect(parseToMinor('', 'USD')).toBeNull();
      expect(parseToMinor('abc', 'USD')).toBeNull();
      expect(parseToMinor('1.2.3', 'USD')).toBeNull();
      expect(parseToMinor('1e5', 'USD')).toBeNull();
    });
  });

  describe('formatMinorAsDecimal', () => {
    it('should format minor units as decimal strings', () => {
      expect(formatMinorAsDecimal(123400, 'USD')).toBe('1234.00');
      expect(formatMinorAsDecimal(0, 'USD')).toBe('0.00');
      expect(formatMinorAsDecimal(-123400, 'USD')).toBe('-1234.00');
    });
  });

  describe('multiplyMinor', () => {
    it('should multiply minor units by a factor', () => {
      expect(multiplyMinor(10000, 2)).toBe(20000);
      expect(multiplyMinor(10000, '1.5')).toBe(15000);
      expect(multiplyMinor(10000, 0)).toBe(0);
    });
  });

  describe('sumMinor', () => {
    it('should sum minor unit values', () => {
      expect(sumMinor([10000, 20000, 30000])).toBe(60000);
      expect(sumMinor([])).toBe(0);
      expect(sumMinor([10000, -5000])).toBe(5000);
    });
  });

  describe('SUPPORTED_CURRENCIES', () => {
    it('should include common currencies', () => {
      expect(SUPPORTED_CURRENCIES).toContain('USD');
      expect(SUPPORTED_CURRENCIES).toContain('EUR');
      expect(SUPPORTED_CURRENCIES).toContain('GBP');
    });
  });
});