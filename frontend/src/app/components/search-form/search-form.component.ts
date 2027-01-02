import { Component, OnInit, ChangeDetectionStrategy, EventEmitter, Output, ViewChild, HostListener, ElementRef, Input } from '@angular/core';
import { UntypedFormBuilder, UntypedFormGroup, Validators } from '@angular/forms';
import { EventType, NavigationStart, Router } from '@angular/router';
import { AssetsService } from '@app/services/assets.service';
import { Env, StateService } from '@app/services/state.service';
import { Observable, of, Subject, zip, BehaviorSubject, combineLatest, throwError, timer } from 'rxjs';
import { debounceTime, distinctUntilChanged, switchMap, catchError, map, startWith, shareReplay, tap } from 'rxjs/operators';
import { AddressContainsResult, ElectrsApiService } from '@app/services/electrs-api.service';
import { ServicesApiServices } from '@app/services/services-api.service';
import { StorageService } from '@app/services/storage.service';
import { RelativeUrlPipe } from '@app/shared/pipes/relative-url/relative-url.pipe';
import { ApiService } from '@app/services/api.service';
import { SearchResultsComponent } from '@components/search-form/search-results/search-results.component';
import { Network, findOtherNetworks, getRegex, getTargetUrl, needBaseModuleChange } from '@app/shared/regex.utils';
import { isValidAddress } from '@app/shared/transaction.utils';

@Component({
  selector: 'app-search-form',
  templateUrl: './search-form.component.html',
  styleUrls: ['./search-form.component.scss'],
  standalone: false,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SearchFormComponent implements OnInit {
  @Input() hamburgerOpen = false;
  env: Env;
  network = '';
  pools: object[] = [];
  isSearching = false;
  isTypeaheading$ = new BehaviorSubject<boolean>(false);
  typeAhead$: Observable<any>;
  searchForm: UntypedFormGroup;
  dropdownHidden = false;
  /** The last site pass refused even after asking for a new one; null before any. */
  private refusedPass: string | undefined | null = null;

  @HostListener('document:click', ['$event'])
  onDocumentClick(event) {
    if (this.elementRef.nativeElement.contains(event.target)) {
      this.dropdownHidden = false;
    } else {
      this.dropdownHidden = true;
    }
  }

  regexAddress = getRegex('address', 'mainnet'); // Default to mainnet
  regexBlockhash = getRegex('blockhash', 'mainnet');
  regexTransaction = getRegex('transaction');
  regexBlockheight = getRegex('blockheight');
  regexDate = getRegex('date');
  regexUnixTimestamp = getRegex('timestamp');

  focus$ = new Subject<string>();
  click$ = new Subject<string>();

  @Output() searchTriggered = new EventEmitter();
  @ViewChild('searchResults') searchResults: SearchResultsComponent;
  @HostListener('keydown', ['$event']) keydown($event): void {
    this.handleKeyDown($event);
  }

  @ViewChild('searchInput') searchInput: ElementRef;

  constructor(
    private formBuilder: UntypedFormBuilder,
    private router: Router,
    private assetsService: AssetsService,
    private stateService: StateService,
    private electrsApiService: ElectrsApiService,
    private apiService: ApiService,
    private servicesApiService: ServicesApiServices,
    private storageService: StorageService,
    private relativeUrlPipe: RelativeUrlPipe,
    private elementRef: ElementRef
  ) {
  }

  ngOnInit(): void {
    this.env = this.stateService.env;
    this.stateService.networkChanged$.subscribe((network) => {
      this.network = network;
      // TODO: Eventually change network type here from string to enum of consts
      this.regexAddress = getRegex('address', network as any || 'mainnet');
      this.regexBlockhash = getRegex('blockhash', network as any || 'mainnet');
    });

    this.router.events.subscribe((e: NavigationStart) => { // Reset search focus when changing page
      if (this.searchInput && e.type === EventType.NavigationStart) {
        this.searchInput.nativeElement.blur();
      }
    });

    this.stateService.searchFocus$.subscribe(() => {
      if (!this.searchInput) { // Try again a bit later once the view is properly initialized
        setTimeout(() => this.searchInput.nativeElement.focus(), 100);
      } else if (this.searchInput) {
        this.searchInput.nativeElement.focus();
      }
    });

    this.searchForm = this.formBuilder.group({
      searchText: ['', Validators.required],
    });

    const searchControl = this.searchForm.get('searchText');
    const searchText$ = searchControl.valueChanges
    .pipe(
      map((text) => {
        return text.trim();
      }),
      tap((text) => {
        this.stateService.searchText$.next(text);
      }),
      distinctUntilChanged(),
    );

    const searchResults$ = searchText$.pipe(
      debounceTime(200),
      switchMap((text) => {
        if (!text.length) {
          return of([
            [],
            { nodes: [], channels: [] },
            this.pools,
            [],
          ]);
        }
        this.isTypeaheading$.next(true);
        if (!this.stateService.networkSupportsLightning()) {
          return zip(
            this.electrsApiService.getAddressesByPrefix$(text).pipe(catchError(() => of([]))),
            [{ nodes: [], channels: [] }],
            this.getMiningPools(),
            this.getLiquidAssetSearch$(text),
          );
        }
        return zip(
          this.electrsApiService.getAddressesByPrefix$(text).pipe(catchError(() => of([]))),
          this.apiService.lightningSearch$(text).pipe(catchError(() => of({
            nodes: [],
            channels: [],
          }))),
          this.getMiningPools(),
          this.getLiquidAssetSearch$(text),
        );
      }),
      map((result: any[]) => {
        return result;
      }),
      tap(() => {
        this.isTypeaheading$.next(false);
      })
    );

    this.typeAhead$ = combineLatest(
      [
        searchText$,
        searchResults$.pipe(
        startWith([
          [],
          {
            nodes: [],
            channels: [],
          },
          this.pools,
          [],
        ]))
      ]
      ).pipe(
        map((latestData) => {
          this.pools = latestData[1][2] || [];

          let searchText = latestData[0];
          if (!searchText.length) {
            return {
              searchText: '',
              hashQuickMatch: false,
              blockHeight: false,
              txId: false,
              address: false,
              otherNetworks: [],
              addresses: [],
              nodes: [],
              channels: [],
              liquidAssets: [],
              pools: []
            };
          }

          const result = latestData[1];
          const addressPrefixSearchResults = result[0];
          const lightningResults = result[1];
          const liquidAssets = result[3];

          // Do not show date and timestamp results for liquid
          const isNetworkBitcoin = this.network === '' || this.network === 'testnet' || this.network === 'testnet4' || this.network === 'signet';

          const matchesBlockHeight = this.regexBlockheight.test(searchText) && parseInt(searchText) <= this.stateService.latestBlockHeight;
          const matchesDateTime = this.regexDate.test(searchText) && new Date(searchText).toString() !== 'Invalid Date' && new Date(searchText).getTime() <= Date.now() && isNetworkBitcoin;
          const matchesUnixTimestamp = this.regexUnixTimestamp.test(searchText) && parseInt(searchText) <= Math.floor(Date.now() / 1000) && isNetworkBitcoin;
          const matchesTxId = this.regexTransaction.test(searchText) && !this.regexBlockhash.test(searchText);
          const matchesBlockHash = this.regexBlockhash.test(searchText);
          const matchesAddressRegex = !matchesTxId && this.regexAddress.test(searchText);
          const matchesAddress = matchesAddressRegex && isValidAddress(searchText, this.network);
          const publicKey = matchesAddress && searchText.startsWith('0');
          const otherNetworks = findOtherNetworks(searchText, this.network as any || 'mainnet', this.env);
          const pools = this.pools.filter(pool => pool['name'].toLowerCase().includes(searchText.toLowerCase())).slice(0, 10);
          const hashQuickMatch = +(matchesBlockHeight || matchesBlockHash || (matchesTxId && !liquidAssets.length) || matchesAddress || matchesUnixTimestamp || matchesDateTime);

          if (matchesDateTime && searchText.indexOf('/') !== -1) {
            searchText = searchText.replace(/\//g, '-');
          }

          if (publicKey) {
            otherNetworks.length = 0;
          }

          return {
            searchText: searchText,
            hashQuickMatch: hashQuickMatch,
            blockHeight: matchesBlockHeight,
            dateTime: matchesDateTime,
            unixTimestamp: matchesUnixTimestamp,
            txId: matchesTxId,
            blockHash: matchesBlockHash,
            address: matchesAddress,
            invalidAddress: matchesAddressRegex && !matchesAddress,
            publicKey: publicKey,
            addresses: matchesAddress && addressPrefixSearchResults.length === 1 && searchText === addressPrefixSearchResults[0] ? [] : addressPrefixSearchResults, // If there is only one address and it matches the search text, don't show it in the dropdown
            otherNetworks: otherNetworks,
            nodes: lightningResults.nodes,
            channels: lightningResults.channels,
            liquidAssets: liquidAssets,
            pools: pools
          };
        })
      );

    if (this.env.ADDRESS_CONTAINS_SEARCH) {
      const results$ = this.typeAhead$.pipe(shareReplay({ bufferSize: 1, refCount: true }));
      const contains$ = this.stateService.networkChanged$.pipe(
        startWith(this.network),
        distinctUntilChanged(),
        switchMap(() => this.stateService.isLiquid() || (this.env.OFFICIAL_MEMPOOL_SPACE && this.network) ? of(null) : combineLatest([
          results$,
          searchControl.valueChanges.pipe(startWith(searchControl.value)),
        ]).pipe(
          map(([result, value]) => {
            const text = value.trim();
            if (result.hashQuickMatch || !/^[a-zA-Z0-9]{1,90}$/.test(text)) {
              return null;
            }
            return result.otherNetworks.some(({ address, network }) => isValidAddress(address, network)) ? null : text;
          }),
          distinctUntilChanged(),
          // Cancel immediately on edits, but keep the previous answer during the debounce and request.
          switchMap(letters => !letters ? of(null) : timer(200).pipe(
            switchMap(() => this.getAddressesContaining$(letters)),
            map(answer => !answer ? { letters, addresses: [], needsPlan: true } : answer.count ? { ...answer, letters } : null),
            catchError(() => of(null)),
          )),
          startWith(null),
        )),
      );

      this.typeAhead$ = combineLatest([results$, contains$]).pipe(
        map(([result, contains]) => ({ ...result, contains: result.hashQuickMatch || !result.searchText ? null : contains })),
      );
    }
  }

  /** On mempool.space this is for paid plans: null when the user has none. Searches again when the account changes. */
  private getAddressesContaining$(letters: string): Observable<AddressContainsResult | null> {
    if (!this.env.OFFICIAL_MEMPOOL_SPACE) {
      return this.electrsApiService.getAddressesContaining$(letters);
    }
    const nothing: AddressContainsResult = { count: 0, addresses: [], height: 0 };
    return this.servicesApiService.userSubject$.pipe(
      distinctUntilChanged((a, b) => a?.sitePass === b?.sitePass && a?.subscription_tag === b?.subscription_tag),
      switchMap(user => {
        if (!user) {
          // A signed-in user whose account didn't load may well have a plan.
          return of(this.storageService.getAuth() ? nothing : null);
        }
        if (user.subscription_tag === 'free') {
          return of(null);
        }
        const search$ = user.sitePass ? this.electrsApiService.getAddressesContaining$(letters, user.sitePass) : throwError(() => ({ status: 403 }));
        return search$.pipe(
          catchError(error => {
            if (error.status !== 403 || user.sitePass === this.refusedPass) {
              return of(nothing);
            }
            // The pass lasts a day, and this page may have been open for longer. A new one arrives through userSubject$.
            return this.servicesApiService.refreshUserInfo$().pipe(map(() => {
              this.refusedPass = user.sitePass;
              return nothing;
            }));
          }),
        );
      }),
    );
  }

  handleKeyDown($event): void {
    this.searchResults.handleKeyDown($event);
  }

  itemSelected(): void {
    setTimeout(() => this.search());
  }

  selectedResult(result: any): void {
    if (typeof result === 'string') {
      this.search(result);
    } else if (typeof result === 'number' && result <= this.stateService.latestBlockHeight) {
      this.navigate('/block/', result.toString());
    } else if (result.alias) {
      this.navigate('/lightning/node/', result.public_key);
    } else if (result.short_id) {
      this.navigate('/lightning/channel/', result.id);
    } else if (result.network) {
      if (result.isNetworkAvailable) {
        this.navigate('/address/', result.address, undefined, result.network);
      } else {
        this.searchForm.setValue({
          searchText: '',
        });
        this.isSearching = false;
      }
    } else if (result.slug) {
      this.navigate('/mining/pool/', result.slug);
    } else if (result.asset_id) {
      this.navigate('/assets/asset/', result.asset_id);
    }
  }

  search(result?: string): void {
    const searchText = result || this.searchForm.value.searchText.trim();
    if (searchText) {
      this.isSearching = true;

      if (!this.regexTransaction.test(searchText) && this.regexAddress.test(searchText)) {
        this.navigate('/address/', searchText);
      } else if (this.regexBlockhash.test(searchText)) {
        this.navigate('/block/', searchText);
      } else if (this.regexBlockheight.test(searchText)) {
        parseInt(searchText) <= this.stateService.latestBlockHeight ? this.navigate('/block/', searchText) : this.isSearching = false;
      } else if (this.regexTransaction.test(searchText)) {
        const matches = this.regexTransaction.exec(searchText);
        if (this.network === 'liquid' || this.network === 'liquidtestnet') {
          this.assetsService.searchLiquidAssets$(matches[0], 1)
            .pipe(catchError(() => of([])))
            .subscribe((assets) => {
              if (assets[0]?.asset_id === matches[0]) {
                this.navigate('/assets/asset/', matches[0]);
              } else {
                this.electrsApiService.getAsset$(matches[0])
                  .subscribe(
                    () => { this.navigate('/assets/asset/', matches[0]); },
                    () => {
                      this.electrsApiService.getBlock$(matches[0])
                        .subscribe(
                          (block) => { this.navigate('/block/', matches[0], { state: { data: { block } } }); },
                          () => { this.navigate('/tx/', matches[0]); });
                    }
                  );
              }
            });
        } else {
          this.navigate('/tx/', matches[0]);
        }
      } else if (this.regexDate.test(searchText) || this.regexUnixTimestamp.test(searchText)) {
        let timestamp: number;
        this.regexDate.test(searchText) ? timestamp = Math.floor(new Date(searchText).getTime() / 1000) : timestamp = searchText;
        // Check if timestamp is too far in the future or before the genesis block
        if (timestamp > Math.floor(Date.now() / 1000)) {
          this.isSearching = false;
          return;
        }
        this.apiService.getBlockDataFromTimestamp$(timestamp).subscribe(
          (data) => { this.navigate('/block/', data.hash); },
          (error) => { console.log(error); this.isSearching = false; }
        );
      } else {
        this.isSearching = false;
      }
    }
  }


  navigate(url: string, searchText: string, extras?: any, swapNetwork?: string) {
    if (needBaseModuleChange(this.env.BASE_MODULE as 'liquid' | 'mempool', swapNetwork as Network)) {
      window.location.href = getTargetUrl(swapNetwork as Network, searchText, this.env);
    } else {
      this.router.navigate([this.relativeUrlPipe.transform(url, swapNetwork), searchText], extras);
      this.searchTriggered.emit();
      this.searchForm.setValue({
        searchText: '',
      });
      this.isSearching = false;
    }
  }

  getMiningPools(): Observable<any> {
    return this.pools.length ? of(this.pools) : combineLatest([
      this.apiService.listPools$(undefined),
      this.apiService.listPools$('1y')
    ]).pipe(
      map(([poolsResponse, activePoolsResponse]) => {
        const activePoolSlugs = new Set(activePoolsResponse.body.pools.map(pool => pool.slug));

        return poolsResponse.body.map(pool => ({
          name: pool.name,
          slug: pool.slug,
          active: activePoolSlugs.has(pool.slug)
        }))
          // Sort: active pools first, then alphabetically
          .sort((a, b) => {
            if (a.active && !b.active) {return -1;}
            if (!a.active && b.active) {return 1;}
            return a.slug < b.slug ? -1 : 1;
          });

      }),
      catchError(() => of([]))
    );
  }

  getLiquidAssetSearch$(searchText: string): Observable<any[]> {
    if (this.network !== 'liquid' && this.network !== 'liquidtestnet') {
      return of([]);
    }
    return this.assetsService.searchLiquidAssets$(searchText, 10).pipe(catchError(() => of([])));
  }
}
