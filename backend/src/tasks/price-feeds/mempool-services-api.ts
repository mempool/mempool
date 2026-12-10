import config from '../../config';
import logger from '../../logger';
import PricesRepository, { ADDITIONAL_CURRENCIES, ApiPrice, MAIN_CURRENCIES } from '../../repositories/PricesRepository';
import { query } from '../../replication/replicator';

type ServicesRow = { time: number, rates_time?: number | null } & { [currency: string]: number | null };

interface ServicesPage {
  revision: number;
  more: boolean;
  prices: ServicesRow[];
  rates: ServicesRow[];
}

class MempoolServicesApi {
  /** @asyncUnsafe */
  public async $fetchLatestPrices(): Promise<ApiPrice> {
    const latest = await query(`${config.MEMPOOL_SERVICES.API}/fiat-prices/latest`) as ServicesRow;
    if (!(Number(latest.USD) > 0)) {
      throw new Error('The latest price has no USD value');
    }
    const prices = { time: latest.time } as ApiPrice;
    for (const currency of MAIN_CURRENCIES.concat(ADDITIONAL_CURRENCIES)) {
      prices[currency] = Number(latest[currency]) > 0 ? Math.round(Number(latest[currency])) : -1;
    }
    return prices;
  }

  /**
   * Copies the fiat prices that changed in Mempool Services since the last copy
   * @returns whether the prices table holds a history copied from Mempool Services
   * @asyncSafe
   */
  public async $syncPrices(): Promise<boolean> {
    let storedRevision = 0;
    try {
      storedRevision = await PricesRepository.$getServicesRevision();
      let revision = storedRevision;
      let newestTime = 0;
      const times: number[] = [];
      let more = true;
      while (more) {
        const page = await query(`${config.MEMPOOL_SERVICES.API}/fiat-prices/since/${revision}`) as ServicesPage;
        if (!Array.isArray(page.prices) || !Array.isArray(page.rates) || !Number.isInteger(page.revision) || page.revision < revision) {
          throw new Error(`Unexpected answer for the revision ${revision}`);
        }
        if (page.prices.length) {
          await PricesRepository.$saveServicesPrices(page.prices.map(price => this.toPricesRow(price, page.rates)));
        }
        for (const price of page.prices) {
          times.push(price.time);
          newestTime = Math.max(newestTime, price.time);
        }
        more = page.more === true && page.revision > revision;
        revision = page.revision;
      }
      if (storedRevision === 0 && times.length) {
        const deleted = await PricesRepository.$deletePricesMissingFrom(times, newestTime);
        logger.notice(`Copied the fiat price history from Mempool Services: ${times.length} rows, ${deleted} local rows deleted, blocks will be linked to prices again`, logger.tags.mining);
      } else if (times.length) {
        logger.debug(`Copied ${times.length} fiat prices from Mempool Services`, logger.tags.mining);
      }
      if (revision !== storedRevision) {
        await PricesRepository.$setServicesRevision(revision);
      }
      return revision > 0;
    } catch (e) {
      logger.err(`Cannot copy the fiat prices from Mempool Services. Reason: ${e instanceof Error ? e.message : e}`, logger.tags.mining);
      return storedRevision > 0;
    }
  }

  private toPricesRow(price: ServicesRow, rates: ServicesRow[]): { [field: string]: number } {
    const dayRates = rates.find(candidate => candidate.time === price.rates_time);
    const row: { [field: string]: number } = { time: price.time };
    for (const currency of MAIN_CURRENCIES) {
      row[currency] = price[currency] ?? -1;
    }
    for (const currency of ADDITIONAL_CURRENCIES) {
      const rate = dayRates?.[currency] ?? null;
      row[currency] = price.USD !== null && rate !== null ? Math.round(price.USD * rate * 100) / 100 : -1;
    }
    return row;
  }
}

export default new MempoolServicesApi();
