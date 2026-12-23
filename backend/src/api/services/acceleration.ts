import { WebSocket } from 'ws';
import config from '../../config';
import logger from '../../logger';
import { BlockExtended } from '../../mempool.interfaces';
import axios from 'axios';
import mempool from '../mempool';
import websocketHandler from '../websocket-handler';
import { Common } from '../common';

type MyAccelerationStatus = 'requested' | 'accelerating' | 'done';

const TXID_REGEX = /^[a-f0-9]{64}$/i;
const MAX_MY_ACCELERATIONS = 1000;
const ACCELERATION_EXPIRY_MS = 10 * 60 * 1000;
const ON_DEMAND_REQUESTED_POLL_INTERVAL_MS = 10 * 1000;
const ON_DEMAND_ACCELERATING_POLL_INTERVAL_MS = 10 * 60 * 1000;

export interface Acceleration {
  txid: string,
  added: number,
  effectiveVsize: number,
  effectiveFee: number,
  feeDelta: number,
  pools: number[],
  positions?: {
    [pool: number]: {
      block: number,
      vbytes: number,
    },
  },
};

export interface AccelerationHistory {
  txid: string,
  status: string,
  feePaid: number,
  added: number,
  lastUpdated: number,
  baseFee: number,
  vsizeFee: number,
  effectiveFee: number,
  effectiveVsize: number,
  feeDelta: number,
  blockHash: string,
  blockHeight: number,
  pools: number[];
};

class AccelerationApi {
  private ws: WebSocket | null = null;
  private useWebsocket: boolean = config.MEMPOOL.OFFICIAL && config.MEMPOOL_SERVICES.ACCELERATIONS;
  private startedWebsocketLoop: boolean = false;
  private websocketConnected: boolean = false;
  private onDemandPollingEnabled = !config.MEMPOOL_SERVICES.ACCELERATIONS;
  private apiPath = config.MEMPOOL.OFFICIAL ? (config.MEMPOOL_SERVICES.API + '/accelerator/accelerations') : (config.EXTERNAL_DATA_SERVER.MEMPOOL_API + '/accelerations');
  private websocketPath = config.MEMPOOL_SERVICES?.API ? `${config.MEMPOOL_SERVICES.API.replace('https://', 'wss://').replace('http://', 'ws://')}/accelerator/ws` : '/';
  private _accelerations: Record<string, Acceleration> = {};
  private lastPoll = 0;
  private lastPing = Date.now();
  private lastPong = Date.now();
  private forcePoll = false;
  private refreshRequestedUntil = 0;
  private myAccelerations: Map<string, { status: MyAccelerationStatus, added: number, acceleration?: Acceleration }> = new Map();

  public constructor() {}

  public getAccelerations(): Record<string, Acceleration> {
    return this._accelerations;
  }

  public countMyAccelerationsWithStatus(filter: MyAccelerationStatus): number {
    let count = 0;
    for (const { status } of this.myAccelerations.values()) {
      if (status === filter) {
        count++;
      }
    }
    return count;
  }

  private pruneExpiredAccelerations(now: number): void {
    const cutoff = now - ACCELERATION_EXPIRY_MS;
    for (const [txid, { status, added }] of this.myAccelerations.entries()) {
      if ((status === 'requested' || status === 'done') && added < cutoff) {
        this.myAccelerations.delete(txid);
      }
    }
  }

  private evictOldestNonAccelerating(): boolean {
    let oldestRequested: string | null = null;
    for (const [txid, { status }] of this.myAccelerations.entries()) {
      if (status === 'done') {
        this.myAccelerations.delete(txid);
        return true;
      }
      if (status === 'requested' && oldestRequested === null) {
        oldestRequested = txid;
      }
    }
    if (oldestRequested !== null) {
      this.myAccelerations.delete(oldestRequested);
      return true;
    }
    return false;
  }

  public accelerationRequested(txid: string): void {
    if (!this.onDemandPollingEnabled || !TXID_REGEX.test(txid)) {
      return;
    }
    const now = Date.now();
    const existing = this.myAccelerations.get(txid);
    if (existing?.status === 'accelerating') {
      this.refreshRequestedUntil = now + ACCELERATION_EXPIRY_MS;
      return;
    }
    this.pruneExpiredAccelerations(now);
    if (!existing && this.myAccelerations.size >= MAX_MY_ACCELERATIONS) {
      if (!this.evictOldestNonAccelerating()) {
        logger.debug(`Skipped on-demand acceleration request for ${txid}: queue full`);
        return;
      }
    }
    this.myAccelerations.delete(txid);
    this.myAccelerations.set(txid, { status: 'requested', added: now });
  }

  public accelerationConfirmed(): void {
    this.forcePoll = true;
  }

  /** @asyncSafe */
  private async $fetchAccelerations(): Promise<Acceleration[] | null> {
    try {
      const response = await axios.get(this.apiPath, { responseType: 'json', timeout: 10000 });
      return response?.data || [];
    } catch (e) {
      logger.warn('Failed to fetch current accelerations from the mempool services backend: ' + (e instanceof Error ? e.message : e));
      return null;
    }
  }

  public async $updateAccelerations(): Promise<Record<string, Acceleration> | null> {
    if (this.useWebsocket && this.websocketConnected) {
      return this._accelerations;
    }
    if (!this.onDemandPollingEnabled) {
      const accelerations = await this.$fetchAccelerations();
      if (accelerations) {
        const latestAccelerations = {};
        for (const acc of accelerations) {
          latestAccelerations[acc.txid] = acc;
        }
        this._accelerations = latestAccelerations;
        return this._accelerations;
      }
    } else {
      return this.$updateAccelerationsOnDemand();
    }
    return null;
  }

  private async $updateAccelerationsOnDemand(): Promise<Record<string, Acceleration> | null> {
    const now = Date.now();
    this.pruneExpiredAccelerations(now);

    const refreshPending = this.refreshRequestedUntil > now;
    if (!refreshPending && this.refreshRequestedUntil > 0) {
      this.refreshRequestedUntil = 0;
    }

    const shouldUpdate = this.forcePoll
      || ((refreshPending || this.countMyAccelerationsWithStatus('requested') > 0) && this.lastPoll < now - ON_DEMAND_REQUESTED_POLL_INTERVAL_MS)
      || (this.countMyAccelerationsWithStatus('accelerating') > 0 && this.lastPoll < now - ON_DEMAND_ACCELERATING_POLL_INTERVAL_MS);

    // update accelerations if necessary
    if (shouldUpdate) {
      const refreshDeadline = this.refreshRequestedUntil;
      this.forcePoll = false;
      this.refreshRequestedUntil = 0;
      const accelerations = await this.$fetchAccelerations();
      this.lastPoll = Date.now();
      if (accelerations) {
        const latestAccelerations: Record<string, Acceleration> = Object.create(null);
        // set relevant accelerations to 'accelerating'
        for (const acc of accelerations) {
          if (this.myAccelerations.has(acc.txid)) {
            latestAccelerations[acc.txid] = acc;
            this.myAccelerations.set(acc.txid, { status: 'accelerating', added: Date.now(), acceleration: acc });
          }
        }
        // txs that are no longer accelerating are either confirmed or canceled, so mark for expiry
        for (const [txid, { status, acceleration }] of this.myAccelerations.entries()) {
          if (status === 'accelerating' && !Object.prototype.hasOwnProperty.call(latestAccelerations, txid)) {
            this.myAccelerations.set(txid, { status: 'done', added: Date.now(), acceleration });
          }
        }
      } else if (refreshDeadline > this.lastPoll) {
        this.refreshRequestedUntil = Math.max(this.refreshRequestedUntil, refreshDeadline);
      }
    }

    // clear expired accelerations (confirmed / failed / not accepted) after 10 minutes
    this.pruneExpiredAccelerations(Date.now());

    const latestAccelerations: Record<string, Acceleration> = {};
    for (const { acceleration } of this.myAccelerations.values()) {
      if (acceleration) {
        latestAccelerations[acceleration.txid] = acceleration;
      }
    }
    this._accelerations = latestAccelerations;
    return this._accelerations;
  }

  public async $fetchAccelerationHistory(page?: number, status?: string): Promise<AccelerationHistory[] | null> {
    if (config.MEMPOOL_SERVICES.ACCELERATIONS) {
      try {
        const response = await axios.get(`${config.MEMPOOL_SERVICES.API}/accelerator/accelerations/history`, {
          responseType: 'json',
          timeout: 10000,
          params: {
            page,
            status,
          }
        });
        return response.data as AccelerationHistory[];
      } catch (e) {
        logger.warn('Failed to fetch acceleration history from the mempool services backend: ' + (e instanceof Error ? e.message : e));
        return null;
      }
    } else {
      return [];
    }
  }

  public isAcceleratedBlock(block: BlockExtended, accelerations: Acceleration[]): boolean {
    let anyAccelerated = false;
    for (let i = 0; i < accelerations.length && !anyAccelerated; i++) {
      anyAccelerated = anyAccelerated || accelerations[i].pools?.includes(block.extras.pool.id);
    }
    return anyAccelerated;
  }

  // get a list of accelerations that have changed between two sets of accelerations
  public getAccelerationDelta(oldAccelerationMap: Record<string, Acceleration>, newAccelerationMap: Record<string, Acceleration>): string[] {
    const changed: string[] = [];
    const mempoolCache = mempool.getMempool();

    for (const acceleration of Object.values(newAccelerationMap)) {
      // skip transactions we don't know about
      if (!mempoolCache[acceleration.txid]) {
        continue;
      }
      if (oldAccelerationMap[acceleration.txid] == null) {
        // new acceleration
        changed.push(acceleration.txid);
      } else {
        if (oldAccelerationMap[acceleration.txid].feeDelta !== acceleration.feeDelta) {
          // feeDelta changed
          changed.push(acceleration.txid);
        } else if (oldAccelerationMap[acceleration.txid].pools?.length) {
          let poolsChanged = false;
          const pools = new Set();
            oldAccelerationMap[acceleration.txid].pools.forEach(pool => {
            pools.add(pool);
          });
          acceleration.pools.forEach(pool => {
            if (!pools.has(pool)) {
              poolsChanged = true;
            } else {
              pools.delete(pool);
            }
          });
          if (pools.size > 0) {
            poolsChanged = true;
          }
          if (poolsChanged) {
            // pools changed
            changed.push(acceleration.txid);
          }
        }
      }
    }

    for (const oldTxid of Object.keys(oldAccelerationMap)) {
      if (!newAccelerationMap[oldTxid]) {
        // removed
        changed.push(oldTxid);
      }
    }

    return changed;
  }

  private handleWebsocketMessage(msg: any): void {
    if (msg?.accelerations !== null) {
      const latestAccelerations = {};
      for (const acc of msg?.accelerations || []) {
        latestAccelerations[acc.txid] = acc;
      }
      this._accelerations = latestAccelerations;
      websocketHandler.handleAccelerationsChanged(this._accelerations);
    }
  }

  /** @asyncSafe */
  public async connectWebsocket(): Promise<void> {
    if (this.startedWebsocketLoop) {
      return;
    }
    while (this.useWebsocket) {
      this.startedWebsocketLoop = true;
      if (!this.ws) {
        this.ws = new WebSocket(this.websocketPath);
        this.lastPing = 0;

        this.ws.on('open', () => {
          logger.info(`Acceleration websocket opened to ${this.websocketPath}`);
          this.websocketConnected = true;
          this.ws?.send(JSON.stringify({
            'watch-accelerations': true
          }));
        });

        this.ws.on('error', (error) => {
          let errMsg = `Acceleration websocket error on ${this.websocketPath}: ${error['code']}`;
          if (error['errors']) {
            errMsg += ' - ' + error['errors'].join(' - ');
          }
          logger.err(errMsg);
          this.ws = null;
          this.websocketConnected = false;
        });

        this.ws.on('close', () => {
          logger.info('Acceleration websocket closed');
          this.ws = null;
          this.websocketConnected = false;
        });

        this.ws.on('message', (data, isBinary) => {
          try {
            const msg = (isBinary ? data : data.toString()) as string;
            const parsedMsg = msg?.length ? JSON.parse(msg) : null;
            this.handleWebsocketMessage(parsedMsg);
          } catch (e) {
            logger.warn('Failed to parse acceleration websocket message: ' + (e instanceof Error ? e.message : e));
          }
        });

        this.ws.on('ping', () => {
          logger.debug('received ping from acceleration websocket server');
        });

        this.ws.on('pong', () => {
          logger.debug('received pong from acceleration websocket server');
          this.lastPong = Date.now();
        });
      } else if (this.websocketConnected) {
        if (this.lastPing && this.lastPing > this.lastPong && (Date.now() - this.lastPing > 10000)) {
          logger.warn('No pong received within 10 seconds, terminating connection');
          try {
            this.ws?.terminate();
          } catch (e) {
            logger.warn('failed to terminate acceleration websocket connection: ' + (e instanceof Error ? e.message : e));
          } finally {
            this.ws = null;
            this.websocketConnected = false;
            this.lastPing = 0;
          }
        } else if (!this.lastPing || (Date.now() - this.lastPing > 30000)) {
          logger.debug('sending ping to acceleration websocket server');
          if (this.ws?.readyState === WebSocket.OPEN) {
            try {
              this.ws?.ping();
              this.lastPing = Date.now();
            } catch (e) {
              logger.warn('failed to send ping to acceleration websocket server: ' + (e instanceof Error ? e.message : e));
            }
          }
        }
      }
      await Common.sleep$(5000);
    }
  }
}

export default new AccelerationApi();