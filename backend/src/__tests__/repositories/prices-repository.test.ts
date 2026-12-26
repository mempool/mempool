import PricesRepository from '../../repositories/PricesRepository';
import DB from '../../database';

jest.mock('../../database', () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock('../../tasks/price-updater', () => ({ __esModule: true, default: {} }));

describe('PricesRepository services revision', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('reads the stored revision', async () => {
    (DB.query as jest.Mock).mockResolvedValueOnce([[{ number: 7 }]]);

    expect(await PricesRepository.$getServicesRevision()).toBe(7);
    expect((DB.query as jest.Mock).mock.calls[0][0]).toContain(`name = 'fiat_prices_revision'`);
  });

  test('defaults to 0 when no revision is stored', async () => {
    (DB.query as jest.Mock).mockResolvedValueOnce([[]]);

    expect(await PricesRepository.$getServicesRevision()).toBe(0);
  });

  test('upserts the revision', async () => {
    await PricesRepository.$setServicesRevision(12);

    const [sql, params] = (DB.query as jest.Mock).mock.calls[0];
    expect(sql).toContain(`INSERT INTO state(name, number) VALUES ('fiat_prices_revision', ?)`);
    expect(sql).toContain('ON DUPLICATE KEY UPDATE number = VALUES(number)');
    expect(params).toEqual([12]);
  });
});

describe('PricesRepository.$saveServicesPrices', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('inserts one row per price with all the currencies and updates on duplicate time', async () => {
    const first = { time: 1000, USD: 50000, EUR: 46000, ZAR: 12.5 };
    const second = { time: 2000, USD: 51000, BGN: 3 };

    await PricesRepository.$saveServicesPrices([first, second]);

    const [sql, params] = (DB.query as jest.Mock).mock.calls[0];
    expect(sql).toMatch(/INSERT INTO prices\(time, USD, EUR, GBP, CAD, CHF, AUD, JPY, BGN, /);
    expect(sql).toMatch(/ZAR\)\s+VALUES/);
    expect(sql.match(/\(FROM_UNIXTIME\(\?\)(, \?){33}\)/g)).toHaveLength(2);
    expect(sql).toContain('ON DUPLICATE KEY UPDATE USD = VALUES(USD), EUR = VALUES(EUR)');
    expect(sql).toContain('ZAR = VALUES(ZAR)');
    expect(params).toHaveLength(68);
    expect(params.slice(0, 4)).toEqual([1000, 50000, 46000, undefined]);
    expect(params[33]).toBe(12.5);
    expect(params[34]).toBe(2000);
    expect(params[35]).toBe(51000);
  });
});

describe('PricesRepository.$deleteAllPrices', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('deletes every price, then the block links, and returns the deleted count', async () => {
    (DB.query as jest.Mock).mockResolvedValueOnce([{ affectedRows: 4 }]).mockResolvedValueOnce([{}]);

    expect(await PricesRepository.$deleteAllPrices()).toBe(4);

    const calls = (DB.query as jest.Mock).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][0]).toBe('DELETE FROM prices');
    expect(calls[1][0]).toBe('DELETE FROM blocks_prices');
  });
});

describe('PricesRepository.$updateMainCurrencyPrices', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('updates USD and resets the currencies derived from it', async () => {
    await PricesRepository.$updateMainCurrencyPrices(1739404800, { USD: 97864, EUR: 93719.9 }, ['CHF', 'AUD', 'EUR', 'XYZ']);

    const [sql, params] = (DB.query as jest.Mock).mock.calls[0];
    expect(sql).toMatch(/SET USD = \?, EUR = \?, CHF = -1, AUD = -1, BGN = -1, /);
    expect(sql).toContain('ZAR = -1');
    expect(sql).not.toContain('XYZ');
    expect(sql).not.toContain('EUR = -1');
    expect(sql).toContain('WHERE time = FROM_UNIXTIME(?)');
    expect(params).toEqual([97864, 93719.9, 1739404800]);
  });

  test('resets nothing when USD is not updated', async () => {
    await PricesRepository.$updateMainCurrencyPrices(1739404800, { EUR: 93719.9 }, ['CHF']);

    const [sql, params] = (DB.query as jest.Mock).mock.calls[0];
    expect(sql).toMatch(/SET EUR = \?\s+WHERE/);
    expect(params).toEqual([93719.9, 1739404800]);
  });

  test('ignores columns that are not main currencies', async () => {
    await PricesRepository.$updateMainCurrencyPrices(1739404800, { 'USD; DROP TABLE prices': 1 });

    expect(DB.query).not.toHaveBeenCalled();
  });
});

function loadRepository(apiKey: string, servicesPrices: boolean): { repository: typeof PricesRepository, db: jest.Mock } {
  let loaded!: { repository: typeof PricesRepository, db: jest.Mock };
  jest.isolateModules(() => {
    const isolatedConfig = require('../../config').default;
    isolatedConfig.FIAT_PRICE.API_KEY = apiKey;
    isolatedConfig.MEMPOOL_SERVICES.FIAT_PRICES = servicesPrices;
    loaded = {
      repository: require('../../repositories/PricesRepository').default,
      db: require('../../database').default.query,
    };
  });
  return loaded;
}

describe('PricesRepository additional currencies', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test.each([
    ['an API key', 'key', false, true],
    ['Mempool Services prices', '', true, true],
    ['neither', '', false, false],
  ])('includes the non-main currencies in the historical prices only with an API key or Mempool Services prices (%s)', async (_name, apiKey, servicesPrices, expected) => {
    const { repository, db } = loadRepository(apiKey, servicesPrices);
    db.mockResolvedValueOnce([[{ time: 1000, USD: 50000, EUR: 46000, BGN: 90000 }]]);

    const result = await repository.$getHistoricalPrices();

    expect(db.mock.calls[0][0].includes('BGN')).toBe(expected);
    expect(Object.keys(result?.exchangeRates ?? {}).includes('USDBGN')).toBe(expected);
    expect(result?.exchangeRates.USDEUR).toBe(0.92);
  });

  test.each([
    ['an API key', 'key', false, true],
    ['Mempool Services prices', '', true, true],
    ['neither', '', false, false],
  ])('includes the non-main currencies in the nearest historical price only with an API key or Mempool Services prices (%s)', async (_name, apiKey, servicesPrices, expected) => {
    const { repository, db } = loadRepository(apiKey, servicesPrices);
    db.mockResolvedValue([[{ time: 1000, USD: 50000, EUR: 46000, BGN: 90000 }]]);

    const result = await repository.$getNearestHistoricalPrice(1000);

    expect(db.mock.calls[0][0].includes('BGN')).toBe(expected);
    expect(Object.keys(result?.exchangeRates ?? {}).includes('USDBGN')).toBe(expected);
  });
});
