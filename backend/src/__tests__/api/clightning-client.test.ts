import { mkdtempSync, rmSync } from 'fs';
import { createServer, Server, Socket } from 'net';
import { tmpdir } from 'os';
import path from 'path';
import CLightningClient from '../../api/lightning/clightning/clightning-client';

jest.mock('../../api/lightning/clightning/clightning-convert', () => ({}));

describe('CLightningClient', () => {
  let directory: string;
  let server: Server;
  let client: CLightningClient;
  let connections: Socket[];
  let onRequest: (socket: Socket, request: { id: string, method: string }) => void;

  beforeEach(async () => {
    directory = mkdtempSync(path.join(tmpdir(), 'cln-'));
    connections = [];
    onRequest = (socket, request): void => {
      socket.write(JSON.stringify({ id: request.id, result: request.method }) + '\n\n');
    };
    server = createServer(socket => {
      connections.push(socket);
      socket.on('data', data => onRequest(socket, JSON.parse(data.toString())));
    });
    const socketPath = path.join(directory, 'lightning-rpc');
    await new Promise<void>(resolve => server.listen(socketPath, resolve));
    client = new CLightningClient(socketPath);
  });

  afterEach(async () => {
    clearTimeout(client['reconnectTimeout']);
    client['client'].destroy();
    connections.forEach(socket => socket.destroy());
    await new Promise(resolve => server.close(resolve));
    rmSync(directory, { recursive: true, force: true });
  });

  test('receives responses after reconnecting', async () => {
    await expect(client.call('getinfo')).resolves.toBe('getinfo');

    const reconnected = new Promise(resolve => client['client'].once('connect', resolve));
    connections[0].end();
    await reconnected;

    await expect(client.call('listnodes')).resolves.toBe('listnodes');
    expect(connections).toHaveLength(2);
  });

  test('rejects a pending call when the connection closes in the middle of a response', async () => {
    onRequest = (socket, request): void => {
      socket.end(`{"id":"${request.id}","result":{"nod`);
    };

    await expect(client.call('listnodes')).rejects.toThrow('CLightning client connection closed');
  });

  test('rejects a call made while disconnected', async () => {
    await client.call('getinfo');

    const closed = new Promise(resolve => client['client'].once('close', resolve));
    connections[0].end();
    await closed;

    await expect(client.call('listnodes')).rejects.toThrow();
  });
});
