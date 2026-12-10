import DB from '../database';
import logger from '../logger';
import config from '../config';
import priceUpdater from '../tasks/price-updater';

export interface ApiPrice {
  time?: number,
  USD: number,
  EUR: number,
  GBP: number,
  CAD: number,
  CHF: number,
  AUD: number,
  JPY: number,
  BGN: number,
  BRL: number,
  CNY: number,
  CZK: number,
  DKK: number,
  HKD: number,
  HRK: number,
  HUF: number,
  IDR: number,
  ILS: number,
  INR: number,
  ISK: number,
  KRW: number,
  MXN: number,
  MYR: number,
  NOK: number,
  NZD: number,
  PHP: number,
  PLN: number,
  RON: number,
  RUB: number,
  SEK: number,
  SGD: number,
  THB: number,
  TRY: number,
  ZAR: number,
}

const ApiPriceFields = config.FIAT_PRICE.API_KEY ?
    `
      UNIX_TIMESTAMP(time) as time,
      USD,
      EUR,
      GBP,
      CAD,
      CHF,
      AUD,
      JPY,
      BGN,
      BRL,
      CNY,
      CZK,
      DKK,
      HKD,
      HRK,
      HUF,
      IDR,
      ILS,
      INR,
      ISK,
      KRW,
      MXN,
      MYR,
      NOK,
      NZD,
      PHP,
      PLN,
      RON,
      RUB,
      SEK,
      SGD,
      THB,
      TRY,
      ZAR
    `:
    `
      UNIX_TIMESTAMP(time) as time,
      USD,
      EUR,
      GBP,
      CAD,
      CHF,
      AUD,
      JPY
    `;

export interface ExchangeRates {
  USDEUR: number,
  USDGBP: number,
  USDCAD: number,
  USDCHF: number,
  USDAUD: number,
  USDJPY: number,
  USDBGN?: number,
  USDBRL?: number,
  USDCNY?: number,
  USDCZK?: number,
  USDDKK?: number,
  USDHKD?: number,
  USDHRK?: number,
  USDHUF?: number,
  USDIDR?: number,
  USDILS?: number,
  USDINR?: number,
  USDISK?: number,
  USDKRW?: number,
  USDMXN?: number,
  USDMYR?: number,
  USDNOK?: number,
  USDNZD?: number,
  USDPHP?: number,
  USDPLN?: number,
  USDRON?: number,
  USDRUB?: number,
  USDSEK?: number,
  USDSGD?: number,
  USDTHB?: number,
  USDTRY?: number,
  USDZAR?: number,
}

export interface Conversion {
  prices: ApiPrice[],
  exchangeRates: ExchangeRates;
}

export const MAX_PRICES = {
  USD: 100000000,
  EUR: 100000000,
  GBP: 100000000,
  CAD: 100000000,
  CHF: 100000000,
  AUD: 100000000,
  JPY: 10000000000,
  BGN: 1000000000,
  BRL: 1000000000,
  CNY: 1000000000,
  CZK: 10000000000,
  DKK: 1000000000,
  HKD: 1000000000,
  HRK: 1000000000,
  HUF: 10000000000,
  IDR: 100000000000,
  ILS: 1000000000,
  INR: 10000000000,
  ISK: 10000000000,
  KRW: 100000000000,
  MXN: 1000000000,
  MYR: 1000000000,
  NOK: 1000000000,
  NZD: 1000000000,
  PHP: 10000000000,
  PLN: 1000000000,
  RON: 1000000000,
  RUB: 10000000000,
  SEK: 1000000000,
  SGD: 100000000,
  THB: 10000000000,
  TRY: 10000000000,
  ZAR: 10000000000,
};

export const MAIN_CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'CHF', 'AUD', 'JPY'];
export const ADDITIONAL_CURRENCIES = ['BGN', 'BRL', 'CNY', 'CZK', 'DKK', 'HKD', 'HRK', 'HUF', 'IDR', 'ILS', 'INR', 'ISK', 'KRW', 'MXN', 'MYR', 'NOK', 'NZD', 'PHP', 'PLN', 'RON', 'RUB', 'SEK', 'SGD', 'THB', 'TRY', 'ZAR'];

class PricesRepository {
  public async $savePrices(time: number, prices: ApiPrice): Promise<void> {
    if (prices.USD === -1) {
      // Some historical price entries have no USD prices, so we just ignore them to avoid future UX issues
      // As of today there are only 4 (on 2013-09-05, 2013-0909, 2013-09-12 and 2013-09-26) so that's fine
      return;
    }

    // Sanity check
    for (const currency of Object.keys(prices)) {
      if (prices[currency] < -1 || prices[currency] > MAX_PRICES[currency]) { // We use -1 to mark a "missing data, so it's a valid entry"
        logger.info(`Ignore BTC${currency} price of ${prices[currency]}`);
        prices[currency] = 0;
      }
    }

    try {
      if (!config.FIAT_PRICE.API_KEY) { // Store only the 7 main currencies
          await DB.query(`
          INSERT INTO prices(time,             USD, EUR, GBP, CAD, CHF, AUD, JPY)
          VALUE             (FROM_UNIXTIME(?), ?,   ?,   ?,   ?,   ?,   ?,   ?  )`,
          [time, prices.USD, prices.EUR, prices.GBP, prices.CAD, prices.CHF, prices.AUD, prices.JPY]
        );
      } else { // Store all 7 main currencies + all the currencies obtained with the external API
        await DB.query(`
          INSERT INTO prices(time,             USD, EUR, GBP, CAD, CHF, AUD, JPY, BGN, BRL, CNY, CZK, DKK, HKD, HRK, HUF, IDR, ILS, INR, ISK, KRW, MXN, MYR, NOK, NZD, PHP, PLN, RON, RUB, SEK, SGD, THB, TRY, ZAR)
          VALUE             (FROM_UNIXTIME(?), ?,   ?,   ?,   ?,   ?,   ?,   ?,   ?  , ?,   ?,   ?,   ?,   ?,   ?,   ?,   ?  , ?,   ?,   ?,   ?,   ?,   ?,   ?,   ?,   ?,   ?,   ?,   ?,   ?,   ?,   ?,   ?  , ?  )`,
          [time, prices.USD, prices.EUR, prices.GBP, prices.CAD, prices.CHF, prices.AUD, prices.JPY, prices.BGN, prices.BRL, prices.CNY, prices.CZK, prices.DKK,
                prices.HKD, prices.HRK, prices.HUF, prices.IDR, prices.ILS, prices.INR, prices.ISK, prices.KRW, prices.MXN, prices.MYR, prices.NOK, prices.NZD,
                prices.PHP, prices.PLN, prices.RON, prices.RUB, prices.SEK, prices.SGD, prices.THB, prices.TRY, prices.ZAR]
        );
      }
    } catch (e) {
      logger.err(`Cannot save exchange rate into db. Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  public async $saveAdditionalCurrencyPrices(time: number, prices: ApiPrice, legacyCurrencies: string[]): Promise<void> {
    try {
      await DB.query(`
        UPDATE prices
        SET BGN = ?, BRL = ?, CNY = ?, CZK = ?, DKK = ?, HKD = ?, HRK = ?, HUF = ?, IDR = ?, ILS = ?, INR = ?, ISK = ?, KRW = ?, MXN = ?, MYR = ?, NOK = ?, NZD = ?, PHP = ?, PLN = ?, RON = ?, RUB = ?, SEK = ?, SGD = ?, THB = ?, TRY = ?, ZAR = ?
        WHERE UNIX_TIMESTAMP(time) = ?`,
        [prices.BGN, prices.BRL, prices.CNY, prices.CZK, prices.DKK, prices.HKD, prices.HRK, prices.HUF, prices.IDR, prices.ILS, prices.INR, prices.ISK, prices.KRW, prices.MXN, prices.MYR, prices.NOK, prices.NZD, prices.PHP, prices.PLN, prices.RON, prices.RUB, prices.SEK, prices.SGD, prices.THB, prices.TRY, prices.ZAR, time]
      );
      for (const currency of legacyCurrencies) {
        await DB.query(`
          UPDATE prices
          SET ${currency} = ?
          WHERE UNIX_TIMESTAMP(time) = ?`,
          [prices[currency], time]
        );
      }
    } catch (e) {
      logger.err(`Cannot update exchange rate into db. Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Overwrite some of the 7 main currencies in one row. When USD changes, the currencies
   * derived from the old USD price (all additional currencies, plus the main currencies listed
   * in `derivedMainCurrencies`) are reset to -1 so that the price updater derives them again
   */
  public async $updateMainCurrencyPrices(time: number, prices: { [currency: string]: number }, derivedMainCurrencies: string[] = []): Promise<void> {
    const currencies = Object.keys(prices).filter(currency => MAIN_CURRENCIES.includes(currency));
    if (currencies.length === 0) {
      return;
    }
    const assignments = currencies.map(currency => `${currency} = ?`);
    if (currencies.includes('USD')) {
      const derived = derivedMainCurrencies.filter(currency => MAIN_CURRENCIES.includes(currency) && !currencies.includes(currency));
      assignments.push(...derived.concat(ADDITIONAL_CURRENCIES).map(currency => `${currency} = -1`));
    }
    try {
      await DB.query(`
        UPDATE prices
        SET ${assignments.join(', ')}
        WHERE time = FROM_UNIXTIME(?)`,
        [...currencies.map(currency => prices[currency]), time]
      );
    } catch (e) {
      logger.err(`Cannot update prices in db. Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /** @asyncUnsafe */
  public async $getServicesRevision(): Promise<number> {
    const [rows]: any[] = await DB.query(`SELECT number FROM state WHERE name = 'fiat_prices_revision'`);
    return rows[0]?.number ?? 0;
  }

  /** @asyncUnsafe */
  public async $setServicesRevision(revision: number): Promise<void> {
    await DB.query(`
      INSERT INTO state(name, number) VALUES ('fiat_prices_revision', ?)
      ON DUPLICATE KEY UPDATE number = VALUES(number)`,
      [revision]
    );
  }

  /** @asyncUnsafe */
  public async $saveServicesPrices(prices: { [field: string]: number }[]): Promise<void> {
    const currencies = MAIN_CURRENCIES.concat(ADDITIONAL_CURRENCIES);
    const rowPlaceholders = `(FROM_UNIXTIME(?)${', ?'.repeat(currencies.length)})`;
    await DB.query(`
      INSERT INTO prices(time, ${currencies.join(', ')})
      VALUES ${prices.map(() => rowPlaceholders).join(', ')}
      ON DUPLICATE KEY UPDATE ${currencies.map(currency => `${currency} = VALUES(${currency})`).join(', ')}`,
      prices.flatMap(price => [price.time, ...currencies.map(currency => price[currency])])
    );
  }

  /**
   * Deletes the rows up to `newestTime` whose time is not in `times`, and all the block price
   * links, so that the indexer links every block again against the rows that are left
   * @asyncUnsafe
   */
  public async $deletePricesMissingFrom(times: number[], newestTime: number): Promise<number> {
    const [result]: any = await DB.query(`
      DELETE FROM prices
      WHERE time <= FROM_UNIXTIME(?) AND UNIX_TIMESTAMP(time) NOT IN (?)`,
      [newestTime, times]
    );
    await DB.query(`DELETE FROM blocks_prices`);
    return result.affectedRows;
  }

  /** @asyncUnsafe */
  public async $getLatestPriceId(): Promise<number | null> {
    const [oldestRow] = await DB.query(`
      SELECT id
      FROM prices
      ORDER BY time DESC
      LIMIT 1`
    );
    return oldestRow[0] ? oldestRow[0].id : null;
  }

  /** @asyncUnsafe */
  public async $getLatestPriceTime(): Promise<number> {
    const [oldestRow] = await DB.query(`
      SELECT UNIX_TIMESTAMP(time) AS time
      FROM prices
      ORDER BY time DESC
      LIMIT 1`
    );
    return oldestRow[0] ? oldestRow[0].time : 0;
  }

  /** @asyncUnsafe */
  public async $getPricesTimes(): Promise<Set<number>> {
    const [times] = await DB.query(`
      SELECT UNIX_TIMESTAMP(time) AS time
      FROM prices
      WHERE USD != -1
      ORDER BY time
    `);
    if (!Array.isArray(times)) {
      return new Set();
    }
    return new Set(times.map(time => time.time));
  }

  /** @asyncUnsafe */
  public async $getMainCurrencyPrices(): Promise<Map<number, { [currency: string]: number }>> {
    const [rows] = await DB.query(`
      SELECT UNIX_TIMESTAMP(time) AS time, USD, EUR, GBP, CAD, CHF, AUD, JPY
      FROM prices
      WHERE USD != -1
    `);
    const prices = new Map<number, { [currency: string]: number }>();
    if (!Array.isArray(rows)) {
      return prices;
    }
    for (const row of rows as { [field: string]: number }[]) {
      prices.set(row.time, row);
    }
    return prices;
  }

  /** @asyncUnsafe */
  public async $getPricesTimesWithMissingFields(): Promise<{time: number, USD: number, eur_missing: boolean, gbp_missing: boolean, cad_missing: boolean, chf_missing: boolean, aud_missing: boolean, jpy_missing: boolean}[]> {
    const [times] = await DB.query(`
      SELECT UNIX_TIMESTAMP(time) AS time, 
             USD, 
             CASE WHEN EUR = -1 THEN TRUE ELSE FALSE END AS eur_missing,
             CASE WHEN GBP = -1 THEN TRUE ELSE FALSE END AS gbp_missing,
             CASE WHEN CAD = -1 THEN TRUE ELSE FALSE END AS cad_missing,
             CASE WHEN CHF = -1 THEN TRUE ELSE FALSE END AS chf_missing,
             CASE WHEN AUD = -1 THEN TRUE ELSE FALSE END AS aud_missing,
             CASE WHEN JPY = -1 THEN TRUE ELSE FALSE END AS jpy_missing
      FROM prices
      WHERE USD != -1 
      AND -1 IN (EUR, GBP, CAD, CHF, AUD, JPY, BGN, BRL, CNY, CZK, DKK, HKD, HRK, HUF, IDR, ILS, INR, ISK, KRW, 
                 MXN, MYR, NOK, NZD, PHP, PLN, RON, RUB, SEK, SGD, THB, TRY, ZAR)
      ORDER BY time DESC
    `);
    if (!Array.isArray(times)) {
      return [];
    }
    return times as {time: number, USD: number, eur_missing: boolean, gbp_missing: boolean, cad_missing: boolean, chf_missing: boolean, aud_missing: boolean, jpy_missing: boolean}[];
  }

  /** @asyncUnsafe */
  public async $getPricesTimesAndId(): Promise<{time: number, id: number, USD: number}[]> {
    const [times] = await DB.query(`
      SELECT
        UNIX_TIMESTAMP(time) AS time,
        id,
        USD
      FROM prices
      WHERE USD >= 0
      ORDER BY time
    `);
    return times as {time: number, id: number, USD: number}[];
  }

  /** @asyncUnsafe */
  public async $getLatestConversionRates(): Promise<ApiPrice> {
    const [rates] = await DB.query(`
      SELECT ${ApiPriceFields}
      FROM prices
      WHERE USD >= 0
      ORDER BY time DESC
      LIMIT 1`
    );

    if (!Array.isArray(rates) || rates.length === 0) {
      return priceUpdater.getEmptyPricesObj();
    }
    return rates[0] as ApiPrice;
  }

  /** @asyncSafe */
  public async $getNearestHistoricalPrice(timestamp: number | undefined, currency?: string): Promise<Conversion | null> {
    try {
      const [rates] = await DB.query(`
        SELECT ${ApiPriceFields}
        FROM prices
        WHERE UNIX_TIMESTAMP(time) <= ?
          AND USD >= 0
        ORDER BY time DESC
        LIMIT 1`,
        [timestamp]
      );
      if (!Array.isArray(rates)) {
        throw Error(`Cannot get single historical price from the database`);
      }

      const [latestPrices] = await DB.query(`
        SELECT ${ApiPriceFields}
        FROM prices
        WHERE USD >= 0
        ORDER BY time DESC
        LIMIT 1
      `);
      if (!Array.isArray(latestPrices)) {
        throw Error(`Cannot get single historical price from the database`);
      }

      // Compute fiat exchange rates
      let latestPrice = latestPrices[0] as ApiPrice;
      if (!latestPrice || latestPrice.USD === -1) {
        latestPrice = priceUpdater.getEmptyPricesObj();
      }

      const computeFx = (usd: number, other: number): number => usd <= 0.05 ? 0 : Math.round(Math.max(other, 0) / usd * 100) / 100;

      const exchangeRates: ExchangeRates = config.FIAT_PRICE.API_KEY ?
        {
          USDEUR: computeFx(latestPrice.USD, latestPrice.EUR),
          USDGBP: computeFx(latestPrice.USD, latestPrice.GBP),
          USDCAD: computeFx(latestPrice.USD, latestPrice.CAD),
          USDCHF: computeFx(latestPrice.USD, latestPrice.CHF),
          USDAUD: computeFx(latestPrice.USD, latestPrice.AUD),
          USDJPY: computeFx(latestPrice.USD, latestPrice.JPY),
          USDBGN: computeFx(latestPrice.USD, latestPrice.BGN),
          USDBRL: computeFx(latestPrice.USD, latestPrice.BRL),
          USDCNY: computeFx(latestPrice.USD, latestPrice.CNY),
          USDCZK: computeFx(latestPrice.USD, latestPrice.CZK),
          USDDKK: computeFx(latestPrice.USD, latestPrice.DKK),
          USDHKD: computeFx(latestPrice.USD, latestPrice.HKD),
          USDHRK: computeFx(latestPrice.USD, latestPrice.HRK),
          USDHUF: computeFx(latestPrice.USD, latestPrice.HUF),
          USDIDR: computeFx(latestPrice.USD, latestPrice.IDR),
          USDILS: computeFx(latestPrice.USD, latestPrice.ILS),
          USDINR: computeFx(latestPrice.USD, latestPrice.INR),
          USDISK: computeFx(latestPrice.USD, latestPrice.ISK),
          USDKRW: computeFx(latestPrice.USD, latestPrice.KRW),
          USDMXN: computeFx(latestPrice.USD, latestPrice.MXN),
          USDMYR: computeFx(latestPrice.USD, latestPrice.MYR),
          USDNOK: computeFx(latestPrice.USD, latestPrice.NOK),
          USDNZD: computeFx(latestPrice.USD, latestPrice.NZD),
          USDPHP: computeFx(latestPrice.USD, latestPrice.PHP),
          USDPLN: computeFx(latestPrice.USD, latestPrice.PLN),
          USDRON: computeFx(latestPrice.USD, latestPrice.RON),
          USDRUB: computeFx(latestPrice.USD, latestPrice.RUB),
          USDSEK: computeFx(latestPrice.USD, latestPrice.SEK),
          USDSGD: computeFx(latestPrice.USD, latestPrice.SGD),
          USDTHB: computeFx(latestPrice.USD, latestPrice.THB),
          USDTRY: computeFx(latestPrice.USD, latestPrice.TRY),
          USDZAR: computeFx(latestPrice.USD, latestPrice.ZAR),
        } : {
          USDEUR: computeFx(latestPrice.USD, latestPrice.EUR),
          USDGBP: computeFx(latestPrice.USD, latestPrice.GBP),
          USDCAD: computeFx(latestPrice.USD, latestPrice.CAD),
          USDCHF: computeFx(latestPrice.USD, latestPrice.CHF),
          USDAUD: computeFx(latestPrice.USD, latestPrice.AUD),
          USDJPY: computeFx(latestPrice.USD, latestPrice.JPY),
      };

      if (currency) {
        if (!latestPrice[currency]) {
          return null;
        }
        const filteredRates = rates.map((rate: any) => {
          return {
            time: rate.time,
            [currency]: rate[currency],
            ['USD']: rate['USD']
          };
        });
        if (filteredRates.length === 0) { // No price data before 2010-07-19: add a fake entry
          filteredRates.push({
            time: 1279497600,
            [currency]: 0,
            ['USD']: 0
          });
        }
        return {
          prices: filteredRates as ApiPrice[],
          exchangeRates: exchangeRates
        };
      }

      return {
        prices: rates as ApiPrice[],
        exchangeRates: exchangeRates
      };
    } catch (e) {
      logger.err(`Cannot fetch single historical prices from the db. Reason ${e instanceof Error ? e.message : e}`);
      return null;
    }
  }

  /** @asyncSafe */
  public async $getHistoricalPrices(currency?: string): Promise<Conversion | null> {
    try {
      const [rates] = await DB.query(`
        SELECT ${ApiPriceFields}
        FROM prices
        WHERE USD >= 0
        ORDER BY time DESC
      `);
      if (!Array.isArray(rates)) {
        throw Error(`Cannot get average historical price from the database`);
      }

      // Compute fiat exchange rates
      let latestPrice = rates[0] as ApiPrice;
      if (latestPrice.USD === -1) {
        latestPrice = priceUpdater.getEmptyPricesObj();
      }

      const computeFx = (usd: number, other: number): number =>
        usd <= 0 ? 0 : Math.round(Math.max(other, 0) / usd * 100) / 100;

      const exchangeRates: ExchangeRates = config.FIAT_PRICE.API_KEY ?
        {
          USDEUR: computeFx(latestPrice.USD, latestPrice.EUR),
          USDGBP: computeFx(latestPrice.USD, latestPrice.GBP),
          USDCAD: computeFx(latestPrice.USD, latestPrice.CAD),
          USDCHF: computeFx(latestPrice.USD, latestPrice.CHF),
          USDAUD: computeFx(latestPrice.USD, latestPrice.AUD),
          USDJPY: computeFx(latestPrice.USD, latestPrice.JPY),
          USDBGN: computeFx(latestPrice.USD, latestPrice.BGN),
          USDBRL: computeFx(latestPrice.USD, latestPrice.BRL),
          USDCNY: computeFx(latestPrice.USD, latestPrice.CNY),
          USDCZK: computeFx(latestPrice.USD, latestPrice.CZK),
          USDDKK: computeFx(latestPrice.USD, latestPrice.DKK),
          USDHKD: computeFx(latestPrice.USD, latestPrice.HKD),
          USDHRK: computeFx(latestPrice.USD, latestPrice.HRK),
          USDHUF: computeFx(latestPrice.USD, latestPrice.HUF),
          USDIDR: computeFx(latestPrice.USD, latestPrice.IDR),
          USDILS: computeFx(latestPrice.USD, latestPrice.ILS),
          USDINR: computeFx(latestPrice.USD, latestPrice.INR),
          USDISK: computeFx(latestPrice.USD, latestPrice.ISK),
          USDKRW: computeFx(latestPrice.USD, latestPrice.KRW),
          USDMXN: computeFx(latestPrice.USD, latestPrice.MXN),
          USDMYR: computeFx(latestPrice.USD, latestPrice.MYR),
          USDNOK: computeFx(latestPrice.USD, latestPrice.NOK),
          USDNZD: computeFx(latestPrice.USD, latestPrice.NZD),
          USDPHP: computeFx(latestPrice.USD, latestPrice.PHP),
          USDPLN: computeFx(latestPrice.USD, latestPrice.PLN),
          USDRON: computeFx(latestPrice.USD, latestPrice.RON),
          USDRUB: computeFx(latestPrice.USD, latestPrice.RUB),
          USDSEK: computeFx(latestPrice.USD, latestPrice.SEK),
          USDSGD: computeFx(latestPrice.USD, latestPrice.SGD),
          USDTHB: computeFx(latestPrice.USD, latestPrice.THB),
          USDTRY: computeFx(latestPrice.USD, latestPrice.TRY),
          USDZAR: computeFx(latestPrice.USD, latestPrice.ZAR),
        } : {
          USDEUR: computeFx(latestPrice.USD, latestPrice.EUR),
          USDGBP: computeFx(latestPrice.USD, latestPrice.GBP),
          USDCAD: computeFx(latestPrice.USD, latestPrice.CAD),
          USDCHF: computeFx(latestPrice.USD, latestPrice.CHF),
          USDAUD: computeFx(latestPrice.USD, latestPrice.AUD),
          USDJPY: computeFx(latestPrice.USD, latestPrice.JPY),
      };

      if (currency) {
        if (!latestPrice[currency]) {
          return null;
        }
        const filteredRates = rates.map((rate: any) => {
          return {
            time: rate.time,
            [currency]: rate[currency],
            ['USD']: rate['USD']
          };
        });
        return {
          prices: filteredRates as ApiPrice[],
          exchangeRates: exchangeRates
        };
      }

      return {
        prices: rates as ApiPrice[],
        exchangeRates: exchangeRates
      };
    } catch (e) {
      logger.err(`Cannot fetch historical prices from the db. Reason ${e instanceof Error ? e.message : e}`);
      return null;
    }
  }
}

export default new PricesRepository();

