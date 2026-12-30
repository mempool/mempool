import { Injectable } from '@angular/core';
import { EMPTY, Observable, combineLatest, merge, of } from 'rxjs';
import { catchError, defaultIfEmpty, map, take, tap } from 'rxjs/operators';
import { ApiService } from '@app/services/api.service';
import { AssetsService } from '@app/services/assets.service';
import { ElectrsApiService } from '@app/services/electrs-api.service';
import { StateService } from '@app/services/state.service';
import { getRegex } from '@app/shared/regex.utils';
import { isValidAddress } from '@app/shared/transaction.utils';

export interface SearchMatch {
  blockHeight: boolean;
  dateTime: boolean;
  unixTimestamp: boolean;
  txId: boolean;
  blockHash: boolean;
  address: boolean;
  invalidAddress: boolean;
  publicKey: boolean;
}

export interface SearchTarget {
  url: string;
  id: string;
  extras?: any;
}

export interface SearchPool {
  name: string;
  slug: string;
  active: boolean;
}

@Injectable({
  providedIn: 'root'
})
export class SearchService {
  private network = '';
  private pools: SearchPool[] = [];

  private regexAddress = getRegex('address', 'mainnet'); // Default to mainnet
  private regexBlockhash = getRegex('blockhash', 'mainnet');
  private regexTransaction = getRegex('transaction');
  private regexBlockheight = getRegex('blockheight');
  private regexDate = getRegex('date');
  private regexUnixTimestamp = getRegex('timestamp');

  constructor(
    private stateService: StateService,
    private assetsService: AssetsService,
    private electrsApiService: ElectrsApiService,
    private apiService: ApiService,
  ) {
    this.stateService.networkChanged$.subscribe((network) => {
      this.network = network;
      this.pools = [];
      // TODO: Eventually change network type here from string to enum of consts
      this.regexAddress = getRegex('address', network as any || 'mainnet');
      this.regexBlockhash = getRegex('blockhash', network as any || 'mainnet');
    });
  }

  match(searchText: string): SearchMatch {
    // Do not show date and timestamp results for liquid
    const isNetworkBitcoin = this.network === '' || this.network === 'testnet' || this.network === 'testnet4' || this.network === 'signet';

    const blockHash = this.regexBlockhash.test(searchText);
    const txId = this.regexTransaction.test(searchText) && !blockHash;
    const matchesAddressRegex = !txId && this.regexAddress.test(searchText);
    const address = matchesAddressRegex && isValidAddress(searchText, this.network);

    return {
      blockHeight: this.regexBlockheight.test(searchText) && parseInt(searchText) <= this.stateService.latestBlockHeight,
      dateTime: this.regexDate.test(searchText) && new Date(searchText).toString() !== 'Invalid Date' && new Date(searchText).getTime() <= Date.now() && isNetworkBitcoin,
      unixTimestamp: this.regexUnixTimestamp.test(searchText) && parseInt(searchText) <= Math.floor(Date.now() / 1000) && isNetworkBitcoin,
      txId,
      blockHash,
      address,
      invalidAddress: matchesAddressRegex && !address,
      publicKey: address && searchText.startsWith('0'),
    };
  }

  resolve$(searchText: string): Observable<SearchTarget | null> {
    if (!this.regexTransaction.test(searchText) && this.regexAddress.test(searchText)) {
      return of({ url: '/address/', id: searchText });
    } else if (this.regexBlockhash.test(searchText)) {
      return of({ url: '/block/', id: searchText });
    } else if (this.regexBlockheight.test(searchText)) {
      return of(parseInt(searchText) <= this.stateService.latestBlockHeight ? { url: '/block/', id: searchText } : null);
    } else if (this.regexTransaction.test(searchText)) {
      const id = this.regexTransaction.exec(searchText)[0];
      return this.network === 'liquid' || this.network === 'liquidtestnet' ? this.resolveLiquidHash$(id) : of({ url: '/tx/', id });
    } else if (this.regexDate.test(searchText) || this.regexUnixTimestamp.test(searchText)) {
      const timestamp: any = this.regexDate.test(searchText) ? Math.floor(new Date(searchText).getTime() / 1000) : searchText;
      // Check if timestamp is too far in the future or before the genesis block
      if (timestamp > Math.floor(Date.now() / 1000)) {
        return of(null);
      }
      return this.apiService.getBlockDataFromTimestamp$(timestamp).pipe(
        map((data) => ({ url: '/block/', id: data.hash })),
        catchError((error) => {
          console.log(error);
          return of(null);
        }),
      );
    }
    return of(null);
  }

  getMiningPools$(): Observable<SearchPool[]> {
    if (this.network === 'liquid' || this.network === 'liquidtestnet') {
      return of([]);
    }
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
      tap((pools) => {
        this.pools = pools;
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

  private resolveLiquidHash$(id: string): Observable<SearchTarget> {
    return merge(
      this.electrsApiService.getAsset$(id).pipe(
        map((): SearchTarget => ({ url: '/assets/asset/', id })),
        catchError(() => EMPTY),
      ),
      this.electrsApiService.getBlock$(id).pipe(
        map((block): SearchTarget => ({ url: '/block/', id, extras: { state: { data: { block } } } })),
        catchError(() => EMPTY),
      ),
    ).pipe(
      take(1),
      defaultIfEmpty({ url: '/tx/', id }),
    );
  }
}
