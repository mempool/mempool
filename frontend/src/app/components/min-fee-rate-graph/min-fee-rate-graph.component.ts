import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Inject, Input, LOCALE_ID, NgZone, OnDestroy, OnInit } from '@angular/core';
import { EChartsOption } from '@app/graphs/echarts';
import { Observable, Subject, of } from 'rxjs';
import { catchError, filter, map, share, startWith, switchMap, takeUntil, tap } from 'rxjs/operators';
import { SeoService } from '@app/services/seo.service';
import { UntypedFormBuilder, UntypedFormControl, UntypedFormGroup } from '@angular/forms';
import { download } from '@app/shared/graphs.utils';
import { StorageService } from '@app/services/storage.service';
import { MiningService } from '@app/services/mining.service';
import { RelativeUrlPipe } from '@app/shared/pipes/relative-url/relative-url.pipe';
import { StateService } from '@app/services/state.service';
import { ActivatedRoute, Router } from '@angular/router';
import { MinFeeRateDay } from '@app/interfaces/node-api.interface';
import {
  DEFAULT_MIN_FEE_RATE_THRESHOLD, MIN_FEE_RATE_TIMESPAN_MIN_DAYS, MIN_FEE_RATE_TIMESPANS, MinFeeRateService, RATE_EPSILON, THRESHOLD_GRAB_RADIUS,
} from '@app/services/min-fee-rate.service';

const HIGHLIGHT_COLOR = '#7CB342';
const DEFAULT_BAR_COLOR = '#FB8C00';

@Component({
  selector: 'app-min-fee-rate-graph',
  templateUrl: './min-fee-rate-graph.component.html',
  styleUrls: ['./min-fee-rate-graph.component.scss'],
  styles: [`
    .loadingGraphs {
      position: absolute;
      top: 50%;
      left: calc(50% - 15px);
      z-index: 99;
    }
  `],
  standalone: false,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MinFeeRateGraphComponent implements OnInit, OnDestroy {
  @Input() right: number | string = 45;
  @Input() left: number | string = 75;

  private destroy$ = new Subject<void>();

  miningWindowPreference: string;
  minDays = MIN_FEE_RATE_TIMESPAN_MIN_DAYS;
  radioGroupForm: UntypedFormGroup;
  // Outside radioGroupForm: a control may only belong to one container.
  thresholdControl: UntypedFormControl;

  chartOptions: EChartsOption = {};
  chartInitOptions = {
    renderer: 'svg',
  };

  statsObservable$: Observable<any>;
  isLoading = true;
  timespan = '';
  coverageStart: number | null = null;
  loadError = false;
  chartInstance: any = undefined;

  data: MinFeeRateDay[] = [];
  threshold = DEFAULT_MIN_FEE_RATE_THRESHOLD;

  private dragging = false;
  private suppressClick = false;

  constructor(
    @Inject(LOCALE_ID) public locale: string,
    private seoService: SeoService,
    private minFeeRateService: MinFeeRateService,
    private formBuilder: UntypedFormBuilder,
    private storageService: StorageService,
    private miningService: MiningService,
    public stateService: StateService,
    private router: Router,
    private zone: NgZone,
    private route: ActivatedRoute,
    private cd: ChangeDetectorRef,
  ) {
    this.radioGroupForm = this.formBuilder.group({ dateSpan: '1m' });
    this.radioGroupForm.controls.dateSpan.setValue('1m');
    this.thresholdControl = this.formBuilder.control(DEFAULT_MIN_FEE_RATE_THRESHOLD);
  }

  ngOnInit(): void {
    this.seoService.setTitle($localize`:@@0d0e7374a2ff84cfdaf3f96c455885328747d359:Minimum Daily Fee Rate`);
    this.seoService.setDescription($localize`:@@meta.description.bitcoin.graphs.min-fee-rate:See the lowest fee rate that earned block inclusion on fee merit each day, excluding prioritized and accelerated transactions.`);
    this.miningWindowPreference = this.miningService.getDefaultTimespan('1m');
    this.radioGroupForm = this.formBuilder.group({ dateSpan: this.miningWindowPreference });
    this.radioGroupForm.controls.dateSpan.setValue(this.miningWindowPreference);

    this.route.fragment
      .pipe(takeUntil(this.destroy$))
      .subscribe((fragment) => {
        // No fragment is the page as first opened, e.g. after Back from a period click.
        const timespan = fragment || this.miningWindowPreference;
        if (MIN_FEE_RATE_TIMESPANS.indexOf(timespan) > -1 && this.radioGroupForm.controls.dateSpan.value !== timespan) {
          this.radioGroupForm.controls.dateSpan.setValue(timespan);
        }
      });

    this.thresholdControl.valueChanges
      .pipe(takeUntil(this.destroy$))
      .subscribe((value) => {
        const parsed = parseFloat(value);
        this.threshold = isNaN(parsed) || parsed < 0 ? 0 : parsed;
        if (this.chartInstance && this.data.length) {
          this.applyThreshold();
        } else {
          this.prepareChartOptions();
        }
        this.cd.markForCheck();
      });

    this.statsObservable$ = this.radioGroupForm.get('dateSpan').valueChanges.pipe(
      startWith(this.radioGroupForm.controls.dateSpan.value),
      // A click sets the value twice, once from the radio and once from the fragment.
      filter((timespan) => timespan !== this.timespan),
      switchMap((timespan) => {
        this.storageService.setValue('miningWindowPreference', timespan);
        this.timespan = timespan;
        this.isLoading = true;
        this.loadError = false;
        return this.minFeeRateService.getMinFeeRates$(timespan)
          .pipe(
            // Withheld days can make the published count fall short of a period that
            // still spans its calendar range, so the fitted period is fetched, not just
            // selected. Not through the control: that would save it as the shared preference.
            switchMap((response) => {
              const fitted = this.minFeeRateService.fitTimespan(timespan, parseInt(response.headers.get('x-total-count'), 10));
              if (fitted === timespan) {
                return of(response);
              }
              this.radioGroupForm.controls.dateSpan.setValue(fitted, { emitEvent: false });
              this.timespan = fitted;
              return this.minFeeRateService.getMinFeeRates$(fitted);
            }),
            tap((response) => {
              this.data = response.body || [];
              this.prepareChartOptions();
              this.isLoading = false;
              this.cd.markForCheck();
            }),
            map((response) => {
              this.coverageStart = this.minFeeRateService.getCoverageStart(response);
              return { dayCount: parseInt(response.headers.get('x-total-count'), 10) };
            }),
            catchError(() => {
              this.loadError = true;
              this.coverageStart = null;
              // Nothing is loaded: unchecking the period lets a click on it retry.
              this.timespan = '';
              this.radioGroupForm.controls.dateSpan.setValue(null, { emitEvent: false });
              this.data = [];
              this.prepareChartOptions();
              this.isLoading = false;
              this.cd.markForCheck();
              // Keeps the period buttons on screen, so another period can still be picked.
              return of({ dayCount: 0 });
            }),
          );
      }),
      share(),
    );
  }

  formatFeeRate(val: number): string {
    return this.minFeeRateService.formatFeeRate(val);
  }

  private formatAxisDate(value: number): string {
    const date = new Date(value);
    const isMonthStart = date.getUTCDate() === 1 && date.getUTCHours() === 0 &&
      date.getUTCMinutes() === 0 && date.getUTCSeconds() === 0;
    return date.toLocaleDateString(this.locale, isMonthStart
      ? { year: 'numeric', month: 'short', timeZone: 'UTC' }
      : { month: 'short', day: 'numeric', timeZone: 'UTC' });
  }

  private formatTooltipDate(value: number): string {
    return new Date(value).toLocaleDateString(this.locale, {
      year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC',
    });
  }

  prepareChartOptions(): void {
    const seriesData = this.data.map(d => [d.timestamp * 1000, d.minRate, d.minHeight]);
    const hasData = seriesData.length > 0;

    this.chartOptions = {
      title: hasData ? undefined : {
        textStyle: { color: 'grey', fontSize: 15 },
        text: this.loadError
          ? $localize`:@@822972b5d47ee555d3be0c7ab9aae8090ecdf7bc:Error loading data.`
          : $localize`:@@23555386d8af1ff73f297e89dd4af3f4689fb9dd:Indexing blocks`,
        left: 'center',
        top: 'center',
      },
      color: [DEFAULT_BAR_COLOR],
      animation: false,
      useUTC: true,
      grid: {
        right: this.right,
        left: this.left,
        bottom: 80,
        top: 20,
      },
      tooltip: {
        show: !this.isMobile(),
        trigger: 'axis',
        axisPointer: {
          type: 'none'
        },
        backgroundColor: 'rgba(17, 19, 31, 1)',
        borderRadius: 4,
        shadowColor: 'rgba(0, 0, 0, 0.5)',
        textStyle: {
          color: 'var(--tooltip-grey)',
          align: 'left',
        },
        borderColor: '#000',
        formatter: function (data: any): string {
          if (data.length <= 0) {
            return '';
          }
          let tooltip = `<b style="color: white; margin-left: 2px">${this.formatTooltipDate(+data[0].data[0])}</b><br>`;
          tooltip += `${data[0].marker} ` + $localize`:@@mining.min-fee-rate.tooltip-rate:Min fee rate` + `: ${this.formatFeeRate(data[0].data[1])} sats/vByte<br>`;
          tooltip += `<small>` + $localize`:@@mining.min-fee-rate.tooltip-block:At block: ${data[0].data[2]}:block:` + `</small>`;
          return tooltip;
        }.bind(this)
      },
      xAxis: !hasData ? undefined : {
        type: 'time',
        axisLine: { onZero: true },
        axisLabel: {
          formatter: (val: number): string => this.formatAxisDate(val),
          align: 'center',
          fontSize: 11,
          lineHeight: 12,
          hideOverlap: true,
          padding: [0, 5],
        },
      },
      yAxis: !hasData ? undefined : {
        position: 'left',
        axisLabel: {
          color: 'rgb(110, 112, 121)',
          formatter: (val): string => `${this.formatFeeRate(val)} sat/vB`,
        },
        splitLine: {
          lineStyle: {
            type: 'dotted',
            color: 'var(--transparent-fg)',
            opacity: 0.25,
          }
        },
        type: 'value',
      },
      series: !hasData ? undefined : [{
        zlevel: 0,
        name: 'Min fee rate',
        data: seriesData,
        type: 'bar',
        barWidth: '90%',
        barMaxWidth: 50,
        markLine: {
          // zrender drops events whose topmost hit is silent, which would block the drag.
          silent: false,
          symbol: 'none',
          lineStyle: {
            color: 'var(--transparent-fg)',
            type: 'dashed',
            opacity: 1,
            width: 1,
          },
          data: this.thresholdLineData(),
        }
      }],
      visualMap: !hasData ? undefined : {
        show: false,
        dimension: 1,
        pieces: this.thresholdPieces(),
      },
      dataZoom: !hasData ? undefined : [{
        type: 'inside',
        realtime: true,
        zoomLock: true,
        maxSpan: 100,
        minSpan: 5,
        moveOnMouseMove: false,
      }, {
        showDetail: false,
        show: true,
        type: 'slider',
        brushSelect: false,
        realtime: true,
        left: 20,
        right: 15,
        selectedDataBackground: {
          lineStyle: { color: '#fff', opacity: 0.45 },
          areaStyle: { opacity: 0 },
        },
      }],
    };
  }

  private thresholdLineData() {
    return [{
      yAxis: this.threshold,
      label: {
        show: true,
        position: 'insideEndTop',
        formatter: (): string => `${this.formatFeeRate(this.threshold)} sat/vB`,
        color: 'var(--fg)',
        fontSize: 11,
      }
    }];
  }

  private thresholdPieces(): { lte?: number, gt?: number, color: string }[] {
    const edge = this.threshold + RATE_EPSILON;
    return [
      { lte: edge, color: HIGHLIGHT_COLOR },
      { gt: edge, color: DEFAULT_BAR_COLOR },
    ];
  }

  private isOnThresholdLine(point: number[]): boolean {
    if (!this.chartInstance.containPixel('grid', point)) {
      return false;
    }
    const lineY = this.chartInstance.convertToPixel({ yAxisIndex: 0 }, this.threshold);
    return Math.abs(point[1] - lineY) <= THRESHOLD_GRAB_RADIUS;
  }

  onChartInit(ec): void {
    if (this.chartInstance !== undefined) {
      return;
    }

    this.chartInstance = ec;

    this.chartInstance.on('click', (e) => {
      if (this.suppressClick) {
        this.suppressClick = false;
        return;
      }
      if (e.componentType !== 'series') {
        return;
      }
      this.zone.run(() => {
        const url = new RelativeUrlPipe(this.stateService).transform(`/block/${e.data[2]}`);
        this.router.navigate([url]);
      });
    });

    const zr = this.chartInstance.getZr();

    zr.on('mousedown', (e) => {
      this.suppressClick = false;
      if (!this.isOnThresholdLine([e.offsetX, e.offsetY])) {
        return;
      }
      this.dragging = true;
      zr.setCursorStyle('ns-resize');
    });

    zr.on('mousemove', (e) => {
      if (this.dragging) {
        this.dragThresholdTo(e.offsetY);
        zr.setCursorStyle('ns-resize');
      } else if (this.isOnThresholdLine([e.offsetX, e.offsetY])) {
        zr.setCursorStyle('ns-resize');
      }
    });

    const endDrag = (): void => {
      if (!this.dragging) {
        return;
      }
      this.dragging = false;
      this.suppressClick = true;
      this.zone.run(() => {
        this.thresholdControl.setValue(this.threshold);
      });
    };
    zr.on('mouseup', endDrag);
    zr.on('globalout', endDrag);
  }

  private dragThresholdTo(offsetY: number): void {
    const rate = this.chartInstance.convertFromPixel({ yAxisIndex: 0 }, offsetY);
    this.threshold = Math.max(0, parseFloat(this.formatFeeRate(rate)));
    this.thresholdControl.setValue(this.threshold, { emitEvent: false });
    this.applyThreshold();
  }

  // Merged into the live chart: rebuilding chartOptions would reset the user's zoom.
  private applyThreshold(): void {
    const lineData = this.thresholdLineData();
    const pieces = this.thresholdPieces();
    this.chartOptions.series[0].markLine.data = lineData;
    Object.assign(this.chartOptions.visualMap as object, { pieces });
    this.chartInstance.setOption({
      series: [{ markLine: { data: lineData } }],
      visualMap: { show: false, dimension: 1, pieces },
    });
  }

  isMobile(): boolean {
    return (window.innerWidth <= 767.98);
  }

  onSaveChart(): void {
    // @ts-ignore
    const prevBottom = this.chartOptions.grid.bottom;
    const now = new Date();
    // @ts-ignore
    this.chartOptions.grid.bottom = 40;
    this.chartOptions.backgroundColor = 'var(--active-bg)';
    this.chartInstance.setOption(this.chartOptions);
    download(this.chartInstance.getDataURL({
      pixelRatio: 2,
      excludeComponents: ['dataZoom'],
    }), `min-fee-rate-${this.timespan}-${Math.round(now.getTime() / 1000)}.svg`);
    // @ts-ignore
    this.chartOptions.grid.bottom = prevBottom;
    this.chartOptions.backgroundColor = 'none';
    this.chartInstance.setOption(this.chartOptions);
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }
}
