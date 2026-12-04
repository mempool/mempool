import KrakenApi from '../../tasks/price-feeds/kraken-api';
import { query } from '../../utils/axios-query';

jest.mock('../../utils/axios-query', () => ({ query: jest.fn() }));
jest.mock('../../repositories/PricesRepository', () => ({
  __esModule: true,
  default: {},
}));
jest.mock('../../tasks/price-updater', () => ({
  __esModule: true,
  default: {
    getEmptyPricesObj: () => ({ USD: -1, EUR: -1, GBP: -1, CAD: -1, CHF: -1, AUD: -1, JPY: -1 }),
  },
}));

const T0 = 1739404800;

function requestedIntervals(): string[] {
  return (query as jest.Mock).mock.calls.map(([url]) => new URL(url).searchParams.get('interval') as string);
}

describe('Kraken recent price history', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (query as jest.Mock).mockResolvedValue({
      error: [],
      result: { XXBTZUSD: [[T0, '97000.0', '0', '0', '98000.0', '0', '0', 0]], last: 0 },
    });
  });

  test('requests hourly candles for the hourly backfill', async () => {
    await new KrakenApi().$fetchRecentPrice(['USD'], 'hour');

    expect(requestedIntervals()).toEqual(['60']);
  });

  test('requests daily candles for the daily backfill', async () => {
    await new KrakenApi().$fetchRecentPrice(['USD'], 'day');

    expect(requestedIntervals()).toEqual(['1440']);
  });

  test('stores the opening price of each candle', async () => {
    const history = await new KrakenApi().$fetchRecentPrice(['USD'], 'day');

    expect(history[T0].USD).toBe('97000.0');
  });
});
