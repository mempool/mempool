import { Application, Request, Response } from 'express';
import config from '../../config';
import pricesUpdater from '../../tasks/price-updater';
import { handleError } from '../../utils/api';

class PricesRoutes {
  public initRoutes(app: Application): void {
    app
      .get(config.MEMPOOL.API_URL_PREFIX + 'prices', this.$getCurrentPrices.bind(this))
      .get(config.MEMPOOL.API_URL_PREFIX + 'prices/rates', this.$getCurrentRates.bind(this))
    ;
  }

  private $getCurrentRates(req: Request, res: Response): void {
    const latestRates = pricesUpdater.getLatestRates();
    if (!Object.keys(latestRates.rates).length) {
      handleError(req, res, 503, 'Rates are not available');
      return;
    }
    res.header('Pragma', 'public');
    res.header('Cache-control', 'public');
    res.setHeader('Expires', new Date(Date.now() + 360_0000 / config.MEMPOOL.PRICE_UPDATES_PER_HOUR).toUTCString());

    res.json(latestRates);
  }

  private $getCurrentPrices(req: Request, res: Response): void {
    res.header('Pragma', 'public');
    res.header('Cache-control', 'public');
    res.setHeader('Expires', new Date(Date.now() + 360_0000 / config.MEMPOOL.PRICE_UPDATES_PER_HOUR).toUTCString());

    res.json(pricesUpdater.getLatestPrices());
  }
}

export default new PricesRoutes();
