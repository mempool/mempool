import pricesRoutes from '../../api/prices/prices.routes';
import config from '../../config';
import PricesRepository from '../../repositories/PricesRepository';
import mempoolServicesApi from '../../tasks/price-feeds/mempool-services-api';
import priceUpdater, { getPriceFromUsd } from '../../tasks/price-updater';
import { query } from '../../utils/axios-query';

jest.mock('../../utils/axios-query', () => ({ query: jest.fn() }));
jest.mock('../../repositories/PricesRepository', () => ({
  __esModule: true,
  MAX_PRICES: { USD: 100000000, EUR: 100000000, GBP: 100000000, CAD: 100000000, CHF: 100000000, AUD: 100000000, JPY: 10000000000, BGN: 1000000000, BRL: 1000000000 },
  MAIN_CURRENCIES: ['USD', 'EUR', 'GBP', 'CAD', 'CHF', 'AUD', 'JPY'],
  ADDITIONAL_CURRENCIES: ['BGN', 'BRL'],
  hasAdditionalCurrencies: true,
  default: {
    $getServicesRevision: jest.fn(),
    $setServicesRevision: jest.fn(),
    $saveServicesPrices: jest.fn(),
    $deleteAllPrices: jest.fn().mockResolvedValue(3),
    $getLatestPriceTime: jest.fn().mockResolvedValue(0),
    $savePrices: jest.fn(),
    $getNearestHistoricalPrice: jest.fn(),
    $getHistoricalPrices: jest.fn(),
  },
}));

const DAY = 1796774400;
const HOUR = DAY + 7200;
const mockQuery = query as jest.Mock;
const storedRevision = PricesRepository.$getServicesRevision as jest.Mock;

function servicesPrice(time: number, values: { [currency: string]: number | null } = {}): { [field: string]: number | null } {
  return { time, rates_time: DAY, USD: 50000, EUR: 46000, GBP: 39000, CAD: 70000, CHF: 44000, AUD: 76000, JPY: 7500000, ...values };
}

function servicesPage(revision: number, more: boolean, prices: { [field: string]: number | null }[]): object {
  return { revision, more, prices, rates: [{ time: DAY, BGN: 1.833307, BRL: null }] };
}

function getRoutePaths(): string[] {
  const app = { get: jest.fn().mockReturnThis() };
  pricesRoutes.initRoutes(app as any);
  return app.get.mock.calls.map(call => call[0]);
}

function getHistoricalRoute(reqQuery: { [key: string]: string }): { route: (req: any, res: any) => Promise<void>, req: any, res: any } {
  const app = { get: jest.fn().mockReturnThis() };
  pricesRoutes.initRoutes(app as any);
  const found = app.get.mock.calls.find(call => call[0] === config.MEMPOOL.API_URL_PREFIX + 'historical-price');
  const res = { status: jest.fn().mockReturnThis(), send: jest.fn(), json: jest.fn(), header: jest.fn(), setHeader: jest.fn() };
  return { route: found[1], res, req: { query: reqQuery, accepts: () => true } };
}

beforeEach(() => {
  jest.clearAllMocks();
  config.MEMPOOL_SERVICES.FIAT_PRICES = true;
  config.DATABASE.ENABLED = true;
  (priceUpdater as any).lastServicesSync = 0;
  (mempoolServicesApi as any).historyCopied = false;
});

afterAll(() => {
  config.MEMPOOL_SERVICES.FIAT_PRICES = false;
});

describe('Copy of the fiat prices from Mempool Services', () => {
  test('pages until there is no more, and saves the revision after each page', async () => {
    storedRevision.mockResolvedValue(5);
    mockQuery
      .mockResolvedValueOnce(servicesPage(7, true, [servicesPrice(HOUR)]))
      .mockResolvedValueOnce(servicesPage(9, false, [servicesPrice(HOUR + 3600)]));

    expect(await mempoolServicesApi.$syncPrices()).toBe(true);

    expect(mockQuery.mock.calls.map(call => call[0])).toEqual([
      `${config.MEMPOOL_SERVICES.API}/fiat-prices/since/5`,
      `${config.MEMPOOL_SERVICES.API}/fiat-prices/since/7`,
    ]);
    expect((PricesRepository.$setServicesRevision as jest.Mock).mock.calls).toEqual([[7], [9]]);
    expect(PricesRepository.$deleteAllPrices).not.toHaveBeenCalled();
  });

  test('stores -1 for an empty value and takes the other currencies from USD and the rates of the day, rounded to two decimals', async () => {
    storedRevision.mockResolvedValue(5);
    mockQuery.mockResolvedValueOnce(servicesPage(6, false, [
      servicesPrice(HOUR, { USD: 48698.37, JPY: null }),
      servicesPrice(HOUR + 3600, { rates_time: null }),
    ]));

    await mempoolServicesApi.$syncPrices();

    expect((PricesRepository.$saveServicesPrices as jest.Mock).mock.calls[0][0]).toEqual([
      { time: HOUR, USD: 48698.37, EUR: 46000, GBP: 39000, CAD: 70000, CHF: 44000, AUD: 76000, JPY: -1, BGN: 89279.06, BRL: -1 },
      { time: HOUR + 3600, USD: 50000, EUR: 46000, GBP: 39000, CAD: 70000, CHF: 44000, AUD: 76000, JPY: 7500000, BGN: -1, BRL: -1 },
    ]);
  });

  test('deletes the local history once, before saving the first page of a copy from the start', async () => {
    storedRevision.mockResolvedValue(0);
    mockQuery
      .mockResolvedValueOnce(servicesPage(2, true, [servicesPrice(HOUR)]))
      .mockResolvedValueOnce(servicesPage(4, false, [servicesPrice(HOUR + 3600)]));

    expect(await mempoolServicesApi.$syncPrices()).toBe(true);

    expect(PricesRepository.$deleteAllPrices).toHaveBeenCalledTimes(1);
    expect((PricesRepository.$deleteAllPrices as jest.Mock).mock.invocationCallOrder[0])
      .toBeLessThan((PricesRepository.$saveServicesPrices as jest.Mock).mock.invocationCallOrder[0]);
    expect((PricesRepository.$setServicesRevision as jest.Mock).mock.calls).toEqual([[4]]);
  });

  test('stores no revision when a copy from the start fails before its last page, so the next copy starts over', async () => {
    storedRevision.mockResolvedValue(0);
    mockQuery
      .mockResolvedValueOnce(servicesPage(2, true, [servicesPrice(HOUR)]))
      .mockRejectedValueOnce(new Error('503'));

    expect(await mempoolServicesApi.$syncPrices()).toBe(false);

    expect(PricesRepository.$setServicesRevision).not.toHaveBeenCalled();
  });

  test('stores the revision of a copy from the start that ends on a page without prices', async () => {
    storedRevision.mockResolvedValue(0);
    mockQuery
      .mockResolvedValueOnce(servicesPage(2, true, [servicesPrice(HOUR)]))
      .mockResolvedValueOnce(servicesPage(2, false, []));

    expect(await mempoolServicesApi.$syncPrices()).toBe(true);

    expect((PricesRepository.$setServicesRevision as jest.Mock).mock.calls).toEqual([[2]]);
  });

  test('asks for the stored revision until the history is copied, then remembers it', async () => {
    storedRevision.mockResolvedValueOnce(0).mockResolvedValueOnce(4);

    expect(await mempoolServicesApi.$isHistoryCopied()).toBe(false);
    expect(await mempoolServicesApi.$isHistoryCopied()).toBe(true);
    expect(await mempoolServicesApi.$isHistoryCopied()).toBe(true);

    expect(storedRevision).toHaveBeenCalledTimes(2);
  });

  test('answers 503 without cache headers on historical-price until the first copy is complete', async () => {
    storedRevision.mockResolvedValue(0);
    const { route, req, res } = getHistoricalRoute({ timestamp: `${HOUR}` });

    await route(req, res);

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.header).not.toHaveBeenCalled();
    expect(PricesRepository.$getNearestHistoricalPrice).not.toHaveBeenCalled();
  });

  test('saves nothing when there is nothing new', async () => {
    storedRevision.mockResolvedValue(9);
    mockQuery.mockResolvedValueOnce(servicesPage(9, false, []));

    expect(await mempoolServicesApi.$syncPrices()).toBe(true);

    expect(PricesRepository.$saveServicesPrices).not.toHaveBeenCalled();
    expect(PricesRepository.$setServicesRevision).not.toHaveBeenCalled();
  });

  test('keeps the revision of the pages already copied when a later page fails, and says the history is not whole', async () => {
    storedRevision.mockResolvedValue(5);
    mockQuery
      .mockResolvedValueOnce(servicesPage(7, true, [servicesPrice(HOUR)]))
      .mockRejectedValueOnce(new Error('503'));

    expect(await mempoolServicesApi.$syncPrices()).toBe(false);

    expect((PricesRepository.$setServicesRevision as jest.Mock).mock.calls).toEqual([[7]]);
    expect(PricesRepository.$deleteAllPrices).not.toHaveBeenCalled();
  });

  test('rejects an answer whose revision goes backwards', async () => {
    storedRevision.mockResolvedValue(5);
    mockQuery.mockResolvedValueOnce(servicesPage(4, false, [servicesPrice(HOUR)]));

    expect(await mempoolServicesApi.$syncPrices()).toBe(false);

    expect(PricesRepository.$saveServicesPrices).not.toHaveBeenCalled();
    expect(PricesRepository.$setServicesRevision).not.toHaveBeenCalled();
  });
});

describe('Copy of the fiat prices from Mempool Services, edge cases', () => {
  test('stops paging when more is true but the revision does not advance', async () => {
    storedRevision.mockResolvedValue(5);
    mockQuery.mockResolvedValue(servicesPage(5, true, []));

    expect(await mempoolServicesApi.$syncPrices()).toBe(true);

    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(PricesRepository.$setServicesRevision).not.toHaveBeenCalled();
  });

  test('rejects a page without a prices array', async () => {
    storedRevision.mockResolvedValue(5);
    mockQuery.mockResolvedValueOnce({ revision: 6, more: false, rates: [] });

    expect(await mempoolServicesApi.$syncPrices()).toBe(false);

    expect(PricesRepository.$saveServicesPrices).not.toHaveBeenCalled();
    expect(PricesRepository.$setServicesRevision).not.toHaveBeenCalled();
  });

  test('rejects a page whose revision is not an integer', async () => {
    storedRevision.mockResolvedValue(5);
    mockQuery.mockResolvedValueOnce(servicesPage(5.5, false, [servicesPrice(HOUR)]));

    expect(await mempoolServicesApi.$syncPrices()).toBe(false);

    expect(PricesRepository.$saveServicesPrices).not.toHaveBeenCalled();
  });

  test('does not delete anything when a copy from the start returns no rows', async () => {
    storedRevision.mockResolvedValue(0);
    mockQuery.mockResolvedValueOnce(servicesPage(0, false, []));

    expect(await mempoolServicesApi.$syncPrices()).toBe(false);

    expect(PricesRepository.$deleteAllPrices).not.toHaveBeenCalled();
    expect(PricesRepository.$setServicesRevision).not.toHaveBeenCalled();
  });

  test('gives up after 200 pages, keeping the revision it reached', async () => {
    storedRevision.mockResolvedValue(5);
    let revision = 5;
    mockQuery.mockImplementation(async () => servicesPage(++revision, true, [servicesPrice(HOUR)]));

    expect(await mempoolServicesApi.$syncPrices()).toBe(false);

    expect(mockQuery).toHaveBeenCalledTimes(200);
    expect(PricesRepository.$setServicesRevision).toHaveBeenLastCalledWith(205);
  });

  test('gives up after 200 pages of a copy from the start without storing a revision', async () => {
    storedRevision.mockResolvedValue(0);
    let revision = 0;
    mockQuery.mockImplementation(async () => servicesPage(++revision, true, [servicesPrice(HOUR)]));

    expect(await mempoolServicesApi.$syncPrices()).toBe(false);

    expect(mockQuery).toHaveBeenCalledTimes(200);
    expect(PricesRepository.$setServicesRevision).not.toHaveBeenCalled();
  });

  test('does not delete the local history for prices that come without a newer revision', async () => {
    storedRevision.mockResolvedValue(0);
    mockQuery.mockResolvedValueOnce(servicesPage(0, false, [servicesPrice(HOUR)]));

    expect(await mempoolServicesApi.$syncPrices()).toBe(false);

    expect(PricesRepository.$deleteAllPrices).not.toHaveBeenCalled();
    expect(PricesRepository.$saveServicesPrices).not.toHaveBeenCalled();
  });

  test('rejects a newer revision that comes without prices, so a copy from the start cannot skip the delete', async () => {
    storedRevision.mockResolvedValue(0);
    mockQuery.mockResolvedValueOnce(servicesPage(2, true, []));

    expect(await mempoolServicesApi.$syncPrices()).toBe(false);

    expect(PricesRepository.$setServicesRevision).not.toHaveBeenCalled();
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['in the future', Math.floor(Date.now() / 1000) + 7200],
    ['before 2009', 0],
    ['not a whole number', HOUR + 0.5],
    ['not a number', '1796781600'],
  ])('saves nothing of a page with a time %s', async (_name, time) => {
    storedRevision.mockResolvedValue(5);
    mockQuery.mockResolvedValueOnce(servicesPage(6, false, [servicesPrice(HOUR), servicesPrice(time as number)]));

    expect(await mempoolServicesApi.$syncPrices()).toBe(false);

    expect(PricesRepository.$saveServicesPrices).not.toHaveBeenCalled();
    expect(PricesRepository.$setServicesRevision).not.toHaveBeenCalled();
  });

  test('stores -1 for a value that is not a positive number within the limit, and takes nothing from a USD like that', async () => {
    storedRevision.mockResolvedValue(5);
    mockQuery.mockResolvedValueOnce(servicesPage(6, false, [
      servicesPrice(HOUR, { EUR: 'abc' as unknown as number, GBP: -5, CAD: 0, CHF: 100000001, AUD: NaN }),
      { time: HOUR + 3600, rates_time: DAY, EUR: 46000 },
    ]));

    await mempoolServicesApi.$syncPrices();

    expect((PricesRepository.$saveServicesPrices as jest.Mock).mock.calls[0][0]).toEqual([
      { time: HOUR, USD: 50000, EUR: -1, GBP: -1, CAD: -1, CHF: -1, AUD: -1, JPY: 7500000, BGN: 91665.35, BRL: -1 },
      { time: HOUR + 3600, USD: -1, EUR: 46000, GBP: -1, CAD: -1, CHF: -1, AUD: -1, JPY: -1, BGN: -1, BRL: -1 },
    ]);
  });

  test('returns false when the stored revision cannot be read', async () => {
    storedRevision.mockRejectedValue(new Error('db down'));

    expect(await mempoolServicesApi.$syncPrices()).toBe(false);

    expect(mockQuery).not.toHaveBeenCalled();
  });
});

describe('Latest fiat prices from Mempool Services', () => {
  test('rounds the prices to whole numbers, keeps the rates as sent, and uses -1 for every missing or invalid value', async () => {
    mockQuery.mockResolvedValueOnce({ time: HOUR, rates_time: DAY, USD: 48698.5, EUR: 44777.4, GBP: 0, CAD: -5, CHF: '44000', AUD: null, JPY: Infinity, rates: { BGN: 1.833307, BRL: Infinity } });

    expect(await mempoolServicesApi.$fetchLatestPrices()).toEqual({
      prices: { USD: 48699, EUR: 44777, GBP: -1, CAD: -1, CHF: -1, AUD: -1, JPY: -1 },
      rates: { BGN: 1.833307, BRL: -1 },
    });
    expect(mockQuery).toHaveBeenCalledWith(`${config.MEMPOOL_SERVICES.API}/fiat-prices/latest`, true);
  });

  test('uses -1 for every rate when the answer has no rates', async () => {
    mockQuery.mockResolvedValueOnce({ time: HOUR, USD: 48698.5 });

    expect(await mempoolServicesApi.$fetchLatestPrices()).toMatchObject({ rates: { BGN: -1, BRL: -1 } });
  });

  test.each([
    ['USD is missing', { time: HOUR, EUR: 46000 }],
    ['USD is zero', { time: HOUR, USD: 0, EUR: 46000 }],
    ['USD is negative', { time: HOUR, USD: -1 }],
    ['USD is not numeric', { time: HOUR, USD: 'abc' }],
    ['USD is null', { time: HOUR, USD: null }],
    ['USD is over the limit', { time: HOUR, USD: 100000001 }],
    ['USD is not finite', { time: HOUR, USD: Infinity }],
  ])('throws when %s', async (_name, latest) => {
    mockQuery.mockResolvedValueOnce(latest);

    await expect(mempoolServicesApi.$fetchLatestPrices()).rejects.toThrow('The latest price has no valid USD value');
  });
});

describe('Price updater with the fiat prices of Mempool Services', () => {
  test('does not copy the history when the database is disabled', async () => {
    config.DATABASE.ENABLED = false;
    (priceUpdater as any).cyclePosition = 0;
    mockQuery.mockResolvedValue({ time: HOUR, USD: 48698 });
    const sync = jest.spyOn(mempoolServicesApi, '$syncPrices').mockResolvedValue(true);

    await priceUpdater.$run();

    expect(sync).not.toHaveBeenCalled();
    expect(PricesRepository.$savePrices).not.toHaveBeenCalled();
    expect(priceUpdater.getLatestPrices()).toMatchObject({ USD: 48698 });
    sync.mockRestore();
  });

  test('still runs the local backfill and never asks Mempool Services when the setting is off', async () => {
    config.MEMPOOL_SERVICES.FIAT_PRICES = false;
    priceUpdater.historyInserted = false;
    jest.spyOn(priceUpdater as any, '$updatePrice').mockResolvedValue(undefined);
    const localBackfill = jest.spyOn(priceUpdater as any, '$insertHistoricalPrices').mockResolvedValue(undefined);
    const sync = jest.spyOn(mempoolServicesApi, '$syncPrices');

    await priceUpdater.$run();

    expect(localBackfill).toHaveBeenCalledTimes(1);
    expect(sync).not.toHaveBeenCalled();
    expect(mockQuery).not.toHaveBeenCalled();
    sync.mockRestore();
    (priceUpdater as any).$updatePrice.mockRestore();
  });

  test('copies the history once per update period, also after a failed copy', async () => {
    jest.spyOn(priceUpdater as any, '$updatePrice').mockResolvedValue(undefined);
    const sync = jest.spyOn(mempoolServicesApi, '$syncPrices').mockResolvedValue(false);

    await priceUpdater.$run();
    await priceUpdater.$run();
    (priceUpdater as any).lastServicesSync -= (priceUpdater as any).timeBetweenUpdatesMs;
    await priceUpdater.$run();

    expect(sync).toHaveBeenCalledTimes(2);
    sync.mockRestore();
    (priceUpdater as any).$updatePrice.mockRestore();
  });

  test('does not save the current hour itself, the copy brings it', async () => {
    (priceUpdater as any).cyclePosition = 0;
    mockQuery.mockResolvedValue({ time: HOUR, USD: 48698 });
    const sync = jest.spyOn(mempoolServicesApi, '$syncPrices').mockResolvedValue(true);

    await priceUpdater.$run();

    expect(PricesRepository.$savePrices).not.toHaveBeenCalled();
    sync.mockRestore();
  });

  test('takes the latest prices and rates from Mempool Services, computes the other currencies, and copies the history instead of the local backfill', async () => {
    storedRevision.mockResolvedValue(9);
    mockQuery.mockImplementation(async (url: string) => url.endsWith('/latest')
      ? { time: HOUR, USD: 48698.37, EUR: 44777.7, GBP: null, rates: { BGN: 1.8, BRL: null } }
      : servicesPage(9, false, []));
    const localBackfill = jest.spyOn(priceUpdater as any, '$insertHistoricalPrices');

    await priceUpdater.$run();

    expect(priceUpdater.getLatestPrices()).toMatchObject({ USD: 48698, EUR: 44778, BGN: 87656 });
    expect((priceUpdater as any).latestPrices.GBP).toBe(-1);
    expect(priceUpdater.historyInserted).toBe(true);
    expect(localBackfill).not.toHaveBeenCalled();
  });

  test('falls back to the exchanges when Mempool Services has no latest price', async () => {
    mockQuery.mockRejectedValue(new Error('503'));
    (priceUpdater as any).cyclePosition = 0;
    const fromFeeds = jest.spyOn(priceUpdater as any, '$setLatestPricesFromFeeds').mockResolvedValue(undefined);

    await (priceUpdater as any).$updatePrice();

    expect(fromFeeds).toHaveBeenCalledTimes(1);
    fromFeeds.mockRestore();
  });

  test('in the fallback computes the other currencies from the last rates of Mempool Services', async () => {
    mockQuery.mockResolvedValueOnce({ time: HOUR, USD: 50000, rates: { BGN: 2, BRL: null } });
    (priceUpdater as any).cyclePosition = 0;
    await (priceUpdater as any).$updatePrice();

    mockQuery.mockRejectedValue(new Error('503'));
    (priceUpdater as any).cyclePosition = 0;
    const fromFeeds = jest.spyOn(priceUpdater as any, '$setLatestPricesFromFeeds').mockImplementation(async () => {
      (priceUpdater as any).setLatestPrice('USD', 60000);
    });

    await (priceUpdater as any).$updatePrice();

    expect(priceUpdater.getLatestPrices()).toMatchObject({ USD: 60000, BGN: 120000 });
    fromFeeds.mockRestore();
  });

  test('does not ask Mempool Services when the setting is off', async () => {
    config.MEMPOOL_SERVICES.FIAT_PRICES = false;
    (priceUpdater as any).cyclePosition = 0;
    const fromFeeds = jest.spyOn(priceUpdater as any, '$setLatestPricesFromFeeds').mockResolvedValue(undefined);

    await (priceUpdater as any).$updatePrice();

    expect(mockQuery).not.toHaveBeenCalled();
    expect(fromFeeds).toHaveBeenCalledTimes(1);
  });
});

describe('getPriceFromUsd', () => {
  test.each([
    ['usd is zero', 0, 1.5],
    ['usd is negative', -5, 1.5],
    ['usd is NaN', NaN, 1.5],
    ['rate is zero', 50000, 0],
    ['rate is -1', 50000, -1],
    ['rate is NaN', 50000, NaN],
    ['rate is undefined', 50000, undefined as unknown as number],
    ['the product equals the limit', 1000000000 / 2, 2],
    ['the product is above the limit', 600000000, 2],
  ])('returns -1 when %s', (_name, usd, rate) => {
    expect(getPriceFromUsd(usd, rate, 'BGN', 0)).toBe(-1);
  });

  test('returns -1 for a currency without a limit', () => {
    expect(getPriceFromUsd(50000, 2, 'XXX', 0)).toBe(-1);
  });

  test('rounds to the given decimals', () => {
    expect(getPriceFromUsd(48698.37, 1.833307, 'BGN', 0)).toBe(89279);
    expect(getPriceFromUsd(48698.37, 1.833307, 'BGN', 2)).toBe(89279.06);
  });

  test('accepts a product just under the limit', () => {
    expect(getPriceFromUsd(499999999, 2, 'BGN', 0)).toBe(999999998);
  });
});

describe('Copy of the fiat prices from Mempool Services, save failures', () => {
  test('keeps the revision of page 1 and returns false when saving page 2 fails', async () => {
    storedRevision.mockResolvedValue(5);
    (PricesRepository.$saveServicesPrices as jest.Mock)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('db down'));
    mockQuery
      .mockResolvedValueOnce(servicesPage(7, true, [servicesPrice(HOUR)]))
      .mockResolvedValueOnce(servicesPage(9, false, [servicesPrice(HOUR + 3600)]));

    expect(await mempoolServicesApi.$syncPrices()).toBe(false);

    expect((PricesRepository.$setServicesRevision as jest.Mock).mock.calls).toEqual([[7]]);
  });
});

describe('Price updater conversions with Mempool Services', () => {
  test('keeps the previous price of a currency whose rate is -1', async () => {
    (priceUpdater as any).cyclePosition = 0;
    mockQuery.mockResolvedValueOnce({ time: HOUR, USD: 50000, rates: { BGN: 2, BRL: 3 } });
    await (priceUpdater as any).$updatePrice();

    (priceUpdater as any).cyclePosition = 0;
    mockQuery.mockResolvedValueOnce({ time: HOUR, USD: 60000, rates: { BGN: null, BRL: 4 } });
    await (priceUpdater as any).$updatePrice();

    expect(priceUpdater.getLatestPrices()).toMatchObject({ USD: 60000, BGN: 100000, BRL: 240000 });
  });

  test('computes the derived currencies with FIAT_PRICE.API_KEY empty', async () => {
    const apiKey = config.FIAT_PRICE.API_KEY;
    config.FIAT_PRICE.API_KEY = '';
    (priceUpdater as any).cyclePosition = 0;
    mockQuery.mockResolvedValueOnce({ time: HOUR, USD: 50000, rates: { BGN: 1.5, BRL: 5 } });

    await (priceUpdater as any).$updatePrice();

    expect(priceUpdater.getLatestPrices()).toMatchObject({ USD: 50000, BGN: 75000, BRL: 250000 });
    config.FIAT_PRICE.API_KEY = apiKey;
  });
});

describe('Price updater without additional currencies', () => {
  test('leaves the additional currencies untouched when the repository does not provide them', async () => {
    const repositoryModule = require('../../repositories/PricesRepository');
    repositoryModule.hasAdditionalCurrencies = false;
    const before = { ...priceUpdater.getLatestPrices() };
    (priceUpdater as any).cyclePosition = 0;
    mockQuery.mockResolvedValueOnce({ time: HOUR, USD: 51234, rates: { BGN: 7, BRL: 9 } });

    await (priceUpdater as any).$updatePrice();
    repositoryModule.hasAdditionalCurrencies = true;

    const after = priceUpdater.getLatestPrices();
    expect(after.USD).toBe(51234);
    expect(after.BGN).toBe(before.BGN);
    expect(after.BRL).toBe(before.BRL);
  });
});

describe('GET historical-price', () => {
  test('is registered when the database is enabled', () => {
    expect(getRoutePaths()).toContain(config.MEMPOOL.API_URL_PREFIX + 'historical-price');
  });

  test('is not registered when the database is disabled', () => {
    config.DATABASE.ENABLED = false;

    expect(getRoutePaths()).not.toContain(config.MEMPOOL.API_URL_PREFIX + 'historical-price');
  });

  test.each([
    ['timestamp and currency', { timestamp: '1700000000', currency: 'EUR' }, '$getNearestHistoricalPrice', [1700000000, 'EUR']],
    ['timestamp only', { timestamp: '1700000000' }, '$getNearestHistoricalPrice', [1700000000]],
    ['currency only', { currency: 'EUR' }, '$getHistoricalPrices', ['EUR']],
    ['neither', {}, '$getHistoricalPrices', []],
    ['an invalid timestamp', { timestamp: 'abc' }, '$getHistoricalPrices', []],
  ])('queries by %s', async (_name, reqQuery, method, args) => {
    const { route, res, req } = getHistoricalRoute(reqQuery);
    (PricesRepository as any)[method].mockResolvedValueOnce({ prices: [] });

    await route(req, res);

    expect((PricesRepository as any)[method]).toHaveBeenCalledWith(...args);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith({ prices: [] });
  });

  test.each([
    ['the setting is off', false, 0],
    ['a copy was completed', true, 3],
  ])('answers normally with cache headers when %s', async (_name, enabled, revision) => {
    config.MEMPOOL_SERVICES.FIAT_PRICES = enabled;
    storedRevision.mockResolvedValue(revision);
    const { route, res, req } = getHistoricalRoute({ timestamp: `${HOUR}` });
    (PricesRepository.$getNearestHistoricalPrice as jest.Mock).mockResolvedValueOnce({ prices: [] });

    await route(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.header).toHaveBeenCalledWith('Cache-control', 'public');
  });

  test('answers 400 on a testnet', async () => {
    const network = config.MEMPOOL.NETWORK;
    config.MEMPOOL.NETWORK = 'testnet';
    const { route, res, req } = getHistoricalRoute({});

    await route(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(PricesRepository.$getHistoricalPrices).not.toHaveBeenCalled();
    config.MEMPOOL.NETWORK = network;
  });

  test('answers 500 when the repository throws', async () => {
    const { route, res, req } = getHistoricalRoute({});
    (PricesRepository.$getHistoricalPrices as jest.Mock).mockRejectedValueOnce(new Error('db down'));

    await route(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: 'Failed to get historical prices' });
  });
});
