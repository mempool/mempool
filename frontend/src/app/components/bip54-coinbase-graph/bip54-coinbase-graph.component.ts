import { ChangeDetectionStrategy, Component, HostBinding, NgZone, OnDestroy, OnInit } from '@angular/core';
import { UntypedFormBuilder, UntypedFormGroup } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { EChartsOption, PieSeriesOption, echarts } from '@app/graphs/echarts';
import { merge, Observable, of, Subscription } from 'rxjs';
import { catchError, map, startWith, switchMap, shareReplay, tap } from 'rxjs/operators';
import { SeoService } from '@app/services/seo.service';
import { StorageService } from '@app/services/storage.service';
import { MiningService, MiningStats } from '@app/services/mining.service';
import { SinglePoolStats } from '@interfaces/node-api.interface';
import { StateService } from '@app/services/state.service';
import { RelativeUrlPipe } from '@app/shared/pipes/relative-url/relative-url.pipe';
import { download, lerpColor } from '@app/shared/graphs.utils';
import { isMobile } from '@app/shared/common.utils';

const WINDOWS = ['24h', '3d', '1w', '1m', '3m', '6m', '1y', '2y', '3y', 'all'];

const ADOPTED_COLORS = ['#43A047', '#C5E1A5'];
const NOT_ADOPTED_COLORS = ['#6b6b6b', '#3d3d3d'];

interface Slice {
  name: string;
  slug: string | null;
  blockCount: number;
  bip54BlockCount: number;
  share: number;
  adopted: boolean;
}

@Component({
  selector: 'app-bip54-coinbase-graph',
  templateUrl: './bip54-coinbase-graph.component.html',
  styleUrls: ['./bip54-coinbase-graph.component.scss'],
  standalone: false,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Bip54CoinbaseGraphComponent implements OnInit, OnDestroy {
  miningWindowPreference: string;
  radioGroupForm: UntypedFormGroup;

  isLoading = true;
  loadError = false;
  bip54DataAvailable = true;
  bip54Pending = false;
  // the chart's pool slices only take a mouse, so the same pools are listed as links too
  tablePools: Slice[] = [];
  chartOptions: EChartsOption = {};
  chartInitOptions = {
    renderer: 'svg',
  };
  timespan = '';
  chartInstance: any = undefined;

  @HostBinding('attr.dir') dir = 'ltr';

  // the split is by whether a pool has adopted, so these must not claim anything about the
  // block counts: a pool under the threshold still mines some compatible coinbases
  readonly adoptedLabel = $localize`:@@mining.bip54-adopted:BIP-54 adopted`;
  readonly notAdoptedLabel = $localize`:@@mining.bip54-not-adopted:BIP-54 not adopted`;

  miningStatsObservable$: Observable<Pick<MiningStats, 'totalBlockCount'>>;
  // decides which timespans are offered: all of them until a request tells how many blocks there are
  private lastStats: Pick<MiningStats, 'totalBlockCount'> = { totalBlockCount: Infinity };
  private fragmentSubscription: Subscription;

  constructor(
    public stateService: StateService,
    private storageService: StorageService,
    private formBuilder: UntypedFormBuilder,
    private miningService: MiningService,
    private seoService: SeoService,
    private router: Router,
    private zone: NgZone,
    private route: ActivatedRoute,
  ) {
  }

  ngOnInit(): void {
    this.seoService.setTitle($localize`:@@mining.bip54-coinbase-title:BIP-54 Coinbase Adoption`);
    this.seoService.setDescription($localize`:@@meta.description.bitcoin.graphs.bip54-coinbase:See what share of Bitcoin blocks was mined by pools that have adopted BIP-54 forward-compatible coinbase transactions, over your desired timeframe.`);

    this.miningWindowPreference = this.miningService.getDefaultTimespan('24h');

    this.radioGroupForm = this.formBuilder.group({ dateSpan: this.miningWindowPreference });
    this.radioGroupForm.controls.dateSpan.setValue(this.miningWindowPreference);

    this.fragmentSubscription = this.route
      .fragment
      .subscribe((fragment) => {
        if (WINDOWS.indexOf(fragment) > -1 && fragment !== this.radioGroupForm.controls.dateSpan.value) {
          this.radioGroupForm.controls.dateSpan.setValue(fragment);
        }
      });

    // both triggers feed a single switchMap, so picking another window also cancels a refresh
    // a new block started for the previous one
    this.miningStatsObservable$ = merge(
      this.radioGroupForm.get('dateSpan').valueChanges
        .pipe(
          startWith(this.radioGroupForm.controls.dateSpan.value), // (trigger when the page loads)
          tap((value) => {
            this.isLoading = true;
            this.loadError = false;
            this.timespan = value;
            this.storageService.setValue('miningWindowPreference', value);
            this.miningWindowPreference = value;
          }),
        ),
      this.stateService.chainTip$
        .pipe(
          map(() => this.miningWindowPreference)
        )
    )
      .pipe(
        switchMap((timespan) => {
          return this.miningService.getMiningStats(timespan).pipe(
            tap(data => {
              this.prepareChartOptions(data);
              this.lastStats = data;
              this.isLoading = false;
              this.loadError = false;
            }),
            // caught in here so the outer stream survives and the next timespan or block retries
            catchError(() => {
              // a failed refresh keeps the chart, which still shows the selected timespan
              if (this.isLoading) {
                this.isLoading = false;
                this.loadError = true;
                this.chartOptions = {};
                this.tablePools = [];
              }
              return of(this.lastStats);
            }),
          );
        }),
        shareReplay({ bufferSize: 1, refCount: true })
      );
  }

  /**
   * One slice per pool, sized by its share of the window and coloured by whether the pool
   * currently mines BIP-54 coinbases. Adopters come first so their combined share reads as a
   * single contiguous arc.
   */
  generateChartSeriesData(adopted: Slice[], notAdopted: Slice[]): PieSeriesOption[] {
    return [
      ...this.groupToSeriesData(adopted),
      ...this.groupToSeriesData(notAdopted),
    ];
  }

  private classifyPools(miningStats: MiningStats): { adopted: Slice[], notAdopted: Slice[] } {
    const adopted: Slice[] = [];
    const notAdopted: Slice[] = [];

    for (const pool of miningStats.pools) {
      const slice: Slice = {
        name: pool.name,
        slug: pool.slug,
        blockCount: pool.blockCount,
        bip54BlockCount: pool.bip54BlockCount ?? 0,
        share: pool.share,
        adopted: this.hasAdoptedBip54(pool),
      };
      (slice.adopted ? adopted : notAdopted).push(slice);
    }

    adopted.sort((a, b) => b.blockCount - a.blockCount);
    notAdopted.sort((a, b) => b.blockCount - a.blockCount);

    return { adopted, notAdopted };
  }

  /**
   * Answered from the pool's recent blocks rather than the selected window, so a long window
   * reaching back before the pool upgraded doesn't report it as not having adopted. Pools that
   * mined nothing recently fall back to the window itself.
   */
  private hasAdoptedBip54(pool: SinglePoolStats): boolean {
    if (typeof pool.bip54Recent === 'boolean') {
      return pool.bip54Recent;
    }
    return pool.blockCount > 0 && (pool.bip54BlockCount ?? 0) / pool.blockCount >= 0.5;
  }

  private groupToSeriesData(slices: Slice[]): PieSeriesOption[] {
    const threshold = isMobile() ? 2 : 0.5;
    const kept = slices.filter(slice => slice.share >= threshold);
    const collapsed = slices.filter(slice => slice.share < threshold);

    // sub-threshold pools are bucketed within their own group, never across it, or the
    // adopted / not adopted split would no longer add up
    if (collapsed.length) {
      const adopted = slices[0].adopted;
      kept.push({
        name: adopted ? $localize`:@@mining.bip54-other-adopted:Other (adopted)` : $localize`:@@mining.bip54-other-not-adopted:Other (not adopted)`,
        slug: null,
        blockCount: collapsed.reduce((total, slice) => total + slice.blockCount, 0),
        bip54BlockCount: collapsed.reduce((total, slice) => total + slice.bip54BlockCount, 0),
        share: collapsed.reduce((total, slice) => total + slice.share, 0),
        adopted,
      });
    }

    let edgeDistance: any = '20%';
    if (isMobile()) {
      edgeDistance = 10;
    }

    return kept.map((slice, index) => {
      const ramp = slice.adopted ? ADOPTED_COLORS : NOT_ADOPTED_COLORS;
      const share = slice.share.toFixed(2);
      return {
        itemStyle: {
          color: lerpColor(ramp[0], ramp[1], kept.length > 1 ? index / (kept.length - 1) : 0),
        },
        value: slice.share,
        name: slice.name + (isMobile() ? `` : ` (${share}%)`),
        label: {
          overflow: 'none',
          color: 'var(--grey)',
          alignTo: 'edge',
          edgeDistance: edgeDistance,
        },
        tooltip: {
          show: !isMobile(),
          backgroundColor: 'rgba(17, 19, 31, 1)',
          borderRadius: 4,
          shadowColor: 'rgba(0, 0, 0, 0.5)',
          textStyle: {
            color: 'var(--tooltip-grey)',
          },
          borderColor: '#000',
          formatter: () => {
            const header = `<b style="color: white">${echarts.format.encodeHTML(slice.name)} (${share}%)</b><br>`;
            if (!slice.adopted) {
              // no block count here: the line above already says the pool mines none, so a
              // number underneath reads as a BIP-54 count
              return header + this.notAdoptedLabel;
            }
            const status = header + this.adoptedLabel + `<br>`;
            const bip54 = slice.bip54BlockCount.toString();
            if (slice.bip54BlockCount === slice.blockCount) {
              return status + $localize`${ bip54 }:INTERPOLATION: blocks`;
            }
            // partial: the pool upgraded partway through this window
            const blocks = slice.blockCount.toString();
            return status + $localize`:@@mining.bip54-blocks-of:${ bip54 }:BIP54_BLOCKS: of ${ blocks }:TOTAL_BLOCKS: blocks`;
          }
        },
        data: slice.slug ?? (9999 as any),
      } as PieSeriesOption;
    });
  }

  prepareChartOptions(miningStats: MiningStats): void {
    // a backend that predates these fields sends neither, which means "unknown", not "no pool
    // has adopted" — reporting 0% here would be a claim about mining pools that we can't make
    this.bip54DataAvailable = miningStats.pools.some(pool => typeof pool.bip54BlockCount === 'number');
    // right after an upgrade the backend is still tagging older blocks, and until it reaches
    // them their pools would read as not adopted
    this.bip54Pending = this.bip54DataAvailable && miningStats.bip54Pending === true;
    if (!this.bip54DataAvailable || this.bip54Pending) {
      this.chartOptions = {};
      this.tablePools = [];
      return;
    }

    const { adopted, notAdopted } = this.classifyPools(miningStats);
    this.tablePools = [...adopted, ...notAdopted];

    let pieSize = ['40%', '75%']; // Desktop
    if (isMobile()) {
      pieSize = ['30%', '60%'];
    }
    // the headline is the combined share of the pools that have adopted, which is what the
    // green arc adds up to
    const adoptedBlockCount = adopted.reduce((total, pool) => total + pool.blockCount, 0);
    const share = miningStats.blockCount ? (adoptedBlockCount / miningStats.blockCount * 100) : 0;
    const fontSize = isMobile() ? 22 : 30;

    this.chartOptions = {
      animation: false,
      title: {
        text: `${share.toFixed(1)}%`,
        subtext: this.adoptedLabel,
        left: 'center',
        top: 'center',
        itemGap: 0,
        textStyle: {
          fontSize: fontSize,
          lineHeight: fontSize,
          color: ADOPTED_COLORS[0],
        },
        subtextStyle: {
          fontSize: isMobile() ? 11 : 13,
          color: 'var(--grey)',
        },
      },
      tooltip: {
        trigger: 'item',
        textStyle: {
          align: 'left',
        }
      },
      legend: {
        top: 'top',
        // a key for now, not a control: toggling would need the shares renormalised
        selectedMode: false,
        data: [
          {
            name: this.adoptedLabel,
            icon: 'roundRect',
            itemStyle: { color: ADOPTED_COLORS[0], borderWidth: 0 },
            textStyle: { color: 'var(--fg)' },
          },
          {
            name: this.notAdoptedLabel,
            icon: 'roundRect',
            itemStyle: { color: NOT_ADOPTED_COLORS[0], borderWidth: 0 },
            textStyle: { color: 'var(--fg)' },
          },
        ],
      },
      series: [
        {
          // invisible disc filling the donut hole, so hovering the percentage explains
          // where it comes from
          type: 'pie',
          radius: [0, pieSize[0]],
          label: { show: false },
          labelLine: { show: false },
          cursor: 'default',
          itemStyle: { color: 'transparent', borderWidth: 0 },
          emphasis: { scale: false, itemStyle: { color: 'transparent', borderWidth: 0 } },
          data: [{
            value: 1,
            name: '',
            tooltip: {
              show: true,
              backgroundColor: 'rgba(17, 19, 31, 1)',
              borderRadius: 4,
              shadowColor: 'rgba(0, 0, 0, 0.5)',
              textStyle: {
                color: 'var(--tooltip-grey)',
              },
              borderColor: '#000',
              formatter: () => {
                const adoptedBlocks = adoptedBlockCount.toString();
                const total = miningStats.blockCount.toString();
                return $localize`:@@mining.bip54-summary:Pools that have adopted BIP-54 found ${ adoptedBlocks }:ADOPTED_BLOCKS: of the ${ total }:TOTAL_BLOCKS: blocks mined in this period.`;
              }
            },
            data: 9999 as any,
          }],
        },
        {
          minShowLabelAngle: 1.8,
          name: 'Mining pool',
          type: 'pie',
          radius: pieSize,
          data: this.generateChartSeriesData(adopted, notAdopted),
          labelLine: {
            lineStyle: {
              width: 2,
            },
          },
          label: {
            fontSize: 14,
            formatter: (serie) => `${serie.name === 'Binance Pool' ? 'Binance\nPool' : serie.name}`,
          },
          itemStyle: {
            borderRadius: 1,
            borderWidth: 1,
            borderColor: 'var(--bg)',
          },
          emphasis: {
            itemStyle: {
              shadowBlur: 40,
              shadowColor: 'var(--bg)',
            },
            labelLine: {
              lineStyle: {
                width: 3,
              }
            }
          }
        },
        // empty series that exist only to give the two legend entries a name to match:
        // echarts drops legend data that names neither a series nor a data item
        ...[
          { label: this.adoptedLabel, color: ADOPTED_COLORS[0] },
          { label: this.notAdoptedLabel, color: NOT_ADOPTED_COLORS[0] },
        ].map(entry => ({
          type: 'pie' as const,
          name: entry.label,
          // a pie with no data draws a lightgray placeholder circle that would cover the
          // donut hole, so the stub is sized to nothing and painted transparent
          radius: 0,
          emptyCircleStyle: { color: 'transparent' },
          itemStyle: { color: entry.color },
          data: [],
        })),
      ],
    };
  }

  onChartInit(ec): void {
    // the chart is recreated when data comes back after an unavailable window
    if (this.chartInstance === ec) {
      return;
    }

    this.chartInstance = ec;
    this.chartInstance.on('click', (e) => {
      if (e.data.data === 9999) { // "Other"
        return;
      }
      this.zone.run(() => {
        const url = new RelativeUrlPipe(this.stateService).transform(`/mining/pool/${e.data.data}`);
        this.router.navigate([url]);
      });
    });
  }

  onSaveChart(): void {
    if (!this.chartInstance) {
      return;
    }
    const now = new Date();
    this.chartOptions.backgroundColor = 'var(--active-bg)';
    this.chartInstance.setOption(this.chartOptions);
    download(this.chartInstance.getDataURL({
      pixelRatio: 2,
      excludeComponents: ['dataZoom'],
    }), `bip54-coinbase-${this.timespan}-${Math.round(now.getTime() / 1000)}.svg`);
    this.chartOptions.backgroundColor = 'none';
    this.chartInstance.setOption(this.chartOptions);
  }

  ngOnDestroy(): void {
    this.fragmentSubscription?.unsubscribe();
  }
}
