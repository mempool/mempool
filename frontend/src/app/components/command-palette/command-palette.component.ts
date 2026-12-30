import { Location } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, HostListener, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { NavigationStart, Router } from '@angular/router';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { BehaviorSubject, Observable, Subscription, combineLatest, merge, of, timer } from 'rxjs';
import { catchError, distinctUntilChanged, filter, map, shareReplay, startWith, switchMap, tap } from 'rxjs/operators';
import { ApiService } from '@app/services/api.service';
import { ElectrsApiService } from '@app/services/electrs-api.service';
import { LanguageService } from '@app/services/language.service';
import { NavigationService } from '@app/services/navigation.service';
import { SearchPool, SearchService, SearchTarget } from '@app/services/search.service';
import { Env, StateService } from '@app/services/state.service';
import { WalletAccessService } from '@app/services/wallet-access.service';
import { copyToClipboard, isMac } from '@app/shared/common.utils';
import { RelativeUrlPipe } from '@app/shared/pipes/relative-url/relative-url.pipe';
import { ShortenStringPipe } from '@app/shared/pipes/shorten-string-pipe/shorten-string.pipe';
import { Network, findOtherNetworks, getTargetUrl, needBaseModuleChange } from '@app/shared/regex.utils';
import { decodeRawTransaction } from '@app/shared/transaction.utils';

interface PaletteItem {
  label: string;
  sub?: string;
  term?: string;
  keywords?: string;
  svg?: string;
  viewBox?: string;
  icon?: string;
  poolSlug?: string;
  key?: string;
  inactive?: boolean;
  disabled?: boolean;
  url?: string;
  href?: string;
  copy?: string;
  search?: string;
  index?: number;
}

interface PaletteGroup {
  title: string;
  items: PaletteItem[];
}

interface LightningResults {
  nodes: any[];
  channels: any[];
  failed?: boolean;
}

const MAX_RESULTS = 5;
const MAX_COMMANDS = 3;
const MAX_SEARCH_LENGTH = 130;

@Component({
  selector: 'app-command-palette',
  templateUrl: './command-palette.component.html',
  styleUrls: ['./command-palette.component.scss'],
  standalone: false,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CommandPaletteComponent implements OnInit, OnDestroy {
  @ViewChild('searchInput') searchInput?: ElementRef<HTMLInputElement>;
  @ViewChild('closeHelp') closeHelp?: ElementRef<HTMLButtonElement>;

  readonly openKey = isMac() ? '⌘K' : 'Ctrl K';
  readonly newTabKey = isMac() ? '⌘↵' : 'Ctrl ↵';
  readonly shortcuts = this.getShortcuts();

  text = '';
  groups: PaletteGroup[] = [];
  items: PaletteItem[] = [];
  activeItem: PaletteItem | undefined;
  copiedItem: PaletteItem | undefined;
  openingSearch = '';
  loadingLightning = false;
  pending = false;
  error = '';
  showHelp = false;

  private env: Env = this.stateService.env;
  private text$ = new BehaviorSubject<string>('');
  private pools$ = new BehaviorSubject<SearchPool[]>([]);
  private liquidTarget$: Observable<SearchTarget | null> | null = null;
  private rawTransaction: string | null = null;
  private shortenString = new ShortenStringPipe();
  private subscriptions = new Subscription();
  private openingSubscription: Subscription | undefined;
  private closeTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private activeModal: NgbActiveModal,
    private apiService: ApiService,
    private cd: ChangeDetectorRef,
    private electrsApiService: ElectrsApiService,
    private languageService: LanguageService,
    private location: Location,
    private navigationService: NavigationService,
    private relativeUrlPipe: RelativeUrlPipe,
    private router: Router,
    private searchService: SearchService,
    private stateService: StateService,
    private walletAccessService: WalletAccessService,
  ) { }

  ngOnInit(): void {
    this.subscriptions.add(this.searchService.getMiningPools$().subscribe((pools) => this.pools$.next(pools)));

    this.subscriptions.add(combineLatest([
      this.text$.pipe(distinctUntilChanged()),
      this.walletAccessService.walletAvailable$.pipe(startWith(false)),
    ]).pipe(
      tap(([text]) => {
        const isLiquidHash = this.env.BASE_MODULE === 'liquid' && this.searchService.match(text).txId;
        this.liquidTarget$ = isLiquidHash ? this.searchService.resolve$(text).pipe(shareReplay(1)) : null;
        this.rawTransaction = this.getRawTransaction(text);
      }),
      map(([text, walletAvailable]) => ({ text, walletAvailable, isSearchable: text.length > 0 && text.length <= MAX_SEARCH_LENGTH })),
      switchMap(({ text, walletAvailable, isSearchable }) => combineLatest([
        text ? this.pools$ : of([]),
        isSearchable ? this.delayRequest$(this.electrsApiService.getAddressesByPrefix$(text).pipe(catchError(() => of([])))) : of([]),
        isSearchable ? this.delayRequest$(this.searchLightning$(text)) : of<LightningResults>({ nodes: [], channels: [] }),
        isSearchable ? this.delayRequest$(this.searchService.getLiquidAssetSearch$(text)) : of([]),
        this.liquidTarget$ ? this.liquidTarget$.pipe(startWith(null)) : of(undefined),
        this.getPageChanges$(),
      ]).pipe(
        map((results) => ({ text, walletAvailable, results })),
      )),
    ).subscribe(({ text, walletAvailable, results: [pools, addresses, lightning, liquidAssets, liquidTarget] }) => {
      this.pending = [addresses, lightning, liquidAssets, liquidTarget].includes(null);
      this.loadingLightning = false;
      this.error = lightning?.failed ? $localize`:command-palette.lightning-error:Lightning results could not be loaded. Try again.` : '';
      this.groups = text
        ? this.getResults(text, walletAvailable, pools, addresses || [], lightning, liquidAssets || [], liquidTarget)
        : this.getCommands(walletAvailable).slice(0, 2);
      this.groups = this.groups.filter((group) => group.items.length);
      this.setItems();
      this.cd.markForCheck();
    }));

    this.subscriptions.add(this.router.events.pipe(
      filter((event) => event instanceof NavigationStart),
    ).subscribe(() => this.close()));
  }

  @HostListener('keydown', ['$event'])
  onKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.stopPropagation();
    }
    if (event.target !== this.searchInput?.nativeElement || event.isComposing) {
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      this.move(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (this.activeItem) {
        this.activate(this.activeItem, event.metaKey || event.ctrlKey);
      }
    } else if (event.key === '?' && !this.text) {
      event.preventDefault();
      this.openHelp();
    }
  }

  @HostListener('mousedown', ['$event'])
  keepFocus(event: MouseEvent): void {
    if (event.target !== this.searchInput?.nativeElement) {
      event.preventDefault();
    }
  }

  onInput(value: string): void {
    this.text = value;
    const text = value.trim();
    if (text !== this.text$.value) {
      this.activeItem = undefined;
      this.text$.next(text);
    }
  }

  openHelp(): void {
    this.showHelp = true;
    this.cd.detectChanges();
    this.closeHelp?.nativeElement.focus();
  }

  close(): void {
    this.activeModal.dismiss();
  }

  activate(item: PaletteItem, newTab: boolean): void {
    if (item.disabled) {
      return;
    }
    if (item.copy) {
      this.copy(item);
    } else if (item.search) {
      this.openSearch(item.search);
    } else if (newTab) {
      window.open(item.href || this.location.prepareExternalUrl(item.url), '_blank', 'noopener');
      this.close();
    } else if (item.href) {
      window.location.href = item.href;
    } else {
      this.activeModal.close(item.url);
    }
  }

  ngOnDestroy(): void {
    clearTimeout(this.closeTimer);
    this.subscriptions.unsubscribe();
    this.openingSubscription?.unsubscribe();
  }

  private move(step: number): void {
    if (!this.items.length) {
      return;
    }
    const index = (this.activeItem.index + step + this.items.length) % this.items.length;
    this.activeItem = this.items[index];
    document.getElementById('command-palette-item-' + index)?.scrollIntoView({ block: 'nearest' });
  }

  private setItems(): void {
    this.items = this.groups.flatMap((group) => group.items);
    this.items.forEach((item, index) => {
      item.index = index;
    });
    const previous = this.activeItem;
    this.activeItem = previous && this.items.find((item) => item.label === previous.label && item.url === previous.url && item.href === previous.href) || this.items[0];
  }

  private async copy(item: PaletteItem): Promise<void> {
    try {
      await copyToClipboard(item.copy);
      this.copiedItem = item;
      clearTimeout(this.closeTimer);
      this.closeTimer = setTimeout(() => this.close(), 900);
    } catch (error) {
      console.error('Clipboard copy failed:', error);
      this.error = $localize`:command-palette.copy-error:Could not copy. Try again.`;
    }
    this.searchInput?.nativeElement.focus();
    this.cd.markForCheck();
  }

  private openSearch(searchText: string): void {
    this.error = '';
    this.openingSearch = searchText;
    this.openingSubscription?.unsubscribe();
    this.openingSubscription = (this.liquidTarget$ || this.searchService.resolve$(searchText)).subscribe((target) => {
      if (target) {
        this.activeModal.close(this.getUrl(target.url, target.id));
      } else {
        this.openingSearch = '';
        this.error = $localize`:command-palette.open-error:Could not find a page for this search. Try again.`;
        this.cd.markForCheck();
      }
    });
  }

  private getRawTransaction(text: string): string | null {
    try {
      const { hex, psbt } = decodeRawTransaction(text, this.stateService.network);
      return psbt || hex;
    } catch {
      return null;
    }
  }

  private getPageChanges$(): Observable<unknown> {
    return merge(
      this.stateService.chainTip$,
      this.stateService.viewedBlock$,
      this.stateService.markBlock$.pipe(map(({ blockHeight }) => blockHeight), distinctUntilChanged()),
    );
  }

  private delayRequest$<T>(request$: Observable<T>): Observable<T | null> {
    return timer(200).pipe(
      switchMap(() => request$),
      startWith(null),
    );
  }

  private searchLightning$(text: string): Observable<LightningResults> {
    if (!this.stateService.networkSupportsLightning()) {
      return of({ nodes: [], channels: [] });
    }
    return this.apiService.lightningSearch$(text).pipe(
      catchError(() => of({ nodes: [], channels: [], failed: true })),
    );
  }

  private getResults(text: string, walletAvailable: boolean, pools: SearchPool[], addresses: string[], lightning: LightningResults | null, liquidAssets: any[], liquidTarget: SearchTarget | null | undefined): PaletteGroup[] {
    const lowerText = text.toLowerCase();
    const match = this.searchService.match(text);
    const exact = this.getExactMatch(text, liquidAssets, liquidTarget);
    const otherNetworks = match.publicKey ? [] : findOtherNetworks(text, this.stateService.network as Network || 'mainnet', this.env);

    this.loadingLightning = !lightning && !exact && text.length >= 3 && this.stateService.networkSupportsLightning();

    return [
      ...(exact ? [exact] : []),
      ...this.filterCommands(this.getCommands(walletAvailable), lowerText),
      {
        title: $localize`:search.mining-pools:Mining Pools`,
        items: pools.filter((pool) => pool.name.toLowerCase().includes(lowerText)).slice(0, MAX_RESULTS).map((pool) => ({
          label: pool.name,
          term: text,
          poolSlug: pool.slug,
          inactive: !pool.active,
          url: this.getUrl('/mining/pool/', pool.slug),
        })),
      },
      {
        title: $localize`:search.bitcoin-addresses:Addresses`,
        items: addresses.filter((address) => !match.address || address !== text).slice(0, MAX_RESULTS).map((address) => ({
          label: this.shortenString.transform(address, 36),
          term: text,
          url: this.getUrl('/address/', address),
        })),
      },
      {
        title: $localize`:search.lightning-nodes:Lightning Nodes`,
        items: (lightning?.nodes || []).slice(0, MAX_RESULTS).map((node) => ({
          label: node.alias || this.shortenString.transform(node.public_key, 26),
          sub: this.shortenString.transform(node.public_key, 10),
          term: text,
          inactive: node.status === 0,
          url: this.getUrl('/lightning/node/', node.public_key),
        })),
      },
      {
        title: $localize`:search.lightning-channels:Lightning Channels`,
        items: (lightning?.channels || []).slice(0, MAX_RESULTS).map((channel) => ({
          label: channel.short_id,
          sub: channel.id,
          term: text,
          inactive: channel.status === 2,
          url: this.getUrl('/lightning/channel/', channel.id),
        })),
      },
      {
        title: $localize`:search.liquid-asset:Liquid Asset`,
        items: liquidAssets.slice(0, MAX_RESULTS).map((asset) => ({
          label: asset.name,
          sub: asset.ticker,
          term: text,
          url: this.getUrl('/assets/asset/', asset.asset_id),
        })),
      },
      {
        title: $localize`:search.other-networks:Other Network Address`,
        items: otherNetworks.map(({ network, address, isNetworkAvailable }) => ({
          label: this.getGoToLabel(address),
          sub: isNetworkAvailable ? this.getNetworkName(network) : $localize`:command-palette.network-unavailable:${this.getNetworkName(network)}:NETWORK: is not available here`,
          disabled: !isNetworkAvailable,
          ...(needBaseModuleChange(this.env.BASE_MODULE as 'liquid' | 'mempool', network)
            ? { href: getTargetUrl(network, address, this.env) }
            : { url: this.getUrl('/address/', address, network) }),
        })),
      },
    ];
  }

  private getExactMatch(text: string, liquidAssets: any[], liquidTarget: SearchTarget | null | undefined): PaletteGroup | null {
    if (this.rawTransaction) {
      const url = this.router.createUrlTree([this.relativeUrlPipe.transform('/tx/preview')], { fragment: 'tx=' + this.rawTransaction }).toString();
      return { title: $localize`:shared.transaction:Transaction`, items: [{ label: $localize`:@@d7f92e6fe26fba6fff568cbdae5db4a5c8c6a55c:Preview Transaction`, url }] };
    }
    const match = this.searchService.match(text);
    const label = this.getGoToLabel(text);
    if (match.blockHeight) {
      return { title: $localize`:command-palette.block-height:Block Height`, items: [{ label, url: this.getUrl('/block/', text) }] };
    }
    if (match.blockHash) {
      return { title: $localize`:shared.block-title:Block`, items: [{ label, url: this.getUrl('/block/', text) }] };
    }
    if (match.txId && !liquidAssets.length) {
      if (liquidTarget === null) {
        return { title: $localize`:command-palette.transaction-block-or-asset:Transaction, Block or Asset`, items: [{ label, search: text }] };
      }
      const target = liquidTarget || { url: '/tx/', id: text };
      const titles = {
        '/tx/': $localize`:shared.transaction:Transaction`,
        '/block/': $localize`:shared.block-title:Block`,
        '/assets/asset/': $localize`:search.liquid-asset:Liquid Asset`,
      };
      return { title: titles[target.url], items: [{ label, url: this.getUrl(target.url, target.id) }] };
    }
    if (match.address) {
      return { title: $localize`:shared.address:Address`, items: [{ label, url: this.getUrl('/address/', text) }] };
    }
    if (match.dateTime) {
      return { title: $localize`:search.bitcoin-block-date:Date`, items: [{ label, search: text.replace(/\//g, '-') }] };
    }
    if (match.unixTimestamp) {
      return { title: $localize`:search.bitcoin-block-timestamp:Timestamp`, items: [{ label, search: text }] };
    }
    return null;
  }

  private filterCommands(groups: PaletteGroup[], lowerText: string): PaletteGroup[] {
    let remaining = MAX_COMMANDS;
    return groups.map((group) => {
      const items = group.items.filter((item) => this.matchesCommand(item, lowerText)).slice(0, remaining);
      remaining -= items.length;
      return { title: group.title, items: items.map((item) => ({ ...item, term: lowerText })) };
    });
  }

  private matchesCommand(item: PaletteItem, lowerText: string): boolean {
    const label = item.label.toLowerCase();
    return label.startsWith(lowerText) || `${label} ${item.keywords || ''}`.split(' ').some((word) => word.startsWith(lowerText));
  }

  private getCommands(walletAvailable: boolean): PaletteGroup[] {
    return [
      { title: $localize`:command-palette.on-this-page:On This Page`, items: this.getPageActions() },
      { title: $localize`:command-palette.go-to:Go To`, items: this.getPages(walletAvailable) },
      { title: $localize`:command-palette.switch-network:Switch Network`, items: this.getNetworks() },
    ];
  }

  private getPageActions(): PaletteItem[] {
    const path = this.location.path().split(/[?#]/)[0].replace(/^\/(testnet4?|signet|regtest)(?=\/|$)/, '');
    const [, page, id] = path.split('/');

    if (page === 'block' && id) {
      const block = [this.stateService.viewedBlock$.value, ...this.stateService.blocks].find((item) => item?.id === id || item?.height.toString() === id);
      return this.getBlockActions(block?.id || id, block?.height);
    }
    if (page === 'tx') {
      const markedHeight = this.stateService.markBlock$.value.blockHeight;
      const txid = id?.match(/[0-9a-f]{64}/i)?.[0];
      return [
        ...(txid ? [this.getCopyAction($localize`:command-palette.copy-txid:Copy transaction ID`, txid)] : []),
        ...(txid && markedHeight !== undefined ? [{
          label: $localize`:command-palette.open-block:Open block`,
          sub: markedHeight.toString(),
          icon: 'angle-right',
          url: this.getUrl('/block/', markedHeight),
        }] : []),
      ];
    }
    if (page === 'address' && id) {
      return [this.getCopyAction($localize`:command-palette.copy-address:Copy address`, decodeURIComponent(id))];
    }
    if (!page || (['mining', 'lightning', 'acceleration'].includes(page) && !id)) {
      const latestHeight = this.stateService.latestBlockHeight;
      return [
        ...(latestHeight >= 0 ? [{
          label: $localize`:command-palette.latest-block:Latest block`,
          sub: latestHeight.toString(),
          icon: 'angle-right',
          url: this.getUrl('/block/', latestHeight),
        }] : []),
        this.getNextBlockAction($localize`:command-palette.next-block:Next block`, 'angle-right'),
      ];
    }
    return [];
  }

  private getBlockActions(hash: string, height: number | undefined): PaletteItem[] {
    const timeLtr = this.stateService.timeLtr.value;
    const newerIcon = timeLtr ? 'angle-right' : 'angle-left';
    const newerLabel = $localize`:command-palette.newer-block:Newer block`;
    const actions: PaletteItem[] = [];
    if (/^[0-9a-f]{64}$/i.test(hash)) {
      actions.push(this.getCopyAction($localize`:command-palette.copy-block-hash:Copy block hash`, hash));
    }
    if (height !== undefined) {
      const latestHeight = this.stateService.latestBlockHeight;
      const newer = latestHeight < 0 || height < latestHeight
        ?{ label: newerLabel, sub: (height + 1).toString(), icon: newerIcon, url: this.getUrl('/block/', height + 1) }
        : this.getNextBlockAction(newerLabel, newerIcon);
      actions.push({ ...newer, key: timeLtr ? '→' : '←' });
    }
    if (height > 0) {
      actions.push({
        label: $localize`:command-palette.older-block:Older block`,
        sub: (height - 1).toString(),
        icon: timeLtr ? 'angle-left' : 'angle-right',
        key: timeLtr ? '←' : '→',
        url: this.getUrl('/block/', height - 1),
      });
    }
    return actions;
  }

  private getCopyAction(label: string, text: string): PaletteItem {
    return { label, copy: text, svg: 'clippy', viewBox: '0 0 1000 1000' };
  }

  private getNextBlockAction(label: string, icon: string): PaletteItem {
    return { label, sub: $localize`:accelerator.pending:Pending`, icon, url: this.getUrl('/mempool-block/', 0) };
  }

  private getPages(walletAvailable: boolean): PaletteItem[] {
    const network = this.stateService.network;
    const isLiquid = this.env.BASE_MODULE === 'liquid';
    const isOfficialBuild = this.stateService.isMempoolSpaceBuild && !isLiquid;
    const pages: (PaletteItem & { visible: boolean })[] = [
      { label: $localize`:command-palette.dashboard:Dashboard`, svg: 'nav-tachometer', url: this.relativeUrlPipe.transform('/'), visible: true },
      { label: $localize`:command-palette.accelerator:Accelerator`, svg: 'nav-rocket', url: this.relativeUrlPipe.transform('/acceleration'), visible: !isLiquid && network === '' && this.env.ACCELERATOR },
      { label: $localize`:mining:Mining`, svg: 'nav-pickaxe', url: this.relativeUrlPipe.transform('/mining'), visible: !isLiquid && this.env.MINING_DASHBOARD },
      { label: $localize`:lightning:Lightning`, svg: 'nav-bolt', url: this.relativeUrlPipe.transform('/lightning'), visible: !isLiquid && this.stateService.networkSupportsLightning() },
      { label: $localize`:master-page.blocks:Blocks`, svg: 'nav-cubes', url: this.relativeUrlPipe.transform('/blocks'), visible: isLiquid || !this.env.MINING_DASHBOARD },
      { label: $localize`:command-palette.graphs:Graphs`, svg: 'nav-chart-area', url: this.relativeUrlPipe.transform('/graphs'), visible: true },
      { label: $localize`:Assets page header:Assets`, svg: 'nav-database', url: this.relativeUrlPipe.transform('/assets'), visible: isLiquid },
      { label: $localize`:shared.wallet:Wallet`, svg: 'nav-wallet', url: this.relativeUrlPipe.transform('/wallet'), visible: !isLiquid && this.env.WALLET_NAV_ENABLED && walletAvailable && this.walletAccessService.runsOn(network) },
      { label: $localize`:command-palette.faucet:Faucet`, svg: 'nav-faucet-drip', url: this.relativeUrlPipe.transform('/faucet'), visible: isOfficialBuild && this.env.OFFICIAL_MEMPOOL_SPACE && network === 'testnet4' },
      { label: $localize`:command-palette.docs:Docs`, svg: 'nav-book', url: this.relativeUrlPipe.transform('/docs'), visible: !isOfficialBuild },
      { label: $localize`:command-palette.enterprise:Enterprise`, svg: 'nav-enterprise', url: '/enterprise' + (network ? '?network=' + network : ''), visible: isOfficialBuild },
      { label: $localize`:command-palette.about:About`, svg: 'nav-info-circle', url: '/about', visible: true },
    ];
    return pages.filter((page) => page.visible);
  }

  private getNetworks(): PaletteItem[] {
    const isLiquid = this.env.BASE_MODULE === 'liquid';
    const enabled: Record<Network, boolean> = {
      mainnet: isLiquid || this.env.MAINNET_ENABLED,
      signet: this.env.SIGNET_ENABLED,
      testnet: this.env.TESTNET_ENABLED,
      testnet4: this.env.TESTNET4_ENABLED,
      regtest: this.env.REGTEST_ENABLED,
      liquid: isLiquid || this.env.LIQUID_ENABLED,
      liquidtestnet: this.env.LIQUID_TESTNET_ENABLED,
    };
    return (Object.keys(enabled) as Network[])
      .filter((network) => enabled[network] && network !== (this.stateService.network || 'mainnet'))
      .map((network) => this.getNetworkAction(network));
  }

  private getNetworkAction(network: Network): PaletteItem {
    const isLiquidNetwork = network === 'liquid' || network === 'liquidtestnet';
    const path = this.navigationService.subnetPaths.value[network] || '';
    const website = isLiquidNetwork ? this.env.LIQUID_WEBSITE_URL : this.env.MEMPOOL_WEBSITE_URL;
    return {
      label: this.getNetworkName(network),
      keywords: $localize`:command-palette.network-keywords:network switch`,
      svg: network === 'mainnet' ? 'bitcoin' : network,
      viewBox: isLiquidNetwork ? '0 0 125 125' : '0 0 65 65',
      ...(needBaseModuleChange(this.env.BASE_MODULE as 'liquid' | 'mempool', network)
        ? { href: website + this.languageService.getLanguageForUrl() + path }
        : { url: path || '/' }),
    };
  }

  private getNetworkName(network: Network): string {
    return this.stateService.getNetworkDisplayName(network === 'mainnet' ? '' : network);
  }

  private getGoToLabel(text: string): string {
    return $localize`:search.go-to:Go to "${this.shortenString.transform(text, 26)}:x:"`;
  }

  private getUrl(url: string, id: string | number, network?: string): string {
    return this.router.createUrlTree([this.relativeUrlPipe.transform(url, network), id]).toString();
  }

  private getShortcuts(): { title: string, rows: { label: string, keys: string[] }[] }[] {
    const timeLtr = this.stateService.timeLtr.value;
    return [
      {
        title: $localize`:command-palette.anywhere:Anywhere`,
        rows: [{ label: $localize`:command-palette.toggle:Open or close this palette`, keys: [this.openKey] }],
      },
      {
        title: $localize`:command-palette.in-the-palette:In the Palette`,
        rows: [
          { label: $localize`:command-palette.move-through-results:Move through results`, keys: ['↑', '↓'] },
          { label: $localize`:command-palette.open:Open`, keys: ['↵'] },
          { label: $localize`:command-palette.open-new-tab:Open in a new tab`, keys: [this.newTabKey] },
          { label: $localize`:command-palette.show-shortcuts:Show this list`, keys: ['?'] },
          { label: $localize`:command-palette.close:Close`, keys: ['esc'] },
        ],
      },
      {
        title: $localize`:command-palette.on-a-block:On a Block`,
        rows: [
          { label: $localize`:command-palette.newer-block:Newer block`, keys: [timeLtr ? '→' : '←'] },
          { label: $localize`:command-palette.older-block:Older block`, keys: [timeLtr ? '←' : '→'] },
        ],
      },
      {
        title: $localize`:command-palette.in-a-list:In a List`,
        rows: [{ label: $localize`:command-palette.change-page:Previous or next page`, keys: ['←', '→'] }],
      },
    ];
  }
}
