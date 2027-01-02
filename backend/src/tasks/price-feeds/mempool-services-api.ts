import config from '../../config';
import logger from '../../logger';
import PricesRepository, { ADDITIONAL_CURRENCIES, MAIN_CURRENCIES, MAX_PRICES } from '../../repositories/PricesRepository';
import { query } from '../../utils/axios-query';
import { ConversionRates, getPriceFromUsd } from '../price-updater';

type ServicesRow = { time: number, rates_time?: number | null } & { [currency: string]: number | null };

interface ServicesPage {
  revision: number;
  more: boolean;
  prices: ServicesRow[];
  rates: ServicesRow[];
}

class MempoolServicesApi {
  private historyCopied = false;

  /** @asyncUnsafe */
  public async $isHistoryCopied(): Promise<boolean> {
    if (!this.historyCopied) {
      this.historyCopied = await PricesRepository.$getServicesRevision() > 0;
    }
    return this.historyCopied;
  }

  /** @asyncUnsafe */
  public async $fetchLatestPrices(): Promise<{ prices: { [currency: string]: number }, rates: ConversionRates }> {
    const latest = await query(`${config.MEMPOOL_SERVICES.API}/fiat-prices/latest`, true) as ServicesRow & { rates?: { [currency: string]: number | null } };
    const prices: { [currency: string]: number } = {};
    for (const currency of MAIN_CURRENCIES) {
      const price = this.toStoredPrice(latest[currency], currency);
      prices[currency] = price > 0 ? Math.round(price) : -1;
    }
    if (prices.USD === -1) {
      throw new Error('The latest price has no valid USD value');
    }
    const rates: ConversionRates = {};
    for (const currency of ADDITIONAL_CURRENCIES) {
      const rate = latest.rates?.[currency];
      rates[currency] = typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? rate : -1;
    }
    return { prices, rates };
  }

  /**
   * Copies the fiat prices that changed in Mempool Services since the last copy.
   * The first copy replaces the whole local history.
   * @returns whether the prices table holds the whole history of Mempool Services
   * @asyncSafe
   */
  public async $syncPrices(): Promise<boolean> {
    const maxPages = 200;
    const firstValidTime = 1230768000;
    try {
      let revision = await PricesRepository.$getServicesRevision();
      const firstCopy = revision === 0;
      let copied = 0;
      let more = true;
      let pages = 0;
      while (more) {
        if (++pages > maxPages) {
          throw new Error(`More than ${maxPages} pages`);
        }
        const page = await query(`${config.MEMPOOL_SERVICES.API}/fiat-prices/since/${revision}`, true) as ServicesPage;
        if (!Array.isArray(page.prices) || !Array.isArray(page.rates) || !Number.isInteger(page.revision) || page.revision < revision) {
          throw new Error(`Unexpected answer for the revision ${revision}`);
        }
        if ((page.prices.length > 0) !== (page.revision > revision)) {
          throw new Error(`Prices and a newer revision do not come together after the revision ${revision}`);
        }
        const lastValidTime = Math.floor(Date.now() / 1000) + 3600;
        if (page.prices.some(price => !Number.isInteger(price.time) || price.time < firstValidTime || price.time > lastValidTime)) {
          throw new Error(`A price with an invalid time after the revision ${revision}`);
        }
        if (revision === 0 && page.prices.length) {
          const deleted = await PricesRepository.$deleteAllPrices();
          logger.notice(`Replacing the fiat price history with the one from Mempool Services: ${deleted} local rows deleted, blocks will be linked to prices again`, logger.tags.mining);
        }
        if (page.prices.length) {
          await PricesRepository.$saveServicesPrices(page.prices.map(price => this.toPricesRow(price, page.rates)));
          copied += page.prices.length;
        }
        more = page.more === true && page.revision > revision;
        if (page.revision !== revision) {
          revision = page.revision;
          if (!firstCopy) {
            await PricesRepository.$setServicesRevision(revision);
          }
        }
      }
      if (firstCopy && revision > 0) {
        await PricesRepository.$setServicesRevision(revision);
      }
      if (copied) {
        logger.debug(`Copied ${copied} fiat prices from Mempool Services`, logger.tags.mining);
      }
      return revision > 0;
    } catch (e) {
      logger.err(`Cannot copy the fiat prices from Mempool Services. Reason: ${e instanceof Error ? e.message : e}`, logger.tags.mining);
      return false;
    }
  }

  private toPricesRow(price: ServicesRow, rates: ServicesRow[]): { [field: string]: number } {
    const dayRates = rates.find(candidate => candidate.time === price.rates_time);
    const row: { [field: string]: number } = { time: price.time };
    for (const currency of MAIN_CURRENCIES) {
      row[currency] = this.toStoredPrice(price[currency], currency);
    }
    for (const currency of ADDITIONAL_CURRENCIES) {
      const rate = dayRates?.[currency];
      row[currency] = getPriceFromUsd(row.USD, typeof rate === 'number' ? rate : -1, currency, 2);
    }
    return row;
  }

  private toStoredPrice(value: unknown, currency: string): number {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= MAX_PRICES[currency]) {
      return value;
    }
    return -1;
  }
}

export default new MempoolServicesApi();
