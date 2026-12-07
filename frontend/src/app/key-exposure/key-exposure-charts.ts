import { chartColors } from '@app/app.constants';
import { color } from 'echarts/core';
import type { EChartsOption, LineSeriesOption } from '@app/graphs/echarts';
import { formatterXAxis } from '@app/shared/graphs.utils';
import type { KeyExposureHistory } from '@interfaces/key-exposure.interface';
import type { SliderDataZoomComponentOption } from 'echarts';
import type { GridComponentOption, LegendComponentOption, TooltipComponentOption } from 'echarts/components';
import {
  BTC_LABEL, BTC_PERCENT_LABEL, OUTPUTS_LABEL, OUTPUT_PERCENT_LABEL, BROADCAST_SCRIPTS, DESIGN_SCRIPTS, REUSED_SCRIPTS, BreakdownAmount, CATEGORIES, EXPOSURE_WINDOWS,
  ExposureUnit, PageUnit, KeyExposureFormatters, exposureSamples, exposureSeries, exposureValue,
} from './key-exposure-data';

export interface ChartColors {
  background: string;
  surface: string;
  muted: string;
  text: string;
  tooltip: string;
  mutedText: string;
  border: string;
}

function zoomSlider(colors: ChartColors): SliderDataZoomComponentOption {
  return {
    type: 'slider',
    showDetail: false,
    brushSelect: false,
    borderColor: colors.border,
    fillerColor: color.modifyAlpha(chartColors[5], 0.15),
    handleStyle: { color: colors.muted },
    selectedDataBackground: {
      lineStyle: { color: colors.text, opacity: 0.45 },
      areaStyle: { opacity: 0 },
    },
  };
}

interface ChartPoint {
  seriesId: string;
  dataIndex: number;
  value: [number, number | null];
  marker: string;
  seriesName: string;
}

function chartTooltip(colors: ChartColors): TooltipComponentOption {
  return {
    renderMode: 'html',
    backgroundColor: colors.tooltip,
    borderRadius: 4,
    shadowColor: colors.border,
    borderColor: colors.border,
    textStyle: { color: colors.text, align: 'left' },
  };
}

function legendItem(name: string, color: string): { name: string; icon: string; itemStyle: { color: string } } {
  return { name, icon: 'roundRect', itemStyle: { color } };
}

function legendColors({ text, muted }: ChartColors): LegendComponentOption {
  return {
    left: 'center',
    textStyle: { color: text },
    inactiveColor: muted,
  };
}

// Plain legends wrap complete names when a dashboard card is too narrow for one row.
const compactLegend = { type: 'plain' as const, itemWidth: 10, itemHeight: 8, itemGap: 5 };

function splitLine(color: string): { lineStyle: { type: 'dotted'; color: string; opacity: number } } {
  return { lineStyle: { type: 'dotted', color, opacity: 0.25 } };
}

// Match the CSS stripe on dashboard swatches.
function broadcastDecal(colors: ChartColors): LineSeriesOption['itemStyle']['decal'] {
  return { color: color.modifyAlpha(colors.muted, 0.5), rotation: -Math.PI / 4, dashArrayX: [8, 0], dashArrayY: [2, 6] };
}

export function breakdownChart(
  rows: BreakdownAmount[],
  unit: PageUnit, format: KeyExposureFormatters, colors: ChartColors, compact: boolean,
): EChartsOption {
  const total = rows.reduce((sum, row) => sum + row[unit], 0);
  return {
    animation: false,
    tooltip: {
      ...chartTooltip(colors),
      trigger: 'item',
      confine: true,
      formatter: ({ name, value }: { name: string; value: number }): string => {
        const amount = unit === 'value' ? format.outputBtc(value) : $localize`:@@pubkey.breakdown-output-count:${format.count(value)} outputs`;
        return `<b>${name}</b><br>${amount} (${format.percent(value, total)})`;
      },
    },
    series: [{
      type: 'pie',
      radius: ['20%', compact ? '68%' : '80%'],
      stillShowZeroSum: false,
      minAngle: 1.5,
      // Keep small script slices separate and suppress their labels at the pool ranking's cutoff.
      minShowLabelAngle: 1.8,
      label: { color: colors.mutedText, fontSize: compact ? 12 : 14, alignTo: 'edge', edgeDistance: 3, distanceToLabelLine: 3, overflow: 'break' },
      labelLine: { length: 6, length2: 4, lineStyle: { width: 2 } },
      itemStyle: { borderWidth: 1, borderColor: colors.surface, borderRadius: 1 },
      emphasis: { itemStyle: { shadowBlur: 16, shadowColor: 'rgba(0, 0, 0, 0.35)' }, labelLine: { lineStyle: { width: 3 } } },
      data: rows.filter(row => row[unit] > 0).map(row => ({
        name: row.label, value: row[unit], itemStyle: { color: row.color, decal: row.broadcast ? broadcastDecal(colors) : undefined },
      })),
    }],
  };
}

export function exposureChart(
  exposure: KeyExposureHistory, pageUnit: PageUnit, percent: boolean, window: typeof EXPOSURE_WINDOWS[number],
  locale: string, mobile: boolean, format: KeyExposureFormatters, includeHidden: boolean, colors: ChartColors, widget: boolean,
): EChartsOption & { grid: GridComponentOption } {
  const compact = widget || mobile;
  const samples = exposureSamples(exposure, window.months);
  const btc = pageUnit === 'value';
  const unit: ExposureUnit = percent ? 'percent' : btc ? 'btc' : 'outputs';
  const totals = btc ? exposure.utxoValue : exposure.utxoCount;
  const values = exposure[pageUnit];
  const hidden = btc ? exposure.hiddenValue : exposure.hiddenOutputs;
  const exposedSeries = CATEGORIES.map(({ key, label, color }) => ({ id: key, label, color, values: values[key] }));
  const hiddenSeries = BROADCAST_SCRIPTS.map(({ key, label, color }) => ({
    id: `broadcast-${key}`, label, color, values: includeHidden ? hidden?.[key] : undefined,
  }));
  const tooltip = (params: ChartPoint[]): string => {
    const sample = samples[params[0]?.dataIndex];
    if (sample === undefined) {
      return '';
    }
    const supply = totals?.[sample];
    const design = DESIGN_SCRIPTS.reduce((sum, { key }) => sum + values[key][sample], 0);
    const reused = REUSED_SCRIPTS.reduce((sum, { key }) => sum + values[key][sample], 0);
    const date = formatterXAxis(locale, window.span, exposure.timestamp[sample] * 1000);
    const height = format.count(exposure.height[sample]);
    return [
      `<b style="margin-left: 2px">${date}</b>`,
      ...params.map(point => {
        const marker = point.seriesId.startsWith('broadcast-') ? `<span class="key-exposure-broadcast-marker">${point.marker}</span>` : point.marker;
        return `${marker} ${point.seriesName}: ${format.value(point.value[1], unit)}`;
      }),
      $localize`:@@pubkey.history-key-on-chain-total:Key in output: ${format.value(exposureValue(design, supply, unit), unit)}`,
      $localize`:@@pubkey.history-address-reuse-total:Key revealed by reuse: ${format.value(exposureValue(reused, supply, unit), unit)}`,
      `<small>${$localize`:@@pubkey.chart-block:Block ${height}`}</small>`,
    ].join('<br>');
  };

  return {
    animation: false,
    useUTC: true,
    grid: { top: compact ? (includeHidden && hidden ? 95 : 75) : 65, left: mobile ? 49 : 61, right: 20, bottom: widget ? 30 : mobile ? 80 : 70 },
    legend: {
      ...(compact && compactLegend),
      top: 'top',
      ...legendColors(colors),
      data: [...exposedSeries, ...(includeHidden && hidden ? hiddenSeries : [])].map(({ label, color }) => legendItem(label, color)),
    },
    tooltip: {
      ...chartTooltip(colors), confine: true, trigger: 'axis', axisPointer: { type: 'line' }, formatter: tooltip,
      padding: mobile ? 6 : 10,
      extraCssText: 'max-width: 100%; white-space: normal',
    },
    xAxis: {
      type: 'time',
      splitNumber: mobile || widget ? 5 : 10,
      axisLabel: { color: colors.text, hideOverlap: true },
    },
    yAxis: {
      type: 'value',
      name: percent ? (btc ? BTC_PERCENT_LABEL : OUTPUT_PERCENT_LABEL) : (btc ? BTC_LABEL : OUTPUTS_LABEL),
      nameTextStyle: { color: colors.text, align: 'left' },
      min: 0,
      axisLabel: { color: colors.text, formatter: percent ? (value: number): string => format.value(value, 'percent') : format.compact },
      splitLine: splitLine(colors.mutedText),
    },
    dataZoom: widget ? [] : [
      { type: 'inside', filterMode: 'none', zoomLock: true, minSpan: 5, moveOnMouseMove: false, start: 0, end: 100 },
      { ...zoomSlider(colors), realtime: true, left: 20, right: 15 },
    ],
    // Keep series IDs stable when merging so hiding the extra tier clears its data.
    series: [...exposedSeries, ...hiddenSeries].map(({ id, label, color, values }) => ({
      id,
      name: label,
      type: 'line',
      stack: 'exposure',
      showSymbol: false,
      symbol: 'none',
      legendHoverLink: false,
      lineStyle: { width: 0 },
      areaStyle: { opacity: 1 },
      itemStyle: { decal: id.startsWith('broadcast-') ? broadcastDecal(colors) : undefined },
      color,
      emphasis: { disabled: true },
      data: exposureSeries(exposure, values, samples, totals, unit),
    })),
  };
}
