import express, { Application, Request, Response } from 'express';
import http from 'http';
import config from '../config';

const routes = /^\/(summary|exposure|scripts|address\/[^/]+|p2pk-outputs(?:\/[^/]+)?)$/;
const responseHeaders = ['content-type', 'content-length', 'content-encoding', 'vary', 'cache-control',
  'allow', 'retry-after', 'x-index-height', 'x-index-hash'];

function proxy(req: Request, res: Response, socketPath: string): void {
  const body = Buffer.isBuffer(req.body) ? req.body : undefined;
  const headers: http.OutgoingHttpHeaders = {};
  for (const name of ['content-type', 'accept-encoding']) {
    if (req.headers[name]) {
      headers[name] = req.headers[name];
    }
  }
  if (body) {
    headers['content-length'] = body.length;
  }

  const upstream = http.request({ socketPath, method: req.method, path: '/v2/key-exposure' + req.url, headers });
  // The provider has five seconds for a lookup. Large scatter responses may stream for longer.
  const deadline = setTimeout(() => upstream.destroy(new Error('Upstream header timeout')), 6000);
  res.on('close', () => upstream.destroy());
  upstream.on('error', () => {
    clearTimeout(deadline);
    if (!res.destroyed && !res.headersSent) {
      res.set('Retry-After', '10').set('Cache-Control', 'no-store').status(503).json({ error: 'Public key visibility index unavailable' });
    }
  });
  upstream.on('response', response => {
    clearTimeout(deadline);
    res.status(response.statusCode ?? 503);
    for (const name of responseHeaders) {
      const value = response.headers[name];
      if (value !== undefined) {
        res.setHeader(name, value);
      }
    }
    res.flushHeaders();
    response.on('error', () => res.destroy());
    response.pipe(res);
  });
  upstream.end(body);
}

export function initKeyExposureRoutes(app: Application): void {
  const { ENABLED, NETWORK, KEY_EXPOSURE_SOCKET, API_URL_PREFIX } = config.MEMPOOL;
  if (!ENABLED || NETWORK !== 'mainnet' || !KEY_EXPOSURE_SOCKET) {
    return;
  }
  const readBody = express.raw({ type: () => true, limit: '256kb' });
  app.use(API_URL_PREFIX.replace(/\/$/, '') + '/key-exposure', (req, res) => {
    res.append('Access-Control-Expose-Headers', 'X-Index-Height,X-Index-Hash');
    if (!routes.test(req.path)) {
      res.status(404).set('Cache-Control', 'no-store').json({ error: 'Unknown public key visibility route' });
      return;
    }
    readBody(req, res, error => {
      if (error) {
        res.status(error.status || 400).set('Cache-Control', 'no-store').json({ error: error.message });
      } else if (!res.destroyed) {
        proxy(req, res, KEY_EXPOSURE_SOCKET);
      }
    });
  });
}
