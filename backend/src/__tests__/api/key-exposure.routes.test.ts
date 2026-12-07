import express from 'express';
import fs from 'fs';
import http from 'http';
import { AddressInfo } from 'net';
import { gzipSync } from 'zlib';
import config from '../../config';
import { initKeyExposureRoutes } from '../../api/key-exposure.routes';

describe('key exposure proxy', () => {
  const defaults = { ...config.MEMPOOL };
  let directory: string;
  let socketPath: string;
  let upstream: http.Server;
  let server: http.Server;
  let handler: jest.Mock;

  beforeEach(async () => {
    directory = fs.mkdtempSync('/tmp/key-exposure-');
    socketPath = directory + '/index.sock';
    handler = jest.fn((req, res) => res.end('{}'));
    upstream = http.createServer(handler);
    await new Promise<void>(resolve => upstream.listen(socketPath, resolve));
  });

  async function start(overrides = {}): Promise<string> {
    Object.assign(config.MEMPOOL, { API_URL_PREFIX: '/custom/', KEY_EXPOSURE_SOCKET: socketPath }, overrides);
    const app = express();
    initKeyExposureRoutes(app);
    app.use(express.json({ limit: '10mb' }));
    app.post('/ordinary', (req, res) => res.json(req.body));
    server = http.createServer(app);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  }

  afterEach(async () => {
    Object.assign(config.MEMPOOL, defaults);
    for (const listener of [server, upstream]) {
      listener.closeAllConnections();
      await new Promise<void>(resolve => listener.close(() => resolve()));
    }
    fs.rmSync(directory, { recursive: true });
  });

  it.each([{ KEY_EXPOSURE_SOCKET: defaults.KEY_EXPOSURE_SOCKET }, { ENABLED: false }, { NETWORK: 'regtest' }])(
    'leaves routes unregistered for %j', async overrides => {
      const url = await start(overrides);
      const response = await fetch(url + '/custom/key-exposure/summary');
      expect(response.status).toBe(404);
      expect(response.headers.get('access-control-expose-headers')).toBeNull();
      expect(handler).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['GET', 'summary'], ['HEAD', 'exposure'], ['GET', 'address/%41'],
    ['GET', 'p2pk-outputs?minValue=1000000&minValue=0'], ['GET', 'p2pk-outputs/12'],
    ['OPTIONS', 'scripts'], ['DELETE', 'summary?x=1&x=2'],
  ])('forwards the original %s %s over HTTP/1.1', async (method, path) => {
    const url = await start({ BACKEND: 'none' });
    const result = await fetch(url + '/custom/key-exposure/' + path, { method });
    expect(result.status).toBe(200);
    expect(handler.mock.calls[0][0]).toMatchObject({ method, url: '/v2/key-exposure/' + path, httpVersion: '1.1' });
  });

  it('passes compressed response bytes and publication headers', async () => {
    handler.mockImplementation((req, res) => {
      expect(req.headers['accept-encoding']).toBe('gzip');
      res.writeHead(200, { 'Content-Encoding': 'gzip', 'Vary': 'Accept-Encoding', 'X-Index-Hash': 'abc',
        'X-Index-Height': '123', 'Cache-Control': 'max-age=0' }).end(gzipSync('{"height":123}'));
    });
    const url = await start();
    const response = await fetch(url + '/custom/key-exposure/summary', { headers: { 'Accept-Encoding': 'gzip' } });
    expect(await response.json()).toEqual({ height: 123 });
    const expected = {
      'access-control-expose-headers': 'X-Index-Height,X-Index-Hash', 'x-index-height': '123',
      'x-index-hash': 'abc', 'vary': 'Accept-Encoding', 'cache-control': 'max-age=0', 'content-encoding': 'gzip',
    };
    for (const [name, value] of Object.entries(expected)) {
      expect(response.headers.get(name)).toBe(value);
    }
  });

  it('limits decoded bodies before the global parser and forwards the exact allowed bytes', async () => {
    const url = await start();
    const payload = JSON.stringify({ scripts: ['', 'AA', 'AA'] }).padEnd(256 * 1024);
    handler.mockImplementation(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) { chunks.push(chunk); }
      res.end(Buffer.concat(chunks));
    });
    const headers = { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' };
    const target = url + '/custom/key-exposure/scripts';
    const allowed = await fetch(target, { method: 'POST', headers, body: gzipSync(payload) });
    expect(await allowed.text()).toBe(payload);
    expect(handler.mock.calls[0][0].headers['content-encoding']).toBeUndefined();
    const excess = await fetch(target, { method: 'POST', headers, body: gzipSync(payload + ' ') });
    expect(excess.status).toBe(413);
    expect(await excess.json()).toEqual({ error: expect.any(String) });
    expect(handler).toHaveBeenCalledTimes(1);
    const ordinary = await fetch(url + '/ordinary', { method: 'POST', headers, body: gzipSync(payload + ' ') });
    expect(ordinary.status).toBe(200);
    expect(ordinary.headers.get('access-control-expose-headers')).toBeNull();
  });

  it('rejects chunked input above the limit without contacting the socket', async () => {
    const url = await start();
    const status = await new Promise(resolve => {
      const client = http.request(url + '/custom/key-exposure/scripts', { method: 'POST' }, response => {
        response.resume();
        resolve(response.statusCode);
      });
      client.write(Buffer.alloc(256 * 1024));
      client.end('!');
    });
    expect(status).toBe(413);
    expect(handler).not.toHaveBeenCalled();
  });

  it.each([400, 404, 405, 413, 429, 503])('preserves upstream error %i', async status => {
    const url = await start();
    handler.mockImplementation((req, res) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store',
        ...(status === 405 && { Allow: 'GET, HEAD, OPTIONS' }),
        ...(status === 429 && { 'Retry-After': '1' }), ...(status === 503 && { 'Retry-After': '10' }),
      }).end('{"error":"upstream message"}');
    });
    const response = await fetch(url + '/custom/key-exposure/summary');
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: 'upstream message' });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('allow')).toBe(status === 405 ? 'GET, HEAD, OPTIONS' : null);
    expect(response.headers.get('retry-after')).toBe(status === 429 ? '1' : status === 503 ? '10' : null);
  });

  it.each(['missing socket', 'header timeout'])('returns 503 on %s', async failure => {
    const url = await start({ KEY_EXPOSURE_SOCKET: failure === 'missing socket' ? directory + '/absent' : socketPath });
    handler.mockImplementation(() => {});
    const response = await fetch(url + '/custom/key-exposure/summary');
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('10');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ error: expect.any(String) });
  }, 10000);

  it.each([false, true])('cancels upstream on disconnect (headers sent: %s)', async sendHeaders => {
    const url = await start();
    const controller = new AbortController();
    const closed = new Promise<void>(resolve => handler.mockImplementation((req, res) => {
      res.once('close', resolve);
      if (sendHeaders) { res.write('partial'); } else { controller.abort(); }
    }));
    const pending = fetch(url + '/custom/key-exposure/summary', { signal: controller.signal });
    if (sendHeaders) {
      await pending;
      controller.abort();
    } else {
      await expect(pending).rejects.toThrow();
    }
    await closed;
  });
});
