import { Component, OnInit, Input, ChangeDetectionStrategy, OnChanges, Output, EventEmitter, ChangeDetectorRef, OnDestroy, TemplateRef, ViewChildren, QueryList, ElementRef, AfterViewInit } from '@angular/core';
import { StateService, SignaturesMode } from '@app/services/state.service';
import { CacheService } from '@app/services/cache.service';
import { Observable, ReplaySubject, BehaviorSubject, merge, Subscription, of, forkJoin } from 'rxjs';
import { Outspend, Transaction, Vin, Vout } from '@interfaces/electrs.interface';
import { getAddressActivity } from '@app/shared/address-activity.utils';
import { ElectrsApiService } from '@app/services/electrs-api.service';
import { environment } from '@environments/environment';
import { AssetsService } from '@app/services/assets.service';
import { filter, map, tap, switchMap, catchError } from 'rxjs/operators';
import { BlockExtended } from '@interfaces/node-api.interface';
import { ApiService } from '@app/services/api.service';
import { PriceService } from '@app/services/price.service';
import { StorageService } from '@app/services/storage.service';
import { OrdApiService } from '@app/services/ord-api.service';
import { Inscription } from '@app/shared/ord/inscription.utils';
import { Etching, Runestone } from '@app/shared/ord/rune.utils';
import { ADDRESS_SIMILARITY_THRESHOLD, AddressMatch, AddressSimilarity, AddressType, AddressTypeInfo, checkedCompareAddressStrings, detectAddressType } from '@app/shared/address-utils';
import { getSigLabel, processInputSignatures, Sighash, SigInfo, SighashLabels, parseTaproot } from '@app/shared/transaction.utils';
import { ActivatedRoute } from '@angular/router';
import { SighashFlag } from '@app/shared/transaction.utils';
import { extractInputWitnessScriptHex, extractLastPushHex, postQuantumLockMarkers, postQuantumScheme, postQuantumUnlockMarkers, pqsbParameters, pqsbWitnessUnlockMarkers, scriptHash } from '@app/shared/script.utils';
import { isDebuggable, PreviewChip, scriptPreview } from '@app/shared/script-vm';

const MAX_PREVIEW_CHIPS = 32;

interface FittedScriptPreview {
  chips: PreviewChip[];
  total: number;
  visible: PreviewChip[];
  more: string | null;
}

@Component({
  selector: 'app-transactions-list',
  templateUrl: './transactions-list.component.html',
  styleUrls: ['./transactions-list.component.scss'],
  standalone: false,
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class TransactionsListComponent implements OnInit, OnChanges, AfterViewInit, OnDestroy {
  network = '';
  nativeAssetId = this.stateService.network === 'liquidtestnet' ? environment.nativeTestAssetId : environment.nativeAssetId;
  isLiquid = this.stateService.network === 'liquid' || this.stateService.network === 'liquidtestnet';
  showMoreIncrement = 1000;

  @Input() transactions: Transaction[];
  @Input() cached: boolean = false;
  @Input() showConfirmations = false;
  @Input() transactionPage = false;
  @Input() errorUnblinded = false;
  @Input() paginated = false;
  @Input() inputIndex: number;
  @Input() outputIndex: number;
  @Input() addresses: string[] = [];
  // Optional content rendered before each transaction, with the transaction and its index as context.
  @Input() txHeaderTemplate: TemplateRef<{ $implicit: Transaction, index: number }> | null = null;
  @Input() acceleratedTxids: Set<string> | null = null;
  @Input() rowLimit = 12;
  @Input() blockTime: number = 0; // Used for price calculation if all the transactions are in the same block
  @Input() txPreview = false;
  @Input() forceSignaturesMode: SignaturesMode = null;

  @Input() debuggable = false;
  @Input() debugIndex: number | null = null;

  @Output() loadMore = new EventEmitter();
  @Output() debugInput = new EventEmitter<number>();

  @ViewChildren('debugLink') debugLinks: QueryList<ElementRef<HTMLAnchorElement>>;
  @ViewChildren('scriptChips') scriptChips: QueryList<ElementRef<HTMLElement>>;
  private scriptPreviews = new WeakMap<Vin, FittedScriptPreview>();
  private scriptChipsObserver: ResizeObserver | null = null;
  private scriptChipsSubscription: Subscription;
  private measureCtx: CanvasRenderingContext2D | null = null;
  latestBlock$: Observable<BlockExtended>;
  outspendsSubscription: Subscription;
  currencyChangeSubscription: Subscription;
  networkSubscription: Subscription;
  signaturesSubscription: Subscription;
  queryParamsSubscription: Subscription;
  currency: string;
  refreshOutspends$: ReplaySubject<string[]> = new ReplaySubject();
  refreshChannels$: ReplaySubject<string[]> = new ReplaySubject();
  showDetails$ = new BehaviorSubject<boolean>(false);
  assetsMinimal: any = {};
  transactionsLength: number = 0;
  inputRowLimit: number = 12;
  outputRowLimit: number = 12;
  showFullScript: { [vinIndex: number]: boolean } = {};
  showFullWitness: { [vinIndex: number]: { [witnessIndex: number]: boolean } } = {};
  showFullScriptPubkeyAsm: { [voutIndex: number]: boolean } = {};
  showFullScriptPubkeyHex: { [voutIndex: number]: boolean } = {};
  showFullOpReturnData: { [key: string]: boolean } = {};
  showFullOpReturnPreview: { [key: string]: boolean } = {};
  showTaprootControlBlock: { [vinIndex: number]: boolean } = {};
  showOrdData: { [key: string]: { show: boolean; inscriptions?: Inscription[]; runestone?: Runestone, runeInfo?: { [id: string]: { etching: Etching; txid: string; } }; } } = {};
  similarityMatches: Map<string, Map<string, { score: number, match: AddressMatch, group: number }>> = new Map();

  selectedSig: { txIndex: number, vindex: number, sig: SigInfo } | null = null;
  sigHighlights: { vin: boolean[], vout: boolean[] } = { vin: [], vout: [] };
  sighashLabels = SighashLabels;
  getSigLabel = getSigLabel;

  signaturesPreference: SignaturesMode = null;
  signaturesOverride: SignaturesMode = null;
  signaturesMode: SignaturesMode = 'interesting';

  constructor(
    public stateService: StateService,
    private cacheService: CacheService,
    private electrsApiService: ElectrsApiService,
    private apiService: ApiService,
    private ordApiService: OrdApiService,
    private assetsService: AssetsService,
    private ref: ChangeDetectorRef,
    private priceService: PriceService,
    private storageService: StorageService,
    private route: ActivatedRoute,
  ) {
    this.signaturesMode = this.forceSignaturesMode || this.stateService.signaturesMode$.value;
  }

  ngOnInit(): void {
    this.latestBlock$ = this.stateService.blocks$.pipe(map((blocks) => blocks[0]));
    this.networkSubscription = this.stateService.networkChanged$.subscribe((network) => {
      this.network = network;
      this.isLiquid = network === 'liquid' || network === 'liquidtestnet';
    });

    this.signaturesSubscription = this.stateService.signaturesMode$.subscribe((mode) => {
      this.signaturesPreference = mode;
      this.updateSignaturesMode();
    });

    this.queryParamsSubscription = this.route.queryParams.subscribe((params) => {
      if (params['sigs'] && ['all', 'interesting', 'none'].includes(params['sigs'])) {
        this.signaturesOverride = params['sigs'] as SignaturesMode;
        this.updateSignaturesMode();
      } else {
        this.signaturesOverride = null;
        this.updateSignaturesMode();
      }
    });

    this.outspendsSubscription = merge(
      this.refreshOutspends$
        .pipe(
          switchMap((txIds) => {
            if (!this.cached && !this.txPreview) {
              // break list into batches of 50 (maximum supported by esplora)
              const batches = [];
              for (let i = 0; i < txIds.length; i += 50) {
                batches.push(txIds.slice(i, i + 50));
              }
              return forkJoin(batches.map(batch => { return this.electrsApiService.cachedRequest(this.electrsApiService.getOutspendsBatched$, 250, batch); })).pipe(
                map(batchedOutspends => ({ txIds, outspends: batchedOutspends.flat(1) })),
                catchError(() => of({ txIds, outspends: [] })),
              );
            } else {
              return of({ txIds, outspends: [] });
            }
          }),
          tap(({ txIds, outspends }: { txIds: string[]; outspends: Outspend[][] }) => {
            if (!this.transactions) {
              return;
            }
            // The list may have been reordered or a transaction removed while loading.
            const txByTxid = new Map(this.transactions.map(tx => [tx.txid, tx]));
            outspends.forEach((outspend, i) => {
              const tx = txByTxid.get(txIds[i]);
              if (tx) {
                tx._outspends = outspend;
              }
            });
            this.ref.markForCheck();
          }),
        ),
      this.stateService.utxoSpent$
        .pipe(
          tap((utxoSpent) => {
            for (const i in utxoSpent) {
              this.transactions[0]._outspends[i] = {
                spent: true,
                txid: utxoSpent[i].txid,
                vin: utxoSpent[i].vin,
              };
            }
          }),
        ),
        this.refreshChannels$
          .pipe(
            filter(() => this.stateService.networkSupportsLightning() && !this.txPreview),
            switchMap((txIds) => this.apiService.getChannelByTxIds$(txIds).pipe(
              map(channels => channels.map((channel, i) => ({ txid: txIds[i], channel }))),
              catchError(() => of([])),
            )),
            tap((channels) => {
              if (!this.transactions) {
                return;
              }
              const txByTxid = new Map(this.transactions.map(tx => [tx.txid, tx]));
              channels.forEach(({ txid, channel }) => {
                const tx = txByTxid.get(txid);
                if (tx) {
                  tx._channels = channel;
                }
              });
            }),
          )
        ,
    ).subscribe(() => this.ref.markForCheck());

    this.currencyChangeSubscription = this.stateService.fiatCurrency$
    .subscribe(currency => {
      this.currency = currency;
      this.refreshPrice();
    });

    this.updateAddressSimilarities();
  }

  refreshPrice(): void {
    // Loop over all transactions
    if (!this.transactions || !this.transactions.length || !this.currency) {
      return;
    }
    const confirmedTxs = this.transactions.filter((tx) => tx.status.confirmed).length;
    if (!this.blockTime) {
      this.transactions.forEach((tx) => {
        if (!this.blockTime) {
          if (tx.status.block_time) {
            this.priceService.getBlockPrice$(tx.status.block_time, confirmedTxs < 3, this.currency).pipe(
              tap((price) => tx['price'] = price),
            ).subscribe();
          }
        }
      });
    } else {
      this.priceService.getBlockPrice$(this.blockTime, true, this.currency).pipe(
        tap((price) => this.transactions?.forEach((tx) => tx['price'] = price)),
      ).subscribe();
    }
  }

  ngOnChanges(changes): void {
    if (changes.inputIndex || changes.outputIndex || changes.rowLimit) {
      this.inputRowLimit = Math.max(this.rowLimit, (this.inputIndex || 0) + 3);
      this.outputRowLimit = Math.max(this.rowLimit, (this.outputIndex || 0) + 3);
      if ((this.inputIndex || this.outputIndex) && !changes.transactions && !this.transactions?.[0]?._debuggable?.[this.debugIndex]) {
        setTimeout(() => {
          const assetBoxElements = document.getElementsByClassName('assetBox');
          if (assetBoxElements && assetBoxElements[0]) {
            assetBoxElements[0].scrollIntoView({block: 'center'});
          }
        }, 10);
      }
    }
    if (changes.transactions || changes.addresses) {
      this.similarityMatches.clear();
      this.updateAddressSimilarities();
      if (!this.transactions || !this.transactions.length) {
        return;
      }

      this.transactionsLength = this.transactions.length;
      this.loadLiquidAssetData();

      if (!this.txPreview) {
        this.cacheService.setTxCache(this.transactions);
      }

      const confirmedTxs = this.transactions.filter((tx) => tx.status.confirmed).length;

      this.transactions.forEach((tx) => {
        tx['@voutLimit'] = true;
        tx['@vinLimit'] = true;
        tx['_showSignatures'] = false;
        tx['_interestingSignatures'] = false;

        if (this.addresses?.length) {
          tx['addressValue'] = getAddressActivity(tx, this.addresses).value;
        }

        for (const vout of [...tx.vout, ...tx.vin.map(vin => vin.prevout).filter(prevout => prevout)]) {
          if (vout.scriptpubkey_type !== 'op_return') {
            vout.postQuantumScheme ??= postQuantumScheme(vout.scriptpubkey);
            vout.postQuantumScriptHash ??= vout.postQuantumScheme && scriptHash(vout.scriptpubkey);
            if (vout.postQuantumScheme && vout.postQuantumMarkers === undefined) {
              vout.postQuantumMarkers = postQuantumLockMarkers(vout.scriptpubkey);
            }
          }
        }
        for (const vin of tx.vin) {
          if (vin.prevout?.postQuantumScheme && vin.postQuantumUnlockMarkers === undefined) {
            vin.postQuantumUnlockMarkers = postQuantumUnlockMarkers(vin.prevout.postQuantumScheme, vin.scriptsig_asm);
          }
          if (vin.inner_witnessscript_asm && vin.postQuantumWitnessMarkers === undefined) {
            const witnessScriptHex = extractInputWitnessScriptHex(vin);
            vin.postQuantumWitnessMarkers = postQuantumLockMarkers(witnessScriptHex);
            if (vin.postQuantumWitnessUnlockMarkers === undefined) {
              vin.postQuantumWitnessUnlockMarkers = vin.postQuantumWitnessMarkers && postQuantumScheme(witnessScriptHex) === 'pqsb'
                ? pqsbWitnessUnlockMarkers(vin.witness)
                : null;
            }
          }
          if (vin.inner_redeemscript_asm && vin.postQuantumRedeemMarkers === undefined) {
            vin.postQuantumRedeemMarkers = postQuantumLockMarkers(extractLastPushHex(vin.scriptsig));
          }
          if (vin.prevout && vin.pqsbParameters === undefined) {
            vin.pqsbParameters = pqsbParameters(vin);
          }
        }

        if (!this.blockTime && tx.status.block_time && this.currency) {
          this.priceService.getBlockPrice$(tx.status.block_time, confirmedTxs < 3, this.currency).pipe(
            tap((price) => tx['price'] = price),
          ).subscribe();
        }

        // Check for ord data fingerprints in inputs and outputs
        if (this.stateService.network !== 'liquid' && this.stateService.network !== 'liquidtestnet') {
          for (let i = 0; i < tx.vout.length; i++) {
            if (tx.vout[i]?.scriptpubkey?.startsWith('6a5d')) {
              tx.vout[i].isRunestone = true;
              break;
            }
          }

          // process signature data
          if (tx.vin.length && !tx.vin[0].is_coinbase) {
            const allSigs = tx.vin.map(vin => processInputSignatures(vin));
            // show only the owner's signatures; an input signed only by puzzle signatures shows one of them
            tx['_sigs'] = allSigs.map(sigs => {
              const ownerSigs = sigs.filter(sig => !sig.pqPuzzle);
              return ownerSigs.length ? ownerSigs : sigs.slice(0, 1);
            });
            tx['_sigmap'] = allSigs.reduce((map, sigs, vindex) => {
              sigs.forEach(sig => {
                map[sig.signature] = { sig, vindex };
              });
              return map;
            }, {});

            if (!tx['_interestingSignatures']) {
              tx['_interestingSignatures'] = tx['_sigs'].some(sigs => sigs.some(sig => this.sigIsInteresting(sig)))
                || tx['_sigs'].every(sigs => !sigs?.length);
            }
          }
          tx['_showSignatures'] = this.shouldShowSignatures(tx);
        }
        // parse taproot spends
        for (const vin of tx.vin) {
          if (vin.prevout?.scriptpubkey_type === 'v1_p2tr') {
            vin.taprootInfo = parseTaproot(vin.witness);
            if (this.stateService.network !== 'liquid' && this.stateService.network !== 'liquidtestnet') {
              if (vin.taprootInfo?.scriptPath?.script.includes('0063036f7264')) {
                vin.isInscription = true;
                tx.largeInput = true;
              }
            } else {
              if (vin.taprootInfo?.scriptPath?.leafVersion === 0xbe) {
                vin.inner_simplicityscript = vin.witness[1]; // simplicity program is the second witness element
              }
            }
          }
        }
        this.markDebuggableInputs(tx);

        tx.largeInput = tx.largeInput || tx.vin.some(vin => (vin?.prevout?.value > 1000000000));
        tx.largeOutput = tx.vout.some(vout => (vout?.value > 1000000000));
      });

      if (this.blockTime && this.transactions?.length && this.currency) {
        this.priceService.getBlockPrice$(this.blockTime, true, this.currency).pipe(
          tap((price) => this.transactions?.forEach((tx) => tx['price'] = price)),
        ).subscribe();
      }
      const txIds = this.transactions.filter((tx) => !tx._outspends).map((tx) => tx.txid);
      if (txIds.length && !this.cached) {
        this.refreshOutspends$.next(txIds);
      }
      if (this.stateService.networkSupportsLightning()) {
        const txIds = this.transactions.filter((tx) => !tx._channels).map((tx) => tx.txid);
        if (txIds.length) {
          this.refreshChannels$.next(txIds);
        }
      }
    }
  }

  private markDebuggableInputs(tx: Transaction): void {
    if (this.debuggable && !this.isLiquid) {
      tx._debuggable = tx.vin.map(vin => isDebuggable(vin));
    }
  }

  private loadLiquidAssetData(): void {
    if (!this.isLiquid) {
      return;
    }

    this.assetsService.getLiquidAssetsMinimalData(this.transactions).then((assets) => {
      this.assetsMinimal = assets;
      this.ref.markForCheck();
    }).catch(() => {
      this.ref.markForCheck();
    });
  }

  updateAddressSimilarities(): void {
    if (!this.transactions || !this.transactions.length) {
      return;
    }
    for (const tx of this.transactions) {
      if (this.similarityMatches.get(tx.txid)) {
        continue;
      }

      const similarityGroups: Map<string, number> = new Map();
      let lastGroup = 0;

      // Check for address poisoning similarity matches
      this.similarityMatches.set(tx.txid, new Map());
      const comparableVouts = tx.vout.slice(0, 20).filter(v => ['p2pkh', 'p2sh', 'v0_p2wpkh', 'v0_p2wsh', 'v1_p2tr'].includes(v.scriptpubkey_type) && !this.isFakeScripthash(v));
      const comparableVins = tx.vin.slice(0, 20).map(v => v.prevout).filter(v => ['p2pkh', 'p2sh', 'v0_p2wpkh', 'v0_p2wsh', 'v1_p2tr'].includes(v?.scriptpubkey_type) && !this.isFakeScripthash(v));

      // Count unique addresses per type & position
      const typeCount = new Map<string, { voutAddrs: Set<string>, vinAddrs: Set<string> }>();
      for (const vout of comparableVouts) {
        const count = typeCount.get(vout.scriptpubkey_type) || { voutAddrs: new Set(), vinAddrs: new Set() };
        count.voutAddrs.add(vout.scriptpubkey_address);
        typeCount.set(vout.scriptpubkey_type, count);
      }
      for (const vin of comparableVins) {
        const count = typeCount.get(vin.scriptpubkey_type!) || { voutAddrs: new Set(), vinAddrs: new Set() };
        count.vinAddrs.add(vin.scriptpubkey_address);
        typeCount.set(vin.scriptpubkey_type!, count);
      }
      // We compare each vout to every distinct vin and every other vout address of the same type
      let totalUniquePairs = 0;
      for (const { voutAddrs, vinAddrs } of typeCount.values()) {
        const V = voutAddrs.size;
        const I = vinAddrs.size;
        totalUniquePairs += (V * (V - 1)) / 2 + V * I;
      }
      // Adjust threshold to correct for the birthday paradox
      const adjustedThreshold = totalUniquePairs > 0 ? ADDRESS_SIMILARITY_THRESHOLD * totalUniquePairs : ADDRESS_SIMILARITY_THRESHOLD;

      for (const vout of comparableVouts) {
        const address = vout.scriptpubkey_address;
        const addressType = vout.scriptpubkey_type;
        if (this.similarityMatches.get(tx.txid)?.has(address)) {
          continue;
        }
        for (const compareAddr of [
          ...comparableVouts.filter(v => v.scriptpubkey_type === addressType && v.scriptpubkey_address !== address),
          ...comparableVins.filter(v => v.scriptpubkey_type === addressType && v.scriptpubkey_address !== address)
        ]) {
          const similarity = checkedCompareAddressStrings(address, compareAddr.scriptpubkey_address, addressType as AddressType, this.stateService.network);
          if (similarity?.status === 'comparable' && similarity.score > adjustedThreshold) {
            // Get or create group numbers for both addresses
            const group1 = similarityGroups.get(address);
            const group2 = similarityGroups.get(compareAddr.scriptpubkey_address);

            let group: number;
            if (group1 !== undefined && group2 !== undefined) {
              // Both have groups - merge by using the lower group number
              group = Math.min(group1, group2);
              // Update all addresses with the higher group number to use the lower one
              if (group1 !== group2) {
                const higherGroup = Math.max(group1, group2);
                for (const [addr, g] of similarityGroups.entries()) {
                  if (g === higherGroup) {
                    similarityGroups.set(addr, group);
                  }
                }
              }
            } else if (group1 !== undefined) {
              // Only first address has a group
              group = group1;
            } else if (group2 !== undefined) {
              // Only second address has a group
              group = group2;
            } else {
              // Neither has a group - create a new one
              group = lastGroup++;
            }

            // Assign the group to both addresses
            similarityGroups.set(address, group);
            similarityGroups.set(compareAddr.scriptpubkey_address, group);

            const bestVout = this.similarityMatches.get(tx.txid)?.get(address);
            if (!bestVout || bestVout.score < similarity.score) {
              this.similarityMatches.get(tx.txid)?.set(address, { score: similarity.score, match: similarity.left, group });
            }
            // opportunistically update the entry for the compared address
            const bestCompare = this.similarityMatches.get(tx.txid)?.get(compareAddr.scriptpubkey_address);
            if (!bestCompare || bestCompare.score < similarity.score) {
              this.similarityMatches.get(tx.txid)?.set(compareAddr.scriptpubkey_address, { score: similarity.score, match: similarity.right, group });
            }
          }
        }
      }
    }
  }

  // assume any address with 12 or more contiguous repeated substrings is fake
  fakeScriptHashRegex = new RegExp(/(.+?)\1{11,}/);
  isFakeScripthash(vout: Vout): boolean {
    return this.fakeScriptHashRegex.test(vout.scriptpubkey_address);
  }

  onScroll(): void {
    this.loadMore.emit();
  }

  haveBlindedOutputValues(tx: Transaction): boolean {
    return tx.vout.some((v: any) => v.value === undefined);
  }

  getTotalTxOutput(tx: Transaction): number {
    return tx.vout.map((v: Vout) => v.value || 0).reduce((a: number, b: number) => a + b);
  }

  switchCurrency(): void {
    if (this.network === 'liquid' || this.network === 'liquidtestnet') {
      return;
    }
    const modes = ['btc', 'sats', 'fiat'];
    const oldIndex = modes.indexOf(this.stateService.viewAmountMode$.value);
    const newIndex = (oldIndex + 1) % modes.length;
    this.stateService.viewAmountMode$.next(modes[newIndex] as 'btc' | 'sats' | 'fiat');
    this.storageService.setValue('view-amount-mode', modes[newIndex]);
  }

  trackByFn(index: number, tx: Transaction): string {
    return tx.txid + tx.status.confirmed;
  }

  trackByIndexFn(index: number): number {
    return index;
  }

  formatHex(num: number): string {
    const str = num.toString(16);
    return '0x' + (str.length % 2 ? '0' : '') + str;
  }

  pow(base: number, exponent: number): number {
    return Math.pow(base, exponent);
  }

  toggleDetails(): void {
    if (this.showDetails$.value === true) {
      this.showDetails$.next(false);
      this.showFullScript = {};
      this.showFullWitness = {};
    } else {
      this.showFullScript = this.transactions[0] ? this.transactions[0].vin.reduce((acc, _, i) => ({...acc, [i]: false}), {}) : {};
      this.showFullWitness = this.transactions[0] ? this.transactions[0].vin.reduce((acc, vin, vinIndex) => {
        acc[vinIndex] = vin.witness ? vin.witness.reduce((witnessAcc, _, witnessIndex) => {
          witnessAcc[witnessIndex] = false;
          return witnessAcc;
        }, {}) : {};
        return acc;
      }, {}) : {};
      this.showDetails$.next(true);
    }
  }

  setDetailsOpen(open: boolean): void {
    if (open !== this.showDetails$.value) {
      this.toggleDetails();
    }
  }

  loadMoreInputs(tx: Transaction): void {
    if (!tx['@vinLoaded'] && !this.txPreview) {
      this.electrsApiService.getTransaction$(tx.txid)
        .subscribe((newTx) => {
          tx['@vinLoaded'] = true;
          const temp = tx.vin;
          tx.vin = newTx.vin;
          tx.fee = newTx.fee;
          for (const [index, vin] of temp.entries()) {
            newTx.vin[index].isInscription = vin.isInscription;
          }
          this.markDebuggableInputs(tx);
          this.loadLiquidAssetData();
          this.ref.markForCheck();
        });
    }
  }

  showMoreInputs(tx: Transaction): void {
    this.loadMoreInputs(tx);
    tx['@vinLimit'] = this.getVinLimit(tx, true);
  }

  showMoreOutputs(tx: Transaction): void {
    tx['@voutLimit'] = this.getVoutLimit(tx, true);
  }

  getVinLimit(tx: Transaction, next = false): number {
    let limit;
    if ((tx['@vinLimit'] || 0) > this.inputRowLimit) {
      limit = Math.min(tx['@vinLimit'] + (next ? this.showMoreIncrement : 0), tx.vin.length);
    } else {
      limit = Math.min((next ? this.showMoreIncrement : this.inputRowLimit), tx.vin.length);
    }
    if (tx.vin.length - limit <= 5) {
      limit = tx.vin.length;
    }
    return limit;
  }

  getVoutLimit(tx: Transaction, next = false): number {
    let limit;
    if ((tx['@voutLimit'] || 0) > this.outputRowLimit) {
      limit = Math.min(tx['@voutLimit'] + (next ? this.showMoreIncrement : 0), tx.vout.length);
    } else {
      limit = Math.min((next ? this.showMoreIncrement : this.outputRowLimit), tx.vout.length);
    }
    if (tx.vout.length - limit <= 5) {
      limit = tx.vout.length;
    }
    return limit;
  }

  ngAfterViewInit(): void {
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    this.measureCtx = document.createElement('canvas').getContext('2d');
    this.scriptChipsObserver = new ResizeObserver(entries => {
      for (const entry of entries) {
        this.fitScriptPreview(entry.target as HTMLElement);
      }
      this.ref.detectChanges();
    });
    this.observeScriptChips();
    this.scriptChipsSubscription = this.scriptChips.changes.subscribe(() => this.observeScriptChips());
  }

  private observeScriptChips(): void {
    this.scriptChipsObserver.disconnect();
    this.scriptChips.forEach(chips => this.scriptChipsObserver.observe(chips.nativeElement));
  }

  scriptPreview(vin: Vin): FittedScriptPreview {
    let fitted = this.scriptPreviews.get(vin);
    if (!fitted) {
      const preview = scriptPreview(vin, MAX_PREVIEW_CHIPS);
      const type = vin.prevout?.scriptpubkey_type?.toUpperCase() ?? '';
      const chips = preview?.chips ?? [{ name: type, category: 'push', unlocking: true, startsLocking: false }];
      fitted = { chips, total: preview?.total ?? chips.length, visible: [], more: null };
      this.scriptPreviews.set(vin, fitted);
    }
    return fitted;
  }

  // Fills the preview of the input el belongs to with the chips that fit el's width in the lines its CSS allows,
  // the last one being an "N More" chip when ops are left out. el: a .script-chips element
  private fitScriptPreview(el: HTMLElement): void {
    const vin = this.transactions[Number(el.dataset.tx)]?.vin[Number(el.dataset.vin)];
    const room = el.clientWidth;
    if (!vin || !room) {
      return;
    }
    const preview = this.scriptPreview(vin);
    const style = getComputedStyle(el);
    const padding = 2 * parseFloat(style.getPropertyValue('--chip-padding'));
    const gap = parseFloat(style.getPropertyValue('--chip-gap'));
    const divider = parseFloat(style.getPropertyValue('--divider-space'));
    const maxLines = Number(style.getPropertyValue('--max-lines'));
    this.measureCtx.font = style.font;
    const widths = preview.chips.map(chip => this.textWidth(chip.name) + padding + (chip.startsLocking ? divider : 0));
    let shown = preview.chips.length;
    let more = preview.total - shown;
    while (shown > 0 && this.chipLines(more ? [...widths.slice(0, shown), this.textWidth(this.moreText(more)) + padding] : widths, room, gap) > maxLines) {
      shown--;
      more++;
    }
    preview.visible = preview.chips.slice(0, shown);
    preview.more = more ? this.moreText(more) : null;
  }

  private chipLines(widths: number[], room: number, gap: number): number {
    let lines = 1;
    let used = 0;
    for (const width of widths) {
      if (used && used + gap + width > room) {
        lines++;
        used = width;
      } else {
        used += (used ? gap : 0) + width;
      }
    }
    return lines;
  }

  private textWidth(text: string): number {
    return Math.ceil(this.measureCtx.measureText(text).width);
  }

  private moreText(count: number): string {
    return $localize`:@@transactions-list.script-preview-more:${count}:count: More`;
  }

  selectDebugInput(vinIndex: number): boolean {
    this.debugInput.emit(vinIndex);
    return false;
  }

  showDebuggedInput(): void {
    const link = this.debugLinks.find(debugLink => debugLink.nativeElement.dataset.vin === String(this.debugIndex))?.nativeElement;
    link?.focus({ preventScroll: true });
    const target = link ?? document.getElementsByClassName('assetBox')[0]; // with the details closed there is only the input's row
    target?.scrollIntoView({ block: 'center' });
  }

  toggleShowFullScript(vinIndex: number): void {
    this.showFullScript[vinIndex] = !this.showFullScript[vinIndex];
  }

  toggleShowFullWitness(vinIndex: number, witnessIndex: number): void {
    this.showFullWitness[vinIndex][witnessIndex] = !this.showFullWitness[vinIndex][witnessIndex];
  }

  toggleShowFullScriptPubkeyAsm(voutIndex: number): void {
    this.showFullScriptPubkeyAsm[voutIndex] = !this.showFullScriptPubkeyAsm[voutIndex];
  }

  toggleShowFullScriptPubkeyHex(voutIndex: number): void {
    this.showFullScriptPubkeyHex[voutIndex] = !this.showFullScriptPubkeyHex[voutIndex];
  }

  toggleShowFullOpReturnData(txid: string, voutIndex: number): void {
    const key = txid + '-vout-' + voutIndex;
    this.showFullOpReturnData[key] = !this.showFullOpReturnData[key];
  }

  toggleShowFullOpReturnPreview(txid: string, voutIndex: number): void {
    const key = txid + '-vout-' + voutIndex;
    this.showFullOpReturnPreview[key] = !this.showFullOpReturnPreview[key];
  }

  toggleTaprootControlBlock(vinIndex: number): void {
    this.showTaprootControlBlock[vinIndex] = !this.showTaprootControlBlock[vinIndex];
  }

  toggleOrdData(txid: string, type: 'vin' | 'vout', index: number) {
    const tx = this.transactions.find((tx) => tx.txid === txid);
    if (!tx) {
      return;
    }

    const key = tx.txid + '-' + type + '-' + index;
    this.showOrdData[key] = this.showOrdData[key] || { show: false };

    if (type === 'vin') {
      if (!this.showOrdData[key].inscriptions) {
        const tapscript = tx.vin[index].taprootInfo?.scriptPath?.script;
        this.showOrdData[key].inscriptions = this.ordApiService.decodeInscriptions(tapscript);
      }
      this.showOrdData[key].show = !this.showOrdData[key].show;

    } else if (type === 'vout') {

      if (!this.showOrdData[key].runestone) {
        this.ordApiService.decodeRunestone$(tx).pipe(
          tap((runestone) => {
            if (runestone) {
              Object.assign(this.showOrdData[key], runestone);
              this.ref.markForCheck();
            }
          }),
        ).subscribe();
      }
      this.showOrdData[key].show = !this.showOrdData[key].show;

    }
  }

  showSigInfo(txIndex: number, vindex: number, sig: SigInfo): void {
    this.selectedSig = { txIndex, vindex, sig };
    this.sigHighlights = { vin: [], vout: [] };
    for (let i = 0; i < this.transactions[txIndex].vin.length; i++) {
      this.sigHighlights.vin.push(
        i === vindex ||
        !(Sighash.isACP(sig.sighash))
      );
    }
    for (let i = 0; i < this.transactions[txIndex].vout.length; i++) {
      this.sigHighlights.vout.push(
        !(Sighash.isNone(sig.sighash)) && (
          !(Sighash.isSingle(sig.sighash)) ||
          i === vindex
        )
      );
    }
    this.ref.markForCheck();
  }

  hideSigInfo(): void {
    this.selectedSig = null;
    this.sigHighlights = { vin: [], vout: [] };
    this.ref.markForCheck();
  }

  updateSignaturesMode(): void {
    this.signaturesMode = this.signaturesOverride || this.forceSignaturesMode || this.signaturesPreference || 'interesting';
    if (this.transactions?.length) {
      for (const tx of this.transactions) {
        tx['_showSignatures'] = this.shouldShowSignatures(tx);
      }
    }
  }

  showSig(sigs: SigInfo[]): boolean {
    return this.signaturesMode === 'all' || (this.signaturesMode === 'interesting' && sigs.some(sig => this.sigIsInteresting(sig)));
  }

  sigIsInteresting(sig: SigInfo): boolean {
    // a puzzle signature is only displayed for an input with no owner signature, so the column must show it
    return !!sig.pqPuzzle || (sig.sighash !== SighashFlag.DEFAULT && sig.sighash !== SighashFlag.ALL);
  }

  shouldShowSignatures(tx): boolean {
    switch (this.signaturesMode) {
      case 'all':
        return true;
      case 'interesting':
        return tx['_interestingSignatures'];
      default:
        return false;
    }
  }

  ngOnDestroy(): void {
    this.outspendsSubscription.unsubscribe();
    this.currencyChangeSubscription?.unsubscribe();
    this.networkSubscription.unsubscribe();
    this.signaturesSubscription.unsubscribe();
    this.queryParamsSubscription?.unsubscribe();
    this.scriptChipsSubscription?.unsubscribe();
    this.scriptChipsObserver?.disconnect();
  }
}
