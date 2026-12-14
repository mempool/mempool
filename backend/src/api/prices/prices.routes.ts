import { Application, Request, Response } from 'express';
import config from '../../config';
import PricesRepository from '../../repositories/PricesRepository';
import mempoolServicesApi from '../../tasks/price-feeds/mempool-services-api';
import pricesUpdater from '../../tasks/price-updater';
import { handleError } from '../../utils/api';

class PricesRoutes {
  public initRoutes(app: Application): void {
    app
      .get(config.MEMPOOL.API_URL_PREFIX + 'prices', this.$getCurrentPrices.bind(this))
    ;

    if (config.DATABASE.ENABLED) {
      app.get(config.MEMPOOL.API_URL_PREFIX + 'historical-price', this.$getHistoricalPrice);
    }
  }

  private async $getHistoricalPrice(req: Request, res: Response): Promise<void> {
    try {
      if (config.MEMPOOL_SERVICES.FIAT_PRICES && !await mempoolServicesApi.$isHistoryCopied()) {
        handleError(req, res, 503, 'Prices are not available yet');
        return;
      }

      res.header('Pragma', 'public');
      res.header('Cache-control', 'public');
      res.setHeader('Expires', new Date(Date.now() + 1000 * 300).toUTCString());
      if (['testnet', 'signet', 'liquidtestnet', 'testnet4', 'regtest'].includes(config.MEMPOOL.NETWORK)) {
        handleError(req, res, 400, 'Prices are not available on testnets.');
        return;
      }
      const timestamp = parseInt(req.query.timestamp as string, 10) || 0;
      const currency = req.query.currency as string;

      let response;
      if (timestamp && currency) {
        response = await PricesRepository.$getNearestHistoricalPrice(timestamp, currency);
      } else if (timestamp) {
        response = await PricesRepository.$getNearestHistoricalPrice(timestamp);
      } else if (currency) {
        response = await PricesRepository.$getHistoricalPrices(currency);
      } else {
        response = await PricesRepository.$getHistoricalPrices();
      }
      res.status(200).send(response);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get historical prices');
    }
  }

  private $getCurrentPrices(req: Request, res: Response): void {
    res.header('Pragma', 'public');
    res.header('Cache-control', 'public');
    res.setHeader('Expires', new Date(Date.now() + 360_0000 / config.MEMPOOL.PRICE_UPDATES_PER_HOUR).toUTCString());

    res.json(pricesUpdater.getLatestPrices());
  }
}

export default new PricesRoutes();
