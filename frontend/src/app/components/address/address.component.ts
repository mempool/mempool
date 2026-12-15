import { Component, OnInit, OnDestroy, HostListener, ElementRef, NgZone } from '@angular/core';
import { UntypedFormBuilder, UntypedFormGroup } from '@angular/forms';
import { ActivatedRoute, ParamMap } from '@angular/router';
import { ElectrsApiService } from '@app/services/electrs-api.service';
import { switchMap, filter, catchError, map, tap } from 'rxjs/operators';
import { Address, ChainStats, Transaction, Utxo, Vin, Vout } from '@interfaces/electrs.interface';
import { WebsocketService } from '@app/services/websocket.service';
import { StateService } from '@app/services/state.service';
import { AudioService } from '@app/services/audio.service';
import { ApiService } from '@app/services/api.service';
import { of, merge, Subscription, Observable, forkJoin } from 'rxjs';
import { SeoService } from '@app/services/seo.service';
import { seoDescriptionNetwork } from '@app/shared/common.utils';
import { AddressInformation } from '@interfaces/node-api.interface';
import { AddressTypeInfo } from '@app/shared/address-utils';
import { AddressBlockGroup, buildAddressBlockGroups } from '@components/address-blocks/address-blocks.utils';
import { BlockSelection } from '@components/address-blocks/address-blocks.component';
import { extractTapLeaves, fillTapTree, convertTextToBuffer, PsbtKeyValue } from '@app/shared/transaction.utils';
import { PostQuantumScheme, postQuantumScheme, scriptHash } from '@app/shared/script.utils';

class AddressStats implements ChainStats {
  address: string;
  scriptpubkey?: string;
  scriptHash?: string;
  funded_txo_count: number;
  funded_txo_sum: number;
  spent_txo_count: number;
  spent_txo_sum: number;
  tx_count: number;

  constructor (stats: ChainStats, address: string, scriptpubkey?: string, scriptHash?: string) {
    Object.assign(this, stats);
    this.address = address;
    this.scriptpubkey = scriptpubkey;
    this.scriptHash = scriptHash;
  }

  private matchesOutput(output: Vout | null | undefined): boolean {
    if (!output) {
      return false;
    }
    if (this.scriptpubkey) {
      return output.scriptpubkey === this.scriptpubkey;
    }
    if (this.scriptHash) {
      return !!output.scriptpubkey && scriptHash(output.scriptpubkey) === this.scriptHash;
    }
    return output.scriptpubkey_address === this.address;
  }

  public addTx(tx: Transaction): void {
    for (const vin of tx.vin) {
      if (this.matchesOutput(vin.prevout)) {
        this.spendTxo(vin.prevout.value);
      }
    }
    for (const vout of tx.vout) {
      if (this.matchesOutput(vout)) {
        this.fundTxo(vout.value);
      }
    }
    this.tx_count++;
  }

  public removeTx(tx: Transaction): void {
    for (const vin of tx.vin) {
      if (this.matchesOutput(vin.prevout)) {
        this.unspendTxo(vin.prevout.value);
      }
    }
    for (const vout of tx.vout) {
      if (this.matchesOutput(vout)) {
        this.unfundTxo(vout.value);
      }
    }
    this.tx_count--;
  }

  private fundTxo(value: number): void {
    this.funded_txo_sum += value;
    this.funded_txo_count++;
  }

  private unfundTxo(value: number): void {
    this.funded_txo_sum -= value;
    this.funded_txo_count--;
  }

  private spendTxo(value: number): void {
    this.spent_txo_sum += value;
    this.spent_txo_count++;
  }

  private unspendTxo(value: number): void {
    this.spent_txo_sum -= value;
    this.spent_txo_count--;
  }

  get balance(): number {
    return this.funded_txo_sum - this.spent_txo_sum;
  }

  get totalReceived(): number {
    return this.funded_txo_sum;
  }

  get utxos(): number {
    return this.funded_txo_count - this.spent_txo_count;
  }
}

const STRIP_MIN_BLOCKS = 8;
const STRIP_BLOCKS_PER_LOAD = 4;
const STRIP_MAX_PAGES_PER_LOAD = 4;
const STRIP_HISTORY_PAGE_SIZE = 25;
// Space between the sticky strip and the header of the selected group.
const STRIP_HEADER_GAP = 8;

// Pending transactions first (newest seen first), then confirmed by block height, newest first.
function compareAddressTransactions(a: Transaction, b: Transaction): number {
  if (a.status.confirmed !== b.status.confirmed) {
    return a.status.confirmed ? 1 : -1;
  }
  if (!a.status.confirmed) {
    return (b.firstSeen ?? 0) - (a.firstSeen ?? 0);
  }
  return (b.status.block_height ?? -1) - (a.status.block_height ?? -1);
}

function getFallbackLinks(network: string, isScriptHash: boolean, id: string): { clearnet: string; onion: string } | null {
  const path = `/${isScriptHash ? 'scripthash' : 'address'}/${id}`;
  if (network === 'liquid' || network === 'liquidtestnet') {
    const prefix = network === 'liquidtestnet' ? '/testnet' : '';
    return {
      clearnet: `https://liquid.network${prefix}${path}`,
      onion: `http://liquidmom47f6s3m53ebfxn47p76a6tlnxib3wp6deux7wuzotdr6cyd.onion${prefix}${path}`,
    };
  }
  if (network === '' || network === 'testnet' || network === 'testnet4' || network === 'signet') {
    const prefix = network ? `/${network}` : '';
    return {
      clearnet: `https://mempool.space${prefix}${path}`,
      onion: `http://mempoolhqx4isw62xs7abwphsq7ldayuidyx2v2oethdhhj6mlo2r6ad.onion${prefix}${path}`,
    };
  }
  return null;
}

@Component({
  selector: 'app-address',
  templateUrl: './address.component.html',
  styleUrls: ['./address.component.scss'],
  standalone: false,
})
export class AddressComponent implements OnInit, OnDestroy {
  network = '';

  isMobile: boolean;
  showQR: boolean = false;
  officialMempoolSpace = this.stateService.env.OFFICIAL_MEMPOOL_SPACE;

  address: Address;
  addressString: string;
  isScriptHashRoute = false;
  fallbackLinks: ReturnType<typeof getFallbackLinks> = null;
  scriptOutput: Vout | null = null;
  scriptScheme: PostQuantumScheme | undefined;
  isLoadingAddress = true;
  transactions: Transaction[];
  utxos: Utxo[];
  isLoadingTransactions = true;
  retryLoadMore = false;
  error: any;
  mainSubscription: Subscription;
  mempoolTxSubscription: Subscription;
  mempoolRemovedTxSubscription: Subscription;
  blockTxSubscription: Subscription;
  scriptPubkeyTxSubscription: Subscription;
  fragmentSubscription: Subscription;
  networkChangeSubscription: Subscription;
  taprootFragment: URLSearchParams;
  addressLoadingStatus$: Observable<number>;
  addressInfo: null | AddressInformation = null;
  addressTypeInfo: null | AddressTypeInfo;
  tapTreeIncomplete: boolean = false;
  taprootPsbtExpanded: boolean = false;
  psbtForm: UntypedFormGroup;
  psbtError?: string;
  accelerationsSubscription: Subscription;
  acceleratedTxids: Set<string> | null = null;

  fullyLoaded = false;
  blockGroups: AddressBlockGroup[] = [];
  blockGroupStarts = new Map<string, AddressBlockGroup>();
  selectedBlockGroup: string | null = null;
  showBlockGroups = false;
  stripGroups: AddressBlockGroup[] = [];
  hideBlockStrip = true;
  isLoadingStripHistory = false;
  stripHistoryDone = false;
  private stripHistory: Transaction[] = [];
  private stripHistoryCursor: string | null = null;
  private stripHistorySubscription: Subscription;
  private scrollSpyFrame = 0;
  private selectionScrollY: number | null = null;
  private selectionScrollTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly onPageScroll = (): void => {
    if (this.selectionScrollTimer !== null) {
      this.waitForSelectionScroll();
      return;
    }
    this.scrollSpyFrame ||= requestAnimationFrame(() => {
      this.scrollSpyFrame = 0;
      this.selectBlockGroupInView();
    });
  };
  private readonly onUserScroll = (event: Event): void => {
    // A user scroll takes over from the one started by a selection.
    if (!(event instanceof WheelEvent && Math.abs(event.deltaX) > Math.abs(event.deltaY))) {
      this.stopWaitingForSelectionScroll();
    }
  };
  chainStats: AddressStats;
  mempoolStats: AddressStats;

  exampleChannel?: any;

  now = Date.now() / 1000;
  balancePeriod: 'all' | '1m' = 'all';

  private tempTransactions: Transaction[];
  private timeTxIndexes: number[];
  private lastTransactionTxId: string;

  constructor(
    private route: ActivatedRoute,
    private electrsApiService: ElectrsApiService,
    private websocketService: WebsocketService,
    public stateService: StateService,
    private audioService: AudioService,
    private apiService: ApiService,
    private seoService: SeoService,
    private formBuilder: UntypedFormBuilder,
    private elementRef: ElementRef<HTMLElement>,
    private zone: NgZone,
  ) { }

  ngOnInit(): void {
    this.zone.runOutsideAngular(() => {
      window.addEventListener('scroll', this.onPageScroll, { passive: true });
      window.addEventListener('wheel', this.onUserScroll, { passive: true });
      window.addEventListener('touchmove', this.onUserScroll, { passive: true });
    });
    this.network = this.stateService.network;
    this.networkChangeSubscription = this.stateService.networkChanged$.subscribe((network) => {
      this.network = network;
      this.updateAccelerationSubscription();
    });
    this.websocketService.want(['blocks']);
    this.psbtForm = this.formBuilder.group({ psbt: [''], tapleaf: [''], taptree: [''], ikey: [''] });

    this.onResize();
    this.fragmentSubscription = this.route.fragment.subscribe((fragment) => {
      if (fragment) {
        this.taprootFragment = new URLSearchParams(fragment.replace(/\+/g, '%2B')); // URLSearchParams decodes "+" as space, so normalize to preserve base64 fragments
        this.submitPsbt();
      } else {
        this.taprootFragment = undefined;
      }
    });

    this.addressLoadingStatus$ = this.route.paramMap
      .pipe(
        switchMap(() => this.stateService.loadingIndicators$),
        map((indicators) => indicators['address-' + this.addressString] !== undefined ? indicators['address-' + this.addressString] : 0)
      );

    this.updateAccelerationSubscription();

    this.mainSubscription = this.route.paramMap
      .pipe(
        switchMap((params: ParamMap) => {
          this.error = undefined;
          this.isLoadingAddress = true;
          this.fullyLoaded = false;
          this.address = null;
          this.isLoadingTransactions = true;
          this.transactions = null;
          this.hideBlockStrip = true;
          this.resetStripHistory();
          this.updateBlockGroups();
          this.utxos = null;
          this.addressInfo = null;
          this.scriptOutput = null;
          this.scriptScheme = undefined;
          this.websocketService.stopTrackingScriptPubkeys();
          this.exampleChannel = null;
          this.tapTreeIncomplete = false;
          this.taprootPsbtExpanded = false;
          this.psbtForm?.reset({ psbt: '', tapleaf: '', taptree: '', ikey: '' });
          this.psbtError = undefined;
          document.body.scrollTo(0, 0);
          this.addressString = params.get('id') || '';
          this.isScriptHashRoute = this.route.snapshot.routeConfig?.path === 'scripthash/:id';
          if (this.isScriptHashRoute || /^[A-Z]{2,5}1[AC-HJ-NP-Z02-9]{8,100}|04[a-fA-F0-9]{128}|(02|03)[a-fA-F0-9]{64}$/.test(this.addressString)) {
            this.addressString = this.addressString.toLowerCase();
          }
          this.fallbackLinks = getFallbackLinks(this.stateService.network, this.isScriptHashRoute, this.addressString);
          this.seoService.setTitle(this.isScriptHashRoute
            ? $localize`:@@address.component.script-hash-browser-title:Script hash: ${this.addressString}:INTERPOLATION:`
            : $localize`:@@address.component.browser-title:Address: ${this.addressString}:INTERPOLATION:`);
          this.seoService.setDescription($localize`:@@meta.description.bitcoin.address:See mempool transactions, confirmed transactions, balance, and more for ${this.stateService.network==='liquid'||this.stateService.network==='liquidtestnet'?'Liquid':'Bitcoin'}${seoDescriptionNetwork(this.stateService.network)} address ${this.addressString}:INTERPOLATION:.`);

          this.addressTypeInfo = new AddressTypeInfo(this.stateService.network || 'mainnet', this.addressString);

          return merge(
            of(true),
            this.stateService.connectionState$
              .pipe(filter((state) => state === 2 && this.transactions && this.transactions.length > 0))
          )
          .pipe(
            switchMap(() => (
              this.isScriptHashRoute
              ? this.electrsApiService.getScriptHashAddress$(this.addressString)
              : this.addressString.match(/04[a-fA-F0-9]{128}|(02|03)[a-fA-F0-9]{64}/)
              ? this.electrsApiService.getPubKeyAddress$(this.addressString)
              : this.electrsApiService.getAddress$(this.addressString)
            ).pipe(
                catchError((err) => {
                  this.isLoadingAddress = false;
                  this.error = err;
                  this.seoService.logSoft404();
                  console.log(err);
                  return of(null);
                })
              )
            )
          );
        })
      )
      .pipe(
        filter((address) => !!address),
        tap((address: Address) => {
          if (address.is_scripthash) {
            this.websocketService.stopTrackingAddress();
          } else if ((this.stateService.network === 'liquid' || this.stateService.network === 'liquidtestnet') && /^([a-zA-HJ-NP-Z1-9]{26,35}|[a-z]{2,5}1[ac-hj-np-z02-9]{8,100}|[a-km-zA-HJ-NP-Z1-9]{80})$/.test(address.address)) {
            this.websocketService.stopTrackingScriptPubkeys();
            this.apiService.validateAddress$(address.address)
              .subscribe((addressInfo) => {
                this.addressInfo = addressInfo;
                this.websocketService.startTrackAddress(addressInfo.unconfidential);
              });
          } else {
            this.websocketService.stopTrackingScriptPubkeys();
            this.websocketService.startTrackAddress(address.address);
          }
        }),
        switchMap((address) => {
          this.address = address;
          this.updateChainStats();
          this.isLoadingAddress = false;
          this.isLoadingTransactions = true;
          const utxoCount = this.chainStats.utxos + this.mempoolStats.utxos;
          return forkJoin([
            address.is_scripthash
              ? this.electrsApiService.getScriptHashTransactionsByHash$(address.address)
              : address.is_pubkey
              ? this.electrsApiService.getScriptHashTransactions$((address.address.length === 66 ? '21' : '41') + address.address + 'ac')
              : this.electrsApiService.getAddressTransactions$(address.address),
            (utxoCount > 2 && utxoCount <= 500 ? (address.is_scripthash
              ? this.electrsApiService.getScriptHashUtxosByHash$(address.address)
              : address.is_pubkey
              ? this.electrsApiService.getScriptHashUtxos$((address.address.length === 66 ? '21' : '41') + address.address + 'ac')
              : this.electrsApiService.getAddressUtxos$(address.address)) : of(null)).pipe(
                catchError(() => {
                  return of(null);
                })
              )
          ]);
        }),
        switchMap(([transactions, utxos]) => {
          this.utxos = utxos;

          this.tempTransactions = transactions;
          if (transactions.length) {
            this.lastTransactionTxId = transactions[transactions.length - 1].txid;
          }

          const fetchTxs: string[] = [];
          this.timeTxIndexes = [];
          transactions.forEach((tx, index) => {
            if (!tx.status.confirmed) {
              fetchTxs.push(tx.txid);
              this.timeTxIndexes.push(index);
            }
          });
          if (!fetchTxs.length) {
            return of([]);
          }
          return this.apiService.getTransactionTimes$(fetchTxs).pipe(
            catchError((err) => {
              this.isLoadingAddress = false;
              this.isLoadingTransactions = false;
              this.error = err;
              this.seoService.logSoft404();
              console.log(err);
              return of([]);
            })
          );
        })
      )
      .subscribe((times: number[] | null) => {
        if (!times) {
          return;
        }
        times.forEach((time, index) => {
          this.tempTransactions[this.timeTxIndexes[index]].firstSeen = time;
        });
        this.resetStripHistory();
        if (this.address.is_scripthash) {
          this.syncScriptOutput(this.tempTransactions);
        }
        this.transactions = this.tempTransactions;
        this.sortTransactions();
        if (this.transactions.length === (this.mempoolStats.tx_count + this.chainStats.tx_count)) {
          this.fullyLoaded = true;
        }
        this.updateBlockGroups();
        this.isLoadingTransactions = false;
        this.fillStripHistory();

        this.processTransactionsInputs(this.transactions);
        if (this.addressTypeInfo.type === 'v1_p2tr' && !this.addressTypeInfo.tapscript) {
          this.setTapTreeIncomplete(true);
        }
        // hack to trigger change detection
        this.addressTypeInfo = this.addressTypeInfo.clone();

        if (!this.showBalancePeriod()) {
          this.setBalancePeriod('all');
        } else {
          this.setBalancePeriod('1m');
        }
      },
      (error) => {
        console.log(error);
        this.error = error;
        this.seoService.logSoft404();
        this.isLoadingAddress = false;
      });

    this.mempoolTxSubscription = this.stateService.mempoolTransactions$
      .subscribe(tx => this.handleMempoolTx(tx));

    this.mempoolRemovedTxSubscription = this.stateService.mempoolRemovedTransactions$
      .subscribe(tx => this.handleMempoolRemovedTx(tx));

    this.blockTxSubscription = this.stateService.blockTransactions$
      .subscribe(tx => this.handleBlockTx(tx));

    this.scriptPubkeyTxSubscription = this.stateService.multiScriptPubkeyTransactions$
      .subscribe((update) => {
        const spk = this.scriptOutput?.scriptpubkey;
        const spkUpdate = spk ? update[spk] : null;
        if (!spkUpdate) {
          return;
        }
        // removals first: an RBF replacement spends the same input its original restores when removed
        for (const tx of spkUpdate.removed || []) {
          this.handleMempoolRemovedTx(tx);
        }
        for (const tx of spkUpdate.mempool || []) {
          this.handleMempoolTx(tx);
        }
        for (const tx of spkUpdate.confirmed || []) {
          this.handleBlockTx(tx);
        }
      });
  }

  private handleMempoolTx(tx: Transaction): void {
    if (!this.address || !this.transactions) {
      return;
    }
    if (this.address.is_scripthash) {
      this.syncScriptOutput([tx]);
    }
    if (this.addTransaction(tx)) {
      this.mempoolStats.addTx(tx);
      this.processTransactionsInputs([tx], true);
    }
    this.updateBlockGroups();
  }

  private handleMempoolRemovedTx(tx: Transaction): void {
    if (!this.address || !this.transactions) {
      return;
    }
    this.removeTransaction(tx);
    this.mempoolStats.removeTx(tx); // counted even when the transaction isn't loaded in the list
    this.updateBlockGroups();
  }

  private handleBlockTx(transaction: Transaction): void {
    if (!this.address || !this.transactions) {
      return;
    }
    if (this.address.is_scripthash) {
      this.syncScriptOutput([transaction]);
    }
    const tx = this.transactions.find((t) => t.txid === transaction.txid);
    if (tx) {
      tx.status = transaction.status;
      this.sortTransactions();
      this.mempoolStats.removeTx(transaction);
      this.audioService.playSound('magic');
      this.confirmTransaction(tx);
    } else {
      if (this.addTransaction(transaction, false)) {
        this.audioService.playSound('magic');
      }
    }
    this.chainStats.addTx(transaction);
    this.processTransactionsInputs([transaction], true);
    this.updateBlockGroups();
  }

  addTransaction(transaction: Transaction, playSound: boolean = true): boolean {
    if (this.transactions.some((t) => t.txid === transaction.txid)) {
      return false;
    }

    this.transactions.unshift(transaction);
    this.sortTransactions();

    if (playSound) {
      if (transaction.vout.some((vout) => this.matchesOutput(vout))) {
        this.audioService.playSound('cha-ching');
      } else {
        this.audioService.playSound('chime');
      }
    }

    // update utxos in-place
    if (this.utxos != null) {
      let utxosChanged = false;
      for (const vin of transaction.vin) {
        const utxoIndex = this.utxos.findIndex((utxo) => utxo.txid === vin.txid && utxo.vout === vin.vout);
        if (utxoIndex !== -1) {
          this.utxos.splice(utxoIndex, 1);
          utxosChanged = true;
        }
      }
      for (const [index, vout] of transaction.vout.entries()) {
        if (this.matchesOutput(vout)) {
          this.utxos.push({
            txid: transaction.txid,
            vout: index,
            value: vout.value,
            status: JSON.parse(JSON.stringify(transaction.status)),
          });
          utxosChanged = true;
        }
      }
      if (utxosChanged) {
        this.utxos = this.utxos.slice();
      }
    }
    return true;
  }

  removeTransaction(transaction: Transaction): boolean {
    const index = this.transactions.findIndex(((tx) => tx.txid === transaction.txid));
    if (index === -1) {
      return false;
    }

    this.transactions.splice(index, 1);
    this.transactions = this.transactions.slice();
    this.updateBlockGroups();

    // update utxos in-place
    if (this.utxos != null) {
      let utxosChanged = false;
      for (const vin of transaction.vin) {
        if (this.matchesOutput(vin.prevout)) {
          this.utxos.push({
            txid: vin.txid,
            vout: vin.vout,
            value: vin.prevout.value,
            status: { confirmed: true }, // Assuming the input was confirmed
          });
          utxosChanged = true;
        }
      }
      for (const [index, vout] of transaction.vout.entries()) {
        if (this.matchesOutput(vout)) {
          const utxoIndex = this.utxos.findIndex((utxo) => utxo.txid === transaction.txid && utxo.vout === index);
          if (utxoIndex !== -1) {
            this.utxos.splice(utxoIndex, 1);
            utxosChanged = true;
          }
        }
      }
      if (utxosChanged) {
        this.utxos = this.utxos.slice();
      }
    }

    return true;
  }

  confirmTransaction(transaction: Transaction): void {
    // update utxos in-place
    if (this.utxos != null) {
      let utxosChanged = false;
      for (const vin of transaction.vin) {
        if (this.matchesOutput(vin.prevout)) {
          const utxoIndex = this.utxos.findIndex((utxo) => utxo.txid === vin.txid && utxo.vout === vin.vout);
          if (utxoIndex !== -1) {
            this.utxos[utxoIndex].status = JSON.parse(JSON.stringify(transaction.status));
            utxosChanged = true;
          }
        }
      }
      for (const [index, vout] of transaction.vout.entries()) {
        if (this.matchesOutput(vout)) {
          const utxoIndex = this.utxos.findIndex((utxo) => utxo.txid === transaction.txid && utxo.vout === index);
          if (utxoIndex !== -1) {
            this.utxos[utxoIndex].status = JSON.parse(JSON.stringify(transaction.status));
            utxosChanged = true;
          }
        }
      }
      if (utxosChanged) {
        this.utxos = this.utxos.slice();
      }
    }
  }

  private sortTransactions(): void {
    this.transactions = this.transactions.slice().sort(compareAddressTransactions);
    this.updateBlockGroups();
  }

  private updateBlockGroups(): void {
    const isLiquid = this.network === 'liquid' || this.network === 'liquidtestnet';
    this.blockGroups = this.address ? buildAddressBlockGroups(this.transactions, [this.addressKey], this.fullyLoaded, isLiquid) : [];
    this.blockGroupStarts = new Map(this.blockGroups.map(group => [group.firstTxid, group]));

    const listTxids = new Set(this.transactions?.map(tx => tx.txid));
    const stripTransactions = this.stripHistory.length
      ? [...(this.transactions ?? []), ...this.stripHistory.filter(tx => !listTxids.has(tx.txid))].sort(compareAddressTransactions)
      : this.transactions;
    const stripFullyLoaded = this.fullyLoaded || this.stripHistoryDone;
    this.stripGroups = this.address ? buildAddressBlockGroups(stripTransactions, [this.addressKey], stripFullyLoaded, isLiquid) : [];
    const pendingGroup = this.stripGroups.find(group => !group.status.confirmed);
    if (pendingGroup && this.mempoolStats) {
      pendingGroup.count = this.mempoolStats.tx_count;
      pendingGroup.net = isLiquid ? null : this.mempoolStats.funded_txo_sum - this.mempoolStats.spent_txo_sum;
      pendingGroup.received = this.mempoolStats.funded_txo_count > 0;
      pendingGroup.sent = this.mempoolStats.spent_txo_count > 0;
      pendingGroup.partial = false;
    }

    // Grouping adds little for addresses active in only a few blocks.
    this.showBlockGroups = this.stripGroups.length >= 5 || (!stripFullyLoaded && this.stripGroups.length > 0);
    if (!this.stripGroups.some(group => group.id === this.selectedBlockGroup)) {
      this.selectedBlockGroup = this.stripGroups[0]?.id ?? null;
    }
  }

  private get stripUsesOwnHistory(): boolean {
    // Only Esplora backends serve the confirmed-only /txs/chain pages.
    if (this.stateService.backend !== 'esplora') {
      return false;
    }
    const lastTransaction = this.transactions?.[this.transactions.length - 1];
    return !this.fullyLoaded && (!!this.stripHistoryCursor || (!!lastTransaction && !lastTransaction.status.confirmed));
  }

  toggleBlockStrip(): void {
    this.hideBlockStrip = !this.hideBlockStrip;
    if (!this.hideBlockStrip) {
      this.fillStripHistory();
    }
  }

  loadMoreStrip(automatic: boolean): void {
    if (this.stripUsesOwnHistory) {
      const confirmedBlocks = this.stripGroups.filter(group => group.status.confirmed).length;
      this.fillStripHistory(confirmedBlocks + STRIP_BLOCKS_PER_LOAD);
    } else if (!automatic) {
      this.loadMore();
    }
  }

  private fillStripHistory(minConfirmedBlocks = STRIP_MIN_BLOCKS, pagesLeft = STRIP_MAX_PAGES_PER_LOAD): void {
    if (this.hideBlockStrip || !this.stripUsesOwnHistory || this.stripHistoryDone || this.isLoadingStripHistory) {
      return;
    }
    const address = this.address;
    this.isLoadingStripHistory = true;
    this.stripHistorySubscription = (address.is_scripthash
      ? this.electrsApiService.getScriptHashTransactionsChainByHash$(address.address, this.stripHistoryCursor)
      : address.is_pubkey
      ? this.electrsApiService.getScriptHashTransactionsChain$((address.address.length === 66 ? '21' : '41') + address.address + 'ac', this.stripHistoryCursor)
      : this.electrsApiService.getAddressTransactionsChain$(address.address, this.stripHistoryCursor))
      .subscribe({
        next: (transactions) => {
          this.isLoadingStripHistory = false;
          if (transactions?.length) {
            this.stripHistoryCursor = transactions[transactions.length - 1].txid;
            this.stripHistory = this.stripHistory.concat(transactions);
          }
          this.stripHistoryDone = !transactions?.length || transactions.length < STRIP_HISTORY_PAGE_SIZE;
          this.updateBlockGroups();
          const confirmedBlocks = this.stripGroups.filter(group => group.status.confirmed).length;
          if (confirmedBlocks < minConfirmedBlocks && pagesLeft > 1) {
            this.fillStripHistory(minConfirmedBlocks, pagesLeft - 1);
          }
        },
        error: () => {
          this.isLoadingStripHistory = false;
        },
      });
  }

  private resetStripHistory(): void {
    this.stripHistorySubscription?.unsubscribe();
    this.stripHistory = [];
    this.stripHistoryCursor = null;
    this.stripHistoryDone = false;
    this.isLoadingStripHistory = false;
  }

  // Bottom edge of the compact block rail once it sticks below the site header, or null when it doesn't stick.
  private stickyStripBottom(): number | null {
    const strip = this.elementRef.nativeElement.querySelector<HTMLElement>('app-address-blocks-rail');
    if (!strip) {
      return null;
    }
    const style = getComputedStyle(strip);
    return style.position === 'sticky' ? parseFloat(style.top) + strip.offsetHeight : null;
  }

  // While scrolling through the transactions, select the block of the group shown below the strip.
  private selectBlockGroupInView(): void {
    // Keep the block the user picked until they scroll away from it.
    if (this.selectionScrollY !== null && Math.abs(window.scrollY - this.selectionScrollY) < 2) {
      return;
    }
    this.selectionScrollY = null;
    const stripBottom = this.stickyStripBottom();
    if (!this.showBlockGroups || stripBottom === null) {
      return;
    }
    const headers = this.elementRef.nativeElement.querySelectorAll<HTMLElement>('app-address-block-group-header');
    let current = headers[0]?.dataset.blockGroup ?? null;
    for (const header of headers) {
      if (header.getBoundingClientRect().top > stripBottom + STRIP_HEADER_GAP + 1) {
        break;
      }
      current = header.dataset.blockGroup;
    }
    // The last groups may be too short to ever reach the strip.
    const page = document.documentElement;
    if (headers.length && this.fullyLoaded && window.scrollY > 0 && window.scrollY + window.innerHeight >= page.scrollHeight - 2) {
      current = headers[headers.length - 1].dataset.blockGroup;
    }
    if (current && current !== this.selectedBlockGroup) {
      this.zone.run(() => this.selectedBlockGroup = current);
    }
  }

  selectBlockGroup({ id, moveFocus }: BlockSelection): void {
    this.selectedBlockGroup = id;
    const header = this.elementRef.nativeElement.querySelector<HTMLElement>(`app-address-block-group-header[data-block-group="${CSS.escape(id)}"]`);
    const stripBottom = this.stickyStripBottom();
    if (header && stripBottom !== null) {
      // Land the header right below the sticky strip instead of behind it.
      header.style.scrollMarginTop = `${stripBottom + STRIP_HEADER_GAP}px`;
    }
    header?.scrollIntoView({ block: 'start' });
    this.waitForSelectionScroll();
    if (moveFocus) {
      header?.focus({ preventScroll: true });
    }
  }

  // The page scrolls smoothly, so ignore the groups it passes on the way to the selected one.
  private waitForSelectionScroll(): void {
    clearTimeout(this.selectionScrollTimer);
    this.zone.runOutsideAngular(() => this.selectionScrollTimer = setTimeout(() => {
      this.selectionScrollTimer = null;
      this.selectionScrollY = window.scrollY;
    }, 150));
  }

  private stopWaitingForSelectionScroll(): void {
    clearTimeout(this.selectionScrollTimer);
    this.selectionScrollTimer = null;
  }

  loadMore(): void {
    if (this.isLoadingTransactions || this.fullyLoaded) {
      return;
    }
    this.isLoadingTransactions = true;
    this.retryLoadMore = false;
    (this.address.is_scripthash
    ? this.electrsApiService.getScriptHashTransactionsByHash$(this.address.address, this.lastTransactionTxId)
    : this.address.is_pubkey
    ? this.electrsApiService.getScriptHashTransactions$((this.address.address.length === 66 ? '21' : '41') + this.address.address + 'ac', this.lastTransactionTxId)
    : this.electrsApiService.getAddressTransactions$(this.address.address, this.lastTransactionTxId))
      .subscribe((transactions: Transaction[]) => {
        if (transactions && transactions.length) {
          // Keep the API cursor independent of the display order and live updates.
          this.lastTransactionTxId = transactions[transactions.length - 1].txid;
          const txByTxid = new Map(this.transactions.map(tx => [tx.txid, tx]));
          for (const tx of transactions) {
            const existing = txByTxid.get(tx.txid);
            if (!existing) {
              txByTxid.set(tx.txid, tx);
            } else if (tx.status.confirmed) {
              // Preserve cached transaction data and don't undo a live confirmation
              // when an older request returns a pending transaction.
              existing.status = tx.status;
            }
          }
          this.transactions = [...txByTxid.values()];
          this.sortTransactions();
          this.fullyLoaded = this.transactions.length === this.mempoolStats.tx_count + this.chainStats.tx_count;
        } else {
          this.fullyLoaded = true;
        }
        this.updateBlockGroups();
        this.isLoadingTransactions = false;
      },
      (error) => {
        this.isLoadingTransactions = false;
        this.retryLoadMore = true;
        // In the unlikely event of the txid wasn't found in the mempool anymore and we must reload the page.
        if (error.status === 422) {
          window.location.reload();
        }
      });
  }

  updateChainStats(): void {
    const scriptpubkey = this.address.is_scripthash
      ? this.scriptOutput?.scriptpubkey
      : this.address.is_pubkey
      ? (this.address.address.length === 66 ? '21' : '41') + this.address.address + 'ac'
      : undefined;
    const hash = this.address.is_scripthash ? this.address.address : undefined;
    this.chainStats = new AddressStats(this.address.chain_stats, this.address.address, scriptpubkey, hash);
    this.mempoolStats = new AddressStats(this.address.mempool_stats, this.address.address, scriptpubkey, hash);
  }

  get pqbFundedCount(): number {
    if (this.scriptScheme !== 'pqb-v1' || !this.chainStats || !this.mempoolStats) {
      return 0;
    }
    if (this.address?.electrum) {
      const fundedOutpoints = new Set<string>();
      for (const tx of this.transactions ?? []) {
        for (const [index, vout] of tx.vout.entries()) {
          if (this.matchesOutput(vout)) {
            fundedOutpoints.add(`${tx.txid}:${index}`);
          }
        }
        for (const vin of tx.vin) {
          if (this.matchesOutput(vin.prevout)) {
            fundedOutpoints.add(`${vin.txid}:${vin.vout}`);
          }
        }
      }
      return fundedOutpoints.size;
    }
    return this.chainStats.funded_txo_count + this.mempoolStats.funded_txo_count;
  }

  get pqbFundedCountIsLowerBound(): boolean {
    return !!this.address?.electrum && !this.fullyLoaded;
  }

  private matchesOutput(output: Vout | null | undefined): boolean {
    if (!output || !this.address) {
      return false;
    }
    if (this.address.is_scripthash) {
      if (this.scriptOutput?.scriptpubkey) {
        return output.scriptpubkey === this.scriptOutput.scriptpubkey;
      }
      return !!output.scriptpubkey && scriptHash(output.scriptpubkey) === this.address.address;
    }
    if (this.address.is_pubkey) {
      return output.scriptpubkey === (this.address.address.length === 66 ? '21' : '41') + this.address.address + 'ac';
    }
    return output.scriptpubkey_address === this.address.address;
  }

  private syncScriptOutput(transactions: Transaction[]): void {
    const discovered = !this.scriptOutput;
    if (discovered) {
      this.scriptOutput = this.findScriptOutput(transactions, this.address.address);
    }
    if (this.scriptOutput) {
      if (discovered && this.scriptOutput.scriptpubkey) {
        this.websocketService.startTrackScriptPubkeys([this.scriptOutput.scriptpubkey]);
      }
      if (this.chainStats) {
        this.chainStats.scriptpubkey = this.scriptOutput.scriptpubkey;
      }
      if (this.mempoolStats) {
        this.mempoolStats.scriptpubkey = this.scriptOutput.scriptpubkey;
      }
      this.addressTypeInfo.processOutput(this.scriptOutput);
      const nextScheme = this.scriptOutput.scriptpubkey_type !== 'op_return'
        ? postQuantumScheme(this.scriptOutput.scriptpubkey)
        : undefined;
      if (discovered || nextScheme !== this.scriptScheme) {
        this.scriptScheme = nextScheme;
        this.addressTypeInfo = this.addressTypeInfo.clone();
      }
    }
  }

  private processTransactionsInputs(transactions: Transaction[], cloneOnChange: boolean = false): void {
    const addressVin: Vin[] = [];
    const vinIds: string[] = [];
    for (const tx of transactions) {
      tx.vin.forEach((v, index) => {
        if (this.matchesOutput(v.prevout)) {
          addressVin.push(v);
          vinIds.push(`${tx.txid}:${index}`);
        }
      });
    }
    if (addressVin.length) {
      this.addressTypeInfo.processInputs(addressVin, vinIds);
      if (cloneOnChange) {
        this.addressTypeInfo = this.addressTypeInfo.clone();
      }
    }
  }

  // On a script hash page, transactions are matched by the full script once it is known.
  get addressKey(): string {
    return this.scriptOutput?.scriptpubkey ?? this.address?.address;
  }

  // Every transaction in a script's history pays or spends it, so the first page has one of its outputs.
  private findScriptOutput(transactions: Transaction[], hash: string): Vout | null {
    for (const tx of transactions) {
      for (const output of [...tx.vout, ...tx.vin.map(vin => vin.prevout)]) {
        if (output && scriptHash(output.scriptpubkey) === hash) {
          return output;
        }
      }
    }
    return null;
  }

  setBalancePeriod(period: 'all' | '1m'): boolean {
    this.balancePeriod = period;
    return false;
  }

  showBalancePeriod(): boolean {
    return this.transactions?.length && (
      !this.transactions[0].status?.confirmed
      || this.transactions[0].status.block_time > (this.now - (60 * 60 * 24 * 30))
    );
  }

  sanitizeFormControl(controlName: string): string {
    const control = this.psbtForm?.get(controlName);
    const sanitized = (control?.value || '').trim();
    if (control && control.value !== sanitized) {
      control.setValue(sanitized, { emitEvent: false });
    }
    return sanitized;
  }

  submitPsbt(): void {
    if (this.psbtForm && this.tapTreeIncomplete) {
      if (this.taprootFragment) { // If pending fragment, apply it first
        const fragment = this.taprootFragment;
        this.taprootFragment = undefined;

        const patch = {};
        ['psbt', 'tapleaf', 'taptree', 'ikey'].forEach((key) => {
          const value = fragment.get(key);
          if (value) {
            patch[key] = value;
          }
        });

        if (Object.keys(patch).length) {
          this.psbtForm.patchValue(patch, { emitEvent: false });
        }
      }

      try {
        const psbt = this.sanitizeFormControl('psbt');
        const tapleavesRaw = this.sanitizeFormControl('tapleaf');
        const taptree = this.sanitizeFormControl('taptree');
        const internalKey = this.sanitizeFormControl('ikey');
        const tapleaves = tapleavesRaw ? tapleavesRaw.split(',').map((leaf) => leaf.trim()).filter(Boolean) : [];

        const hasInput = !!(psbt || tapleaves.length || taptree);
        if (!hasInput) {
          this.psbtError = undefined;
          return;
        }

        const psbtBuffer = psbt ? convertTextToBuffer(psbt) : undefined;
        const tapleafRecords = tapleaves.reduce((records, leaf) => {
          const parts = leaf.split(':');
          if (parts.length !== 2 || !parts[0] || !parts[1]) {
            throw new Error('Tapleaves must be in the format "<control block>:<script><leaf version>" separated by commas');
          }
          records.push({
            keyData: convertTextToBuffer(parts[0]),
            value: convertTextToBuffer(parts[1]),
          });
          return records;
        }, [] as PsbtKeyValue[]);
        const taptreeBuffer = taptree ? convertTextToBuffer(taptree) : undefined;
        const internalKeyBuffer = internalKey ? convertTextToBuffer(internalKey) : undefined;

        const leaves = extractTapLeaves(psbtBuffer, tapleafRecords, taptreeBuffer, internalKeyBuffer);
        fillTapTree(this.addressTypeInfo, leaves);
        this.addressTypeInfo = this.addressTypeInfo.clone();
        this.psbtForm?.reset({ psbt: '', tapleaf: '', taptree: '', ikey: '' });
        this.psbtError = undefined;
      } catch (error) {
        this.taprootPsbtExpanded = true;
        if (error instanceof Error) {
          this.psbtError = error.message;
        } else {
          this.psbtError = 'An error occurred while processing taproot data';
        }
      }
    }
  }

  setTapTreeIncomplete(incomplete: boolean): void {
    if (!incomplete) {
      this.taprootPsbtExpanded = false;
    }
    this.tapTreeIncomplete = incomplete;
    if (this.taprootFragment) {
      this.submitPsbt();
    }
  }

  showTaprootPsbtButton(): boolean {
    const isBitcoin = this.stateService.network !== 'liquid' && this.stateService.network !== 'liquidtestnet';
    return this.addressTypeInfo?.type === 'v1_p2tr' && isBitcoin && this.tapTreeIncomplete;
  }

  @HostListener('window:resize', ['$event'])
  onResize(): void {
    this.isMobile = window.innerWidth < 768;
  }

  private updateAccelerationSubscription(): void {
    if (this.stateService.env.ACCELERATOR_BUTTON && this.network === '') {
      if (!this.accelerationsSubscription) {
        this.websocketService.ensureTrackAccelerations();
        this.acceleratedTxids = new Set();
        this.accelerationsSubscription = this.stateService.accelerations$.subscribe((delta) => {
          if (!this.acceleratedTxids) {
            this.acceleratedTxids = new Set();
          }
          if (delta.reset) {
            this.acceleratedTxids.clear();
          } else {
            for (const txid of delta.removed) {
              this.acceleratedTxids.delete(txid);
            }
          }
          for (const acceleration of delta.added) {
            this.acceleratedTxids.add(acceleration.txid);
          }
        });
      }
    } else {
      this.accelerationsSubscription?.unsubscribe();
      this.accelerationsSubscription = null;
      this.acceleratedTxids = null;
    }
  }

  ngOnDestroy(): void {
    window.removeEventListener('scroll', this.onPageScroll);
    window.removeEventListener('wheel', this.onUserScroll);
    window.removeEventListener('touchmove', this.onUserScroll);
    this.stopWaitingForSelectionScroll();
    this.stripHistorySubscription?.unsubscribe();
    cancelAnimationFrame(this.scrollSpyFrame);
    this.mainSubscription.unsubscribe();
    this.mempoolTxSubscription.unsubscribe();
    this.mempoolRemovedTxSubscription.unsubscribe();
    this.blockTxSubscription.unsubscribe();
    this.scriptPubkeyTxSubscription.unsubscribe();
    this.websocketService.stopTrackingAddress();
    this.websocketService.stopTrackingScriptPubkeys();
    this.fragmentSubscription?.unsubscribe();
    this.networkChangeSubscription?.unsubscribe();
    this.accelerationsSubscription?.unsubscribe();
    this.websocketService.stopTrackAccelerations();
  }
}
