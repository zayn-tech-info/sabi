// Money and address formatting for WhatsApp replies and web pages.
// Naira first (₦84,320), dollars second ($52.10). Tiny memecoin prices keep a few significant digits.

const ngnWhole = new Intl.NumberFormat("en-NG", {
  style: "currency",
  currency: "NGN",
  maximumFractionDigits: 0,
});
const ngnCents = new Intl.NumberFormat("en-NG", {
  style: "currency",
  currency: "NGN",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const ngnTiny = new Intl.NumberFormat("en-NG", {
  style: "currency",
  currency: "NGN",
  maximumSignificantDigits: 3,
});
const usdWhole = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});
const usdCents = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const usdTiny = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumSignificantDigits: 3,
});

function pick(
  n: number,
  whole: Intl.NumberFormat,
  cents: Intl.NumberFormat,
  tiny: Intl.NumberFormat,
): string {
  if (!Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  if (abs === 0) return whole.format(0);
  if (abs >= 1000) return whole.format(n);
  if (abs >= 1) return cents.format(n);
  return tiny.format(n); // e.g. ₦0.0312 or $0.0000123
}

/** ₦84,320 · ₦512.40 · ₦0.0312 */
export function formatNaira(n: number): string {
  return pick(n, ngnWhole, ngnCents, ngnTiny);
}

/** $2,600 · $52.10 · $0.0000123 */
export function formatUsd(n: number): string {
  return pick(n, usdWhole, usdCents, usdTiny);
}

function compact(n: number, symbol: string, fallback: (n: number) => string): string {
  if (!Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  // [unit size, suffix, smallest amount shown with this unit]
  const units: [number, string, number][] = [
    [1e12, "t", 1e12],
    [1e9, "b", 1e9],
    [1e6, "m", 1e6],
    [1e3, "k", 1e5],
  ];
  const i = units.findIndex(([, , from]) => abs >= from);
  if (i === -1) return fallback(n);
  let [size, suffix] = units[i]!;
  // Rounding can reach 1000 (999,999 → "1000k"): move up to the next unit instead ("1m").
  if (Number(trim(abs / size)) >= 1000 && i > 0) [size, suffix] = units[i - 1]!;
  return `${sign}${symbol}${trim(abs / size)}${suffix}`;
}

/** One decimal at most, no trailing ".0": 4.1, 12, 950 */
function trim(x: number): string {
  return x >= 100 ? Math.round(x).toString() : (Math.round(x * 10) / 10).toString();
}

/** ₦4.1m · ₦2.3b · ₦950k (below ₦100k it uses the full format) */
export function formatNairaCompact(n: number): string {
  return compact(n, "₦", formatNaira);
}

/** $2.6m · $410k */
export function formatUsdCompact(n: number): string {
  return compact(n, "$", formatUsd);
}

/** +4.2% · -1.3% · 0% (input is already a percentage, e.g. 4.2 for 4.2%) */
export function formatPercent(change: number): string {
  if (!Number.isFinite(change)) return "—";
  // Round half away from zero, so -1.25 → -1.3 like 1.25 → 1.3.
  const r = (Math.sign(change) * Math.round(Math.abs(change) * 10)) / 10;
  if (r === 0) return "0%"; // also turns -0 into 0%
  return `${r > 0 ? "+" : ""}${r}%`;
}

const amountWhole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const amountSmall = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });
const amountTiny = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 4 });

/** Token amounts: 0.002817 SOL · 1.25 SOL · 12,345 USDC · 3.4m BONK (no currency sign). */
export function formatTokenAmount(amount: number, symbol = ""): string {
  if (!Number.isFinite(amount)) return "—";
  const abs = Math.abs(amount);
  const n =
    abs >= 1e6
      ? compact(amount, "", (x) => amountWhole.format(x))
      : abs >= 1000
        ? amountWhole.format(amount)
        : abs >= 1
          ? amountSmall.format(amount)
          : abs === 0
            ? "0"
            : amountTiny.format(amount);
  return symbol ? `${n} ${symbol}` : n;
}

/** 7xKX…pump: first 4 + … + last 4 characters of a Solana address. */
export function shortAddress(address: string): string {
  if (address.length <= 10) return address;
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}
