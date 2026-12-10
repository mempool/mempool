import config from '../../config';
import PricesRepository from '../../repositories/PricesRepository';
import { query } from '../../replication/replicator';
import mempoolServicesApi from '../../tasks/price-feeds/mempool-services-api';
import priceUpdater from '../../tasks/price-updater';

jest.mock('../../replication/replicator', () => ({ query: jest.fn() }));
jest.mock('../../utils/axios-query', () => ({ query: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../../repositories/PricesRepository', () => ({
  __esModule: true,
  MAX_PRICES: { USD: 100000000, EUR: 100000000, GBP: 100000000, CAD: 100000000, CHF: 100000000, AUD: 100000000, JPY: 10000000000 },
  MAIN_CURRENCIES: ['USD', 'EUR', 'GBP', 'CAD', 'CHF', 'AUD', 'JPY'],
  ADDITIONAL_CURRENCIES: ['BGN', 'BRL'],
  default: {
    $getServicesRevision: jest.fn(),
    $setServicesRevision: jest.fn(),
    $saveServicesPrices: jest.fn(),
    $deletePricesMissingFrom: jest.fn().mockResolvedValue(3),
    $getLatestPriceTime: jest.fn().mockResolvedValue(0),
    $savePrices: jest.fn(),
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

beforeEach(() => {
  jest.clearAllMocks();
  config.MEMPOOL_SERVICES.FIAT_PRICES = true;
  config.DATABASE.ENABLED = true;
});

afterAll(() => {
  config.MEMPOOL_SERVICES.FIAT_PRICES = false;
});

describe('Copy of the fiat prices from Mempool Services', () => {
  test('pages until there is no more, and saves the revision once at the end', async () => {
    storedRevision.mockResolvedValue(5);
    mockQuery
      .mockResolvedValueOnce(servicesPage(7, true, [servicesPrice(HOUR)]))
      .mockResolvedValueOnce(servicesPage(9, false, [servicesPrice(HOUR + 3600)]));

    expect(await mempoolServicesApi.$syncPrices()).toBe(true);

    expect(mockQuery.mock.calls.map(call => call[0])).toEqual([
      `${config.MEMPOOL_SERVICES.API}/fiat-prices/since/5`,
      `${config.MEMPOOL_SERVICES.API}/fiat-prices/since/7`,
    ]);
    expect(PricesRepository.$setServicesRevision).toHaveBeenCalledTimes(1);
    expect(PricesRepository.$setServicesRevision).toHaveBeenCalledWith(9);
    expect(PricesRepository.$deletePricesMissingFrom).not.toHaveBeenCalled();
  });

  test('stores -1 for an empty value and takes the other currencies from USD and the rates of the day, rounded to two decimals', async () => {
    storedRevision.mockResolvedValue(5);
    mockQuery.mockResolvedValueOnce(servicesPage(6, false, [servicesPrice(HOUR, { USD: 48698.37, JPY: null }),servicesPrice(HOUR + 3600, { rates_time: null })]));

    await mempoolServicesApi.$syncPrices();

    expect((PricesRepository.$saveServicesPrices as jest.Mock).mock.calls[0][0]).toEqual([
      { time: HOUR, USD: 48698.37, EUR: 46000, GBP: 39000, CAD: 70000, CHF: 44000, AUD: 76000, JPY: -1, BGN: 89279.06, BRL: -1 },
      { time: HOUR + 3600, USD: 50000, EUR: 46000, GBP: 39000, CAD: 70000, CHF: 44000, AUD: 76000, JPY: 7500000, BGN: -1, BRL: -1 },
    ]);
  });

  test('deletes the local rows that Mempool Services does not have only on a copy from the start', async () => {
    storedRevision.mockResolvedValue(0);
    mockQuery.mockResolvedValueOnce(servicesPage(2, false, [servicesPrice(HOUR), servicesPrice(HOUR + 3600)]));

    expect(await mempoolServicesApi.$syncPrices()).toBe(true);

    expect(PricesRepository.$deletePricesMissingFrom).toHaveBeenCalledWith([HOUR, HOUR + 3600], HOUR + 3600);
    expect(PricesRepository.$setServicesRevision).toHaveBeenCalledWith(2);
  });

  test('saves nothing when there is nothing new', async () => {
    storedRevision.mockResolvedValue(9);
    mockQuery.mockResolvedValueOnce(servicesPage(9, false, []));

    expect(await mempoolServicesApi.$syncPrices()).toBe(true);

    expect(PricesRepository.$saveServicesPrices).not.toHaveBeenCalled();
    expect(PricesRepository.$setServicesRevision).not.toHaveBeenCalled();
  });

  test.each([
    [0, false],
    [5, true],
  ])('saves no revision when a page fails, and with the stored revision %i says a copied history exists: %s', async (revision, hasHistory) => {
    storedRevision.mockResolvedValue(revision);
    mockQuery
      .mockResolvedValueOnce(servicesPage(revision + 2, true, [servicesPrice(HOUR)]))
      .mockRejectedValueOnce(new Error('503'));

    expect(await mempoolServicesApi.$syncPrices()).toBe(hasHistory);

    expect(PricesRepository.$setServicesRevision).not.toHaveBeenCalled();
    expect(PricesRepository.$deletePricesMissingFrom).not.toHaveBeenCalled();
  });

  test('rejects an answer whose revision goes backwards', async () => {
    storedRevision.mockResolvedValue(5);
    mockQuery.mockResolvedValueOnce(servicesPage(4, false, [servicesPrice(HOUR)]));

    expect(await mempoolServicesApi.$syncPrices()).toBe(true);

    expect(PricesRepository.$saveServicesPrices).not.toHaveBeenCalled();
    expect(PricesRepository.$setServicesRevision).not.toHaveBeenCalled();
  });
});

describe('Price updater with the fiat prices of Mempool Services', () => {
  test('takes the latest prices from Mempool Services, rounded, and copies the history instead of the local backfill', async () => {
    storedRevision.mockResolvedValue(9);
    mockQuery.mockImplementation(async (url: string) => url.endsWith('/latest')
      ? { time: HOUR, USD: 48698.37, EUR: 44777.7, GBP: null, BGN: 87670.19 }
      : servicesPage(9, false, []));
    const localBackfill = jest.spyOn(priceUpdater as any, '$insertHistoricalPrices');

    await priceUpdater.$run();

    expect(priceUpdater.getLatestPrices()).toMatchObject({ USD: 48698, EUR: 44778, BGN: 87670 });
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
