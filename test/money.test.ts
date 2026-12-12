import { describe, expect, it } from 'vitest';
import { Money, SCALE, fromMinor, toMinor } from '../src/index.js';

describe('toMinor / fromMinor', () => {
  it('converts both ways without floats', () => {
    expect(toMinor('123.45', 2)).toBe(12345);
    expect(toMinor('0.1', 2)).toBe(10);
    expect(toMinor('-0.05', 2)).toBe(-5);
    expect(toMinor('12', 2)).toBe(1200);
    expect(toMinor('.5', 2)).toBe(50);
    expect(toMinor('1 234.50', 2)).toBe(123450);
    expect(toMinor(0.1 + 0.2 === 0.3 ? '0.3' : '0.30', 2)).toBe(30);
    expect(toMinor(19.99, 2)).toBe(1999);
    expect(toMinor(2n, 3)).toBe(2000);
    expect(toMinor('0.0125', SCALE.unitPrice)).toBe(1250);
    expect(fromMinor(12345, 2)).toBe('123.45');
    expect(fromMinor(-5, 2)).toBe('-0.05');
    expect(fromMinor(7, 0)).toBe('7');
    expect(fromMinor('1250', 5)).toBe('0.01250');
    expect(fromMinor(123456789012345678901234567890n, 2)).toBe('1234567890123456789012345678.90');
  });

  it('refuses decimals the scale cannot hold, unless asked to round', () => {
    expect(() => toMinor('1.005', 2)).toThrow(RangeError);
    expect(toMinor('1.000', 2)).toBe(100);
    expect(toMinor('1.005', 2, { rounding: 'half-away' })).toBe(101);
    expect(toMinor('1.004', 2, { rounding: 'half-away' })).toBe(100);
    expect(toMinor('-1.005', 2, { rounding: 'half-away' })).toBe(-101);
  });

  it('refuses what is not an amount', () => {
    for (const bad of ['', '.', '1,5', 'abc', '1.2.3', '--1']) expect(() => toMinor(bad, 2)).toThrow(RangeError);
    expect(() => toMinor(1e21, 2)).toThrow(/string/);
    expect(() => toMinor(Number.NaN, 2)).toThrow(RangeError);
    expect(() => toMinor('99999999999999999', 2)).toThrow(/too large/);
    expect(() => fromMinor(1.5, 2)).toThrow(RangeError);
    expect(() => fromMinor(1, -1)).toThrow(RangeError);
  });
});

describe('Money', () => {
  it('keeps amounts exact', () => {
    const price = Money.fromMinor(12345, 2);
    expect(price.toString()).toBe('123.45');
    expect(price.toMinor()).toBe(12345);
    expect(JSON.stringify({ price })).toBe('{"price":"123.45"}');
    expect(Money.parse('0.10', 2).add(Money.parse('0.20', 2)).toString()).toBe('0.30');
    expect(Money.parse('10', 2).subtract(Money.parse('10.01', 2)).toString()).toBe('-0.01');
    expect(Money.parse('1.5', 2).times(3).toString()).toBe('4.50');
    expect(Money.parse('1', 2).add(Money.parse('0.00001', 5)).toString()).toBe('1.00001');
  });

  it('rescales with commercial rounding', () => {
    expect(Money.parse('0.01250', 5).rescale(2).toString()).toBe('0.01');
    expect(Money.parse('0.01500', 5).rescale(2).toString()).toBe('0.02');
    expect(Money.parse('-0.01500', 5).rescale(2).toString()).toBe('-0.02');
    expect(Money.parse('2', 2).rescale(4).toMinor()).toBe(20000);
  });

  it('compares', () => {
    const a = Money.parse('1.00', 2);
    expect(a.equals(Money.parse('1', 4))).toBe(true);
    expect(a.compare(Money.parse('1.01', 2))).toBe(-1);
    expect(Money.parse('-1', 2).isNegative()).toBe(true);
    expect(Money.fromMinor(0, 2).isZero()).toBe(true);
  });

  it('formats for people, exactly', () => {
    expect(Money.parse('1234.5', 2).format('en-US', 'USD')).toBe('$1,234.50');
    expect(Money.parse('1234.5', 2).format('fr-FR', 'EUR').replace(/\s/g, ' ')).toBe('1 234,50 €');
    expect(Money.parse('0.01250', 5).format('en-US')).toBe('0.01250');
    // Past what a double holds: still every digit.
    expect(Money.parse('12345678901234567.89', 2).format('en-US')).toBe('12,345,678,901,234,567.89');
  });
});
