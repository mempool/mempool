import http from 'http';
import net, { AddressInfo } from 'net';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { JsonRPC } = require('../../rpc-api/jsonrpc');

function startServer(
  handler: (body: any, res: http.ServerResponse, socket: net.Socket) => void
): Promise<{ port: number; connections: () => number; maxConcurrent: () => number; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    let total = 0, active = 0, peak = 0;
    const sockets = new Set<net.Socket>();
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => handler(JSON.parse(Buffer.concat(chunks).toString('utf8')), res, req.socket));
    });
    server.on('connection', (s: net.Socket) => {
      total++;
      peak = Math.max(peak, ++active);
      sockets.add(s);
      s.on('close', () => { active--; sockets.delete(s); });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({
      port: (server.address() as AddressInfo).port,
      connections: () => total,
      maxConcurrent: () => peak,
      close: () => new Promise<void>(r => { sockets.forEach(s => s.destroy()); server.close(() => r()); }),
    }));
  });
}

describe('JsonRPC keep-alive', () => {
  test('reuses one socket across sequential calls and caps concurrency to maxSockets', async () => {
    const srv = await startServer((req, res) => {
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: req.id, result: req.params[0], error: null }));
      }, req.method === 'slow' ? 15 : 0);
    });
    const rpc = new JsonRPC({ host: '127.0.0.1', port: srv.port, maxSockets: 3, timeout: 5000 });
    try {
      for (let i = 0; i < 20; i++) {
        expect(await rpc.call('fast', [i])).toBe(i);
      }
      expect(srv.connections()).toBe(1);

      const results = await Promise.all(Array.from({ length: 9 }, (_, i) => rpc.call('slow', [i])));
      expect(results).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
      expect(srv.maxConcurrent()).toBeLessThanOrEqual(3);
    } finally {
      rpc.agent.destroy();
      await srv.close();
    }
  });

  test('retries read-only RPCs once on a dropped reused socket, but not new sockets or mutating RPCs', async () => {
    let calls = 0;
    let firstSocket: net.Socket | null = null;
    let dropNext = false;
    const srv = await startServer((req, res, socket) => {
      calls++;
      if (calls === 1) { firstSocket = socket; }
      if ((calls === 2 && socket === firstSocket) || dropNext) {
        dropNext = false;
        socket.destroy();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: req.id, result: 'ok', error: null }));
    });
    const rpc = new JsonRPC({ host: '127.0.0.1', port: srv.port, timeout: 5000 });
    try {
      expect(await rpc.call('ping', [])).toBe('ok');
      expect(await rpc.call('ping', [])).toBe('ok');
      expect(srv.connections()).toBe(2);
      expect(calls).toBe(3);

      // Non-idempotent RPC on a reused socket -> no retry
      dropNext = true;
      const beforeMutating = calls;
      await expect(rpc.call('sendtoaddress', ['bc1q...'])).rejects.toMatchObject({ code: 'ECONNRESET' });
      expect(calls - beforeMutating).toBe(1);

      // Read-only RPC on a brand-new (non-reused) socket -> no retry
      const freshRpc = new JsonRPC({ host: '127.0.0.1', port: srv.port, timeout: 5000 });
      try {
        dropNext = true;
        const beforeFresh = calls;
        await expect(freshRpc.call('getblockcount', [])).rejects.toMatchObject({ code: 'ECONNRESET' });
        expect(calls - beforeFresh).toBe(1);
      } finally {
        freshRpc.agent.destroy();
      }
    } finally {
      rpc.agent.destroy();
      await srv.close();
    }
  });
});
