import Decimal from "decimal.js";

// Configure high-precision decimal arithmetic (SRS Section 5: never floating-point)
Decimal.set({
  precision: 28,
  rounding: Decimal.ROUND_HALF_UP,
});

export type DecimalInput = Decimal | string | number | { toString(): string };

export const ZERO = new Decimal(0);
export const ONE = new Decimal(1);
export const HUNDRED = new Decimal(100);

const CURRENCY_DECIMALS: Record<string, number> = {
  VND: 0,
  USD: 2,
  EUR: 2,
  SGD: 2,
};

export function dec(val: DecimalInput | null | undefined): Decimal {
  if (val === null || val === undefined || val === "") return ZERO;
  if (val instanceof Decimal) return val;
  return new Decimal(val.toString());
}

export function getCurrencyScale(currency = "VND"): number {
  const envScale = process.env[`CURRENCY_DECIMALS_${currency.toUpperCase()}`];
  if (envScale !== undefined) {
    const parsed = Number.parseInt(envScale, 10);
    if (!Number.isNaN(parsed) && parsed >= 0 && parsed <= 4) return parsed;
  }
  return CURRENCY_DECIMALS[currency.toUpperCase()] ?? 0;
}

export function roundMoney(
  amount: DecimalInput,
  currency = "VND",
  roundingMode: Decimal.Rounding = Decimal.ROUND_HALF_UP
): Decimal {
  const scale = getCurrencyScale(currency);
  return dec(amount).toDecimalPlaces(scale, roundingMode);
}

export function pctOf(
  baseAmount: DecimalInput,
  percentage: DecimalInput,
  currency = "VND"
): Decimal {
  return roundMoney(dec(baseAmount).mul(dec(percentage)).div(HUNDRED), currency);
}

export function minDec(a: DecimalInput, b: DecimalInput): Decimal {
  const da = dec(a);
  const db = dec(b);
  return da.lte(db) ? da : db;
}

export function maxDec(a: DecimalInput, b: DecimalInput): Decimal {
  const da = dec(a);
  const db = dec(b);
  return da.gte(db) ? da : db;
}

export function formatMoney(
  amount: DecimalInput,
  currency = "VND",
  locale: "vi" | "en" = "vi"
): string {
  const d = roundMoney(amount, currency);
  const num = Number(d.toFixed(getCurrencyScale(currency)));
  if (currency.toUpperCase() === "VND") {
    const formatted = new Intl.NumberFormat(locale === "vi" ? "vi-VN" : "en-US", {
      maximumFractionDigits: 0,
    }).format(num);
    return locale === "vi" ? `${formatted} ₫` : `VND ${formatted}`;
  }
  return new Intl.NumberFormat(locale === "vi" ? "vi-VN" : "en-US", {
    style: "currency",
    currency,
  }).format(num);
}

export { Decimal };
