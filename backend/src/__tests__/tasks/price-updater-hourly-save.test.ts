import priceUpdater from '../../tasks/price-updater';
import PricesRepository from '../../repositories/PricesRepository';

jest.mock('../../utils/axios-query', () => ({ query: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../../repositories/PricesRepository', () => ({
  __esModule: true,
  MAX_PRICES: { USD: 100000000, EUR: 100000000, GBP: 100000000, CAD: 100000000, CHF: 100000000, AUD: 100000000, JPY: 10000000000 },
  MAIN_CURRENCIES: ['USD', 'EUR', 'GBP', 'CAD', 'CHF', 'AUD', 'JPY'],
  ADDITIONAL_CURRENCIES: [],
  default: {
    $getLatestPriceTime: jest.fn(),
    $savePrices: jest.fn(),
  },
}));

const HOUR = 3600;
const T0 = 1739404800;

async function saveAt(secondsIntoHour: number): Promise<number> {
  jest.setSystemTime((T0 + secondsIntoHour) * 1000);
  (PricesRepository.$getLatestPriceTime as jest.Mock).mockResolvedValue(T0 + secondsIntoHour);
  (priceUpdater as any).cyclePosition = 0;
  await (priceUpdater as any).$updatePrice();
  return (PricesRepository.$savePrices as jest.Mock).mock.calls[0][0];
}

describe('Hourly price row timestamp', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('is the current hour when saved right after the hour starts', async () => {
    expect(await saveAt(5)).toBe(T0);
  });

  test('is the current hour when saved in the second half of the hour', async () => {
    expect(await saveAt(40 * 60)).toBe(T0);
  });

  test('is the current hour when saved just before the next one', async () => {
    expect(await saveAt(HOUR - 1)).toBe(T0);
  });
});
