/**
 * Amounts as Infinovae keeps them: integers in minor units at a fixed scale
 * (amounts 2, unit prices 5, quantities 3, rates 4). The contract marks them
 * `x-money` / `x-quantity` with their scale.
 *
 * Nothing here goes through a floating-point number: decimal strings and
 * `bigint` only, so `0.1 + 0.2` never turns into `0.30000000000000004`.
 */

/** The scales Infinovae uses. */
export const SCALE = { amount: 2, unitPrice: 5, quantity: 3, rate: 4 } as const;

const DECIMAL = /^([+-])?(\d*)(?:\.(\d*))?$/;

function checkScale(scale: number): void {
  if (!Number.isInteger(scale) || scale < 0 || scale > 18) {
    throw new RangeError(`scale must be an integer from 0 to 18, not ${scale}`);
  }
}

function asMinorBigint(minor: number | bigint | string): bigint {
  if (typeof minor === 'bigint') return minor;
  if (typeof minor === 'number') {
    if (!Number.isSafeInteger(minor)) throw new RangeError(`${minor} is not an integer amount in minor units`);
    return BigInt(minor);
  }
  if (!/^[+-]?\d+$/.test(minor.trim())) throw new RangeError(`"${minor}" is not an integer amount in minor units`);
  return BigInt(minor.trim());
}

/** Halves away from zero, as Infinovae rounds. */
function divideRounded(value: bigint, divisor: bigint): bigint {
  const quotient = value / divisor;
  const remainder = value % divisor;
  const twice = (remainder < 0n ? -remainder : remainder) * 2n;
  if (twice >= divisor) return quotient + (value < 0n ? -1n : 1n);
  return quotient;
}

export interface ToMinorOptions {
  /**
   * What to do with more decimals than the scale holds: refuse (`'reject'`,
   * the default: an amount silently changed is a wrong invoice) or round
   * halves away from zero (`'half-away'`, Infinovae's own rounding).
   */
  rounding?: 'reject' | 'half-away';
}

function parseDecimal(value: string | number | bigint, scale: number, options: ToMinorOptions = {}): bigint {
  checkScale(scale);
  if (typeof value === 'bigint') return value * 10n ** BigInt(scale);
  let text: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new RangeError(`${value} is not an amount`);
    // The shortest text that reads back as this number: 0.1 is "0.1", never 0.1000000000000000055…
    text = String(value);
    if (/e/i.test(text)) throw new RangeError(`${value} is too large or too small: pass it as a string`);
  } else {
    text = value.trim().replace(/[\s_  ]/g, '');
  }
  const match = DECIMAL.exec(text);
  if (!match || (match[2] === '' && (match[3] ?? '') === '')) {
    throw new RangeError(`"${String(value)}" is not a decimal amount (use a dot: "123.45")`);
  }
  const sign = match[1] === '-' ? -1n : 1n;
  const whole = match[2] || '0';
  const decimals = match[3] ?? '';
  if (decimals.length > scale) {
    if ((options.rounding ?? 'reject') === 'reject') {
      const extra = decimals.slice(scale);
      if (/[1-9]/.test(extra)) {
        throw new RangeError(`"${String(value)}" has more than ${scale} decimals`);
      }
    }
    const exact = BigInt(whole + decimals);
    return sign * divideRounded(exact, 10n ** BigInt(decimals.length - scale));
  }
  return sign * BigInt(whole + decimals.padEnd(scale, '0'));
}

function formatDecimal(minor: bigint, scale: number): string {
  const negative = minor < 0n;
  const digits = (negative ? -minor : minor).toString().padStart(scale + 1, '0');
  const whole = scale ? digits.slice(0, -scale) : digits;
  const decimals = scale ? `.${digits.slice(-scale)}` : '';
  return `${negative ? '-' : ''}${whole}${decimals}`;
}

/**
 * A decimal amount in minor units, as the API takes it:
 * `toMinor('123.45', 2)` is `12345`.
 */
export function toMinor(value: string | number | bigint, scale: number, options?: ToMinorOptions): number {
  const minor = parseDecimal(value, scale, options);
  const number = Number(minor);
  if (!Number.isSafeInteger(number)) throw new RangeError(`"${String(value)}" is too large`);
  return number;
}

/**
 * An amount in minor units as a decimal string, as the API gives it:
 * `fromMinor(12345, 2)` is `"123.45"`.
 */
export function fromMinor(minor: number | bigint | string, scale: number): string {
  checkScale(scale);
  return formatDecimal(asMinorBigint(minor), scale);
}

/** An amount at a scale, kept exact. */
export class Money {
  /** In minor units: `12345` for 123.45 at scale 2. */
  readonly minor: bigint;
  readonly scale: number;

  private constructor(minor: bigint, scale: number) {
    checkScale(scale);
    this.minor = minor;
    this.scale = scale;
  }

  /** From the API's integer: `Money.fromMinor(12345, 2)` is 123.45. */
  static fromMinor(minor: number | bigint | string, scale: number): Money {
    return new Money(asMinorBigint(minor), scale);
  }

  /** From a decimal: `Money.parse('123.45', 2)`. */
  static parse(value: string | number | bigint, scale: number, options?: ToMinorOptions): Money {
    return new Money(parseDecimal(value, scale, options), scale);
  }

  /** The integer the API takes. Throws past `Number.MAX_SAFE_INTEGER`. */
  toMinor(): number {
    const number = Number(this.minor);
    if (!Number.isSafeInteger(number)) throw new RangeError(`${this.toString()} is too large for a number`);
    return number;
  }

  /** `"123.45"`: a dot, every decimal of the scale, no grouping. */
  toString(): string {
    return formatDecimal(this.minor, this.scale);
  }

  toJSON(): string {
    return this.toString();
  }

  /** To another scale; going down rounds halves away from zero. */
  rescale(scale: number): Money {
    checkScale(scale);
    if (scale >= this.scale) return new Money(this.minor * 10n ** BigInt(scale - this.scale), scale);
    return new Money(divideRounded(this.minor, 10n ** BigInt(this.scale - scale)), scale);
  }

  add(other: Money): Money {
    const scale = Math.max(this.scale, other.scale);
    return new Money(this.rescale(scale).minor + other.rescale(scale).minor, scale);
  }

  subtract(other: Money): Money {
    return this.add(other.negate());
  }

  negate(): Money {
    return new Money(-this.minor, this.scale);
  }

  /** Multiplied by an integer (a count, not a quantity at a scale). */
  times(count: number | bigint): Money {
    const factor = typeof count === 'bigint' ? count : BigInt(count);
    return new Money(this.minor * factor, this.scale);
  }

  /** -1, 0 or 1. */
  compare(other: Money): -1 | 0 | 1 {
    const scale = Math.max(this.scale, other.scale);
    const a = this.rescale(scale).minor;
    const b = other.rescale(scale).minor;
    return a < b ? -1 : a > b ? 1 : 0;
  }

  equals(other: Money): boolean {
    return this.compare(other) === 0;
  }

  isZero(): boolean {
    return this.minor === 0n;
  }

  isNegative(): boolean {
    return this.minor < 0n;
  }

  /**
   * For people to read, in their language: `format('fr-FR', 'EUR')` gives
   * `123,45 €`. The decimal string is handed to `Intl.NumberFormat`, which
   * formats it exactly (no float on the way).
   */
  format(locale?: string, currency?: string, options: Intl.NumberFormatOptions = {}): string {
    const formatter = new Intl.NumberFormat(locale, {
      ...(currency ? { style: 'currency', currency } : {}),
      minimumFractionDigits: currency ? undefined : this.scale,
      ...options,
    });
    return formatter.format(this.toString() as unknown as number);
  }
}
