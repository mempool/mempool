import { chartColors, keyExposureColors } from '@app/app.constants';
import type { KeyExposureCategory, KeyExposureHistory, KeyExposureSummary } from '@interfaces/key-exposure.interface';

const SATOSHIS_PER_BTC = 100_000_000;

export const DESIGN_SCRIPTS = [
  { key: 'p2pk', label: $localize`:@@pubkey.p2pk:P2PK`, color: chartColors[2] },
  { key: 'p2ms', label: $localize`:@@pubkey.bare-multisig:Bare multisig`, color: chartColors[30] },
  { key: 'p2tr', label: $localize`:@@pubkey.taproot:Taproot`, color: chartColors[7] },
] as const;

export const REUSED_SCRIPTS = [
  { key: 'p2pkh', label: $localize`:@@pubkey.reused-p2pkh:Reused P2PKH`, color: chartColors[12] },
  { key: 'p2wpkh', label: $localize`:@@pubkey.reused-p2wpkh:Reused P2WPKH`, color: chartColors[24] },
  { key: 'p2sh', label: $localize`:@@pubkey.reused-p2sh:Reused P2SH`, color: chartColors[28] },
  { key: 'p2wsh', label: $localize`:@@pubkey.reused-p2wsh:Reused P2WSH`, color: chartColors[1] },
] as const;

export const BROADCAST_SCRIPTS = [
  { key: 'p2pkh', label: $localize`:@@pubkey.p2pkh:P2PKH`, color: chartColors[5] },
  { key: 'p2wpkh', label: $localize`:@@pubkey.p2wpkh:P2WPKH`, color: chartColors[10] },
  { key: 'p2sh', label: $localize`:@@pubkey.p2sh:P2SH`, color: chartColors[14] },
  { key: 'p2wsh', label: $localize`:@@pubkey.p2wsh:P2WSH`, color: chartColors[26] },
] as const;

export const CATEGORIES = [...DESIGN_SCRIPTS, ...REUSED_SCRIPTS];

export const EXPOSURE_GRAPHS = [
  { path: 'history', title: $localize`:key-exposure.exposure-history@@4171776378181051569:Public key visibility over time` },
  { path: 'breakdown', title: $localize`:@@pubkey.breakdown-by-script:Breakdown by script type` },
] as const;

export const EXPOSURE_WINDOWS = [
  { span: '1m', months: 1, label: $localize`:@@pubkey.window-1m:1M` },
  { span: '3m', months: 3, label: $localize`:@@pubkey.window-3m:3M` },
  { span: '6m', months: 6, label: $localize`:@@pubkey.window-6m:6M` },
  { span: '1y', months: 12, label: $localize`:@@pubkey.window-1y:1Y` },
  { span: '2y', months: 24, label: $localize`:@@pubkey.window-2y:2Y` },
  { span: '3y', months: 36, label: $localize`:@@pubkey.window-3y:3Y` },
  { span: 'all', months: 0, label: $localize`:@@pubkey.window-all:ALL` },
];

export type PageUnit = 'value' | 'outputs';
export type ExposureUnit = 'btc' | 'outputs' | 'percent';

export const BTC_LABEL = $localize`:@@pubkey.chart-btc:BTC`;
export const OUTPUTS_LABEL = $localize`:@@pubkey.breakdown-outputs:Outputs`;
export const BTC_PERCENT_LABEL = $localize`:@@pubkey.chart-percent-of-unspent-btc:% of unspent BTC`;
export const OUTPUT_PERCENT_LABEL = $localize`:@@pubkey.chart-percent-of-unspent-outputs:% of unspent outputs`;

export function exposureValue(value: number, total: number, unit: ExposureUnit): number | null {
  if (unit === 'btc') {
    return value / SATOSHIS_PER_BTC;
  }
  return unit === 'outputs' ? value : total ? value / total : null;
}

export interface KeyExposureFormatters {
  count(value: number): string;
  percent(sats: number, supply: number): string;
  compact(value: number): string;
  value(value: number | null, unit: ExposureUnit): string;
  btcNumber(sats: number): string;
  btcAmount(sats: number): string;
  outputBtc(sats: number): string;
}

export function keyExposureFormatters(locale: string): KeyExposureFormatters {
  const preciseAmount = new Intl.NumberFormat(locale, { maximumFractionDigits: 8 });
  const wholeAmount = new Intl.NumberFormat(locale, { maximumFractionDigits: 0, useGrouping: true });
  const smallAmount = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const tableAmount = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const summaryPercent = new Intl.NumberFormat(locale, { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const count = new Intl.NumberFormat(locale);
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 4 });
  const compact = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 });
  const formatValue = (value: number | null, unit: ExposureUnit): string => {
    if (value === null) {
      return '—';
    }
    if (unit === 'outputs') {
      return $localize`:@@pubkey.output-count:${count.format(value)} outputs`;
    }
    return unit === 'btc' ? $localize`:@@pubkey.value-btc:${preciseAmount.format(value)} BTC` : percent.format(value);
  };
  const amount = (sats: number): string => {
    const btc = sats / SATOSHIS_PER_BTC;
    return (btc >= 1000 ? wholeAmount : smallAmount).format(btc);
  };
  return {
    count: count.format,
    percent: (sats: number, supply: number): string => {
      if (!supply) {
        return '—';
      }
      const share = sats / supply;
      return share > 0 && share < 0.000001
        ? $localize`:@@pubkey.share-below-precision:<${percent.format(0.000001)}`
        : share > 0 && share < 0.0001 ? percent.format(share) : summaryPercent.format(share);
    },
    compact: compact.format,
    value: formatValue,
    btcNumber: (sats: number): string => sats < SATOSHIS_PER_BTC ? preciseAmount.format(sats / SATOSHIS_PER_BTC) : amount(sats),
    btcAmount: (sats: number): string => sats > 0 && sats < 0.005 * SATOSHIS_PER_BTC
      ? `<${tableAmount.format(0.01)}` : tableAmount.format(sats / SATOSHIS_PER_BTC),
    outputBtc: (sats: number): string => formatValue(sats / SATOSHIS_PER_BTC, 'btc'),
  };
}

export interface BreakdownAmount {
  broadcast?: boolean;
  label: string;
  color: string;
  value: number;
  outputs: number;
}

interface SummaryGroup extends BreakdownAmount {
  exposed: boolean;
  definition: string;
  rows: BreakdownAmount[];
}

const SCRIPT_GROUPS = [
  {
    label: $localize`:@@pubkey.keys-in-output-group:Key in output`,
    definition: $localize`:@@pubkey.design-definition:The output contains the public key or keys from the start.`,
    color: keyExposureColors.design,
    scripts: DESIGN_SCRIPTS,
    source: 'exposed',
  },
  {
    label: $localize`:@@pubkey.reused-addresses-group:Key revealed by reuse`,
    definition: $localize`:@@pubkey.reuse-definition:An earlier spend or another output revealed the key on chain, sometimes through a different script type.`,
    color: keyExposureColors.reuse,
    scripts: REUSED_SCRIPTS,
    source: 'exposed',
  },
  {
    label: $localize`:@@pubkey.hidden-until-spent:Hidden until spent`,
    definition: $localize`:@@pubkey.hidden-definition:The key or script stays behind a hash until a spending transaction is broadcast, including while it waits in the mempool.`,
    color: keyExposureColors.broadcast,
    scripts: BROADCAST_SCRIPTS,
    source: 'hidden',
  },
] as const;

export function summaryGroups(summary: KeyExposureSummary, neutralColor: string): SummaryGroup[] {
  const amountsBySource = {
    exposed: new Map(summary.categories.map(category => [category.key, category])),
    hidden: new Map<KeyExposureCategory, { value: number; outputs: number }>(summary.hidden?.map(category => [category.key, category])),
  };
  const groups = SCRIPT_GROUPS.map(({ label, definition, color, scripts, source }) => {
    const amounts = amountsBySource[source];
    const broadcast = source === 'hidden';
    const rows = scripts.map(({ key, label, color }) => ({
      label, color, broadcast, value: amounts.get(key)?.value ?? 0, outputs: amounts.get(key)?.outputs ?? 0,
    }));
    return {
      label, definition, color, rows, broadcast, exposed: source === 'exposed',
      value: rows.reduce((total, row) => total + row.value, 0),
      outputs: rows.reduce((total, row) => total + row.outputs, 0),
    };
  });
  return [
    ...groups,
    {
      exposed: false,
      label: $localize`:@@pubkey.post-quantum-locks:Post-quantum scripts`,
      definition: $localize`:@@pubkey.post-quantum-definition:These scripts are designed to resist quantum attacks even when their keys are known.`,
      color: keyExposureColors['post-quantum'], value: summary.postQuantumValue ?? 0, outputs: summary.postQuantumOutputs ?? 0, rows: [],
    },
    {
      exposed: false,
      label: $localize`:@@pubkey.unclassified:Unclassified`,
      definition: $localize`:@@pubkey.unclassified-definition:These outputs use script types the dashboard does not analyse.`,
      color: neutralColor, value: summary.otherValue ?? 0, outputs: summary.otherOutputs ?? 0, rows: [],
    },
  ];
}

export function exposureSamples(exposure: KeyExposureHistory, months: number): number[] {
  if (!exposure.timestamp.length) {
    return [];
  }
  const tip = new Date(exposure.timestamp[exposure.timestamp.length - 1] * 1000);
  // Clamp the day when the target month is shorter.
  const day = tip.getUTCDate();
  tip.setUTCDate(1);
  tip.setUTCMonth(tip.getUTCMonth() - months);
  const lastDay = new Date(Date.UTC(tip.getUTCFullYear(), tip.getUTCMonth() + 1, 0)).getUTCDate();
  tip.setUTCDate(Math.min(day, lastDay));
  return exposure.timestamp.map((_, i) => i)
    .filter(i => !months || exposure.timestamp[i] * 1000 >= tip.getTime())
    .sort((a, b) => exposure.timestamp[a] - exposure.timestamp[b] || a - b);
}

export function exposureSeries(exposure: KeyExposureHistory, values: number[] | undefined, samples: number[], totals: number[], unit: ExposureUnit): [number, number | null][] {
  return values ? samples.map(i => [exposure.timestamp[i] * 1000, exposureValue(values[i], totals?.[i], unit)]) : [];
}
