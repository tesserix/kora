import { EMERGENCY } from '@/data/emergency';
const ZERO = new Set(['JPY', 'KRW', 'VND', 'CLP', 'ISK', 'IDR', 'HUF', 'TWD', 'UGX', 'XAF', 'XOF']);
const THREE = new Set(['KWD', 'BHD', 'JOD', 'OMR', 'TND', 'LYD', 'IQD']);

export function decimals(currency: string): number {
  if (ZERO.has(currency)) return 0;
  if (THREE.has(currency)) return 3;
  return 2;
}

export function toMinor(input: string, currency: string): number | null {
  const clean = input.replace(/[\s,]/g, '');
  if (!/^\d+(\.\d+)?$/.test(clean)) return null;
  return Math.round(Number(clean) * 10 ** decimals(currency));
}

export function format(minor: number, currency: string): string {
  const d = decimals(currency);
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency,
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  }).format(minor / 10 ** d);
}

// rates are "units of X per one unit of home", as returned by /v1/fx?base=home
export function toHome(minor: number, from: string, home: string, rates: Record<string, number>): number | null {
  if (from === home) return minor;
  const rate = rates[from];
  if (!rate) return null;
  const major = minor / 10 ** decimals(from) / rate;
  return Math.round(major * 10 ** decimals(home));
}

export const THRESHOLDS = [50, 80, 100] as const;

export function crossed(beforeMinor: number, afterMinor: number, budgetMinor: number): number | null {
  if (budgetMinor <= 0) return null;
  const pct = (v: number) => (v / budgetMinor) * 100;
  const hit = THRESHOLDS.filter((t) => pct(beforeMinor) < t && pct(afterMinor) >= t);
  return hit.length ? hit[hit.length - 1] : null;
}

const LOCAL: Record<string, string> = { AE: 'AED', AR: 'ARS', AT: 'EUR', AU: 'AUD', BE: 'EUR', BR: 'BRL', CA: 'CAD', CH: 'CHF', CN: 'CNY', DE: 'EUR', DK: 'DKK', EG: 'EGP', ES: 'EUR', FI: 'EUR', FR: 'EUR', GB: 'GBP', GR: 'EUR', HK: 'HKD', ID: 'IDR', IE: 'EUR', IN: 'INR', IT: 'EUR', JP: 'JPY', KH: 'KHR', KR: 'KRW', LK: 'LKR', MX: 'MXN', MY: 'MYR', NL: 'EUR', NO: 'NOK', NP: 'NPR', NZ: 'NZD', PH: 'PHP', PT: 'EUR', SE: 'SEK', SG: 'SGD', TH: 'THB', TR: 'TRY', TW: 'TWD', US: 'USD', VN: 'VND', ZA: 'ZAR' };
const ALIAS: Record<string, string> = { uk: 'GB', england: 'GB', usa: 'US', us: 'US', 'united states of america': 'US', uae: 'AE', türkiye: 'TR', 'south korea': 'KR', korea: 'KR' };
/** Local currency for a "City, Country" destination, or undefined when the country isn't known. */
export function localCurrency(destination: string): string | undefined {
  const country = destination.slice(destination.lastIndexOf(',') + 1).trim().toLowerCase();
  const code = ALIAS[country] ?? Object.keys(EMERGENCY).find(k => EMERGENCY[k].name.toLowerCase() === country);
  return code ? LOCAL[code] : undefined;
}
