import { HttpResponse } from '@angular/common/http';
import { DOCUMENT, NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, LOCALE_ID, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Meta } from '@angular/platform-browser';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { NgxEchartsDirective, provideEchartsCore } from 'ngx-echarts';
import type { EChartsType } from 'echarts/core';
import { BehaviorSubject, EMPTY, Observable, catchError, filter, map, of, startWith, switchMap } from 'rxjs';
import { KEY_EXPOSURE_DASHBOARD_NAME } from '@app/app.constants';
import { ApiService } from '@app/services/api.service';
import { SeoService } from '@app/services/seo.service';
import { StateService } from '@app/services/state.service';
import { ThemeService } from '@app/services/theme.service';
import { WebsocketService } from '@app/services/websocket.service';
import { isMobile } from '@app/shared/common.utils';
import { download } from '@app/shared/graphs.utils';
import { SharedModule } from '@app/shared/shared.module';
import { ChartColors, breakdownChart, exposureChart } from './key-exposure-charts';
import {
  BTC_LABEL, BTC_PERCENT_LABEL, EXPOSURE_GRAPHS, EXPOSURE_WINDOWS, OUTPUTS_LABEL, OUTPUT_PERCENT_LABEL, PageUnit,
  keyExposureFormatters, summaryGroups,
} from './key-exposure-data';

type RequestState<T> =
  | { status: 'loading' }
  | { status: 'error'; scanPending: boolean }
  | { status: 'ready'; data: T };

const LOADING = { status: 'loading' } as const;
const DESCRIPTION = $localize`:@@pubkey.description:Track which unspent bitcoin outputs have a public key on chain and which keep their key or script behind a hash until spent.`;
const KEYWORDS = $localize`:@@pubkey.keywords:public key visibility, on-chain public keys, key reuse, address reuse, quantum, quantum computing, post-quantum, P2PK, Taproot`;

@Component({
  selector: 'app-key-exposure',
  templateUrl: './key-exposure.component.html',
  styleUrls: ['./key-exposure.component.scss'],
  imports: [SharedModule, RouterLink, NgTemplateOutlet, NgxEchartsDirective],
  providers: [provideEchartsCore({ echarts: () => import('@app/graphs/echarts').then(({ echarts }) => echarts) })],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class KeyExposureComponent {
  private readonly api = inject(ApiService);
  private readonly document = inject(DOCUMENT);
  private readonly themeService = inject(ThemeService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly locale = inject(LOCALE_ID);

  readonly graphInstance = signal<EChartsType | null>(null);
  readonly isBrowser = inject(StateService).isBrowser;
  readonly graph: typeof EXPOSURE_GRAPHS[number] | undefined = this.route.snapshot.data.graph;
  readonly widget = !this.graph;
  readonly format = keyExposureFormatters(this.locale);
  readonly windows = EXPOSURE_WINDOWS;
  readonly exposureInitOptions = { renderer: 'svg' as const };
  readonly exposureBaseOptions = {};
  readonly title = KEY_EXPOSURE_DASHBOARD_NAME;
  private readonly query = toSignal(this.route.queryParamMap, { requireSync: true });
  readonly unit = computed<PageUnit>(() => this.query().get('unit') === 'outputs' ? 'outputs' : 'value');
  readonly exposedOnly = computed(() => this.query().get('filter') !== 'all');
  readonly filters = computed(() => ({ filter: this.exposedOnly() ? null : 'all', unit: this.unit() === 'value' ? null : 'outputs' }));
  readonly historyPercent = signal(false);
  readonly unitLabel = computed(() => this.unit() === 'value' ? BTC_LABEL : OUTPUTS_LABEL);
  readonly percentLabel = computed(() => this.unit() === 'value' ? BTC_PERCENT_LABEL : OUTPUT_PERCENT_LABEL);
  readonly exposureWindow = toSignal(this.route.fragment.pipe(
    map(fragment => this.windows.find(window => window.span === fragment) ?? this.windows[this.windows.length - 1]),
  ), { requireSync: true });

  private readonly publication = new BehaviorSubject(0);
  private indexHash: string;

  private requestState<T>(request: Observable<HttpResponse<T>>): Observable<RequestState<T>> {
    return this.publication.pipe(
      switchMap(round => request.pipe(
        map(response => {
          const hash = response.headers.get('X-Index-Hash');
          if (!hash) {
            throw new Error('Missing index hash');
          }
          if (this.indexHash && hash !== this.indexHash) {
            if (round === 0) {
              this.indexHash = null;
              this.publication.next(1);
            }
            throw new Error('Index hash changed');
          }
          this.indexHash = hash;
          return { status: 'ready', data: response.body } as const;
        }),
        startWith(LOADING),
      )),
      catchError(error => of({ status: 'error', scanPending: error.status === 503 || error.status === 429 } as const)),
    );
  }

  readonly summary = toSignal(this.graph?.path === 'history' ? EMPTY : this.requestState(this.api.getKeyExposureSummary$()), { initialValue: LOADING });
  readonly exposure = toSignal(this.widget || this.graph.path === 'history' ? this.requestState(this.api.getKeyExposureHistory$()) : EMPTY, { initialValue: LOADING });

  private readonly colors = toSignal(this.themeService.themeState$.pipe(
    filter(state => !state.loading),
    map(() => this.readColors()),
  ), { initialValue: this.readColors() });

  private readonly snapshot = computed(() => {
    const summary = this.summary();
    return summary.status === 'ready' ? summary.data : null;
  });
  readonly groups = computed(() => {
    const snapshot = this.snapshot();
    const groups = snapshot ? summaryGroups(snapshot, this.colors().muted) : [];
    return this.exposedOnly() ? groups.filter(group => group.exposed) : groups;
  });
  readonly breakdownOptions = computed(() => breakdownChart(
    this.groups().flatMap(group => group.rows.length ? group.rows : [group]),
    this.unit(), this.format, this.colors(), this.widget || this.mobile,
  ));
  readonly graphs = this.graph ? [this.graph] : EXPOSURE_GRAPHS;

  readonly canShowHistoryPercent = computed(() => {
    const history = this.exposure();
    return this.unit() === 'value' || (history.status === 'ready' && history.data.utxoCount?.length === history.data.height.length);
  });
  readonly showHistoryPercent = computed(() => this.historyPercent() && this.canShowHistoryPercent());

  readonly exposureOptions = computed(() => {
    const exposure = this.exposure();
    return exposure.status === 'ready' ? exposureChart(
      exposure.data, this.unit(), this.showHistoryPercent(), this.exposureWindow(), this.locale, this.mobile, this.format,
      !this.exposedOnly(), this.colors(), this.widget,
    ) : null;
  });

  constructor() {
    const seo = inject(SeoService);
    const meta = inject(Meta);
    if (this.widget) {
      inject(WebsocketService).want(['blocks', 'mempool-blocks', 'stats']);
    }
    seo.setTitle(this.graph?.title ?? this.title);
    seo.setDescription(DESCRIPTION);
    const keywords = meta.addTag({ name: 'keywords', content: KEYWORDS });
    inject(DestroyRef).onDestroy(() => meta.removeTagElement(keywords));
  }

  setFilters(exposedOnly: boolean, unit: PageUnit): void {
    this.router.navigate([], {
      relativeTo: this.route, queryParams: { filter: exposedOnly ? null : 'all', unit: unit === 'outputs' ? unit : null },
      queryParamsHandling: 'merge', preserveFragment: true, replaceUrl: true,
    });
  }

  setTimespan(span: string): void {
    this.router.navigate([], { relativeTo: this.route, fragment: span, queryParamsHandling: 'preserve' });
  }

  downloadGraph(): void {
    const chart = this.graphInstance();
    if (!chart || chart.isDisposed()) {
      return;
    }
    const history = this.graph.path === 'history';
    const name = history ? this.exposureWindow().span : this.graph.path;
    chart.setOption({ backgroundColor: this.colors().background, ...(history && { grid: { bottom: 32 } }) });
    download(chart.getDataURL({ type: 'svg', pixelRatio: 2, excludeComponents: ['dataZoom'] }),
      `public-key-visibility-${name}-${Math.round(Date.now() / 1000)}.svg`);
    chart.setOption({ backgroundColor: 'transparent', ...(history && { grid: { bottom: this.exposureOptions().grid.bottom } }) });
  }

  private readColors(): ChartColors {
    const style = this.isBrowser ? this.document.defaultView.getComputedStyle(this.document.documentElement) : null;
    const getColor = (name: string): string => style?.getPropertyValue(name).trim() || `var(${name})`;
    return {
      background: getColor('--active-bg'),
      surface: getColor('--bg'),
      muted: getColor('--grey'),
      tooltip: getColor('--box-bg'),
      text: getColor('--fg'),
      mutedText: getColor('--transparent-fg'),
      border: getColor('--border-subtle'),
    };
  }

  private get mobile(): boolean {
    return this.isBrowser && isMobile();
  }
}
