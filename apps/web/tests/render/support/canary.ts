// A canary for the HTML design security suite: something a malicious page would reach if any layer
// let a request out. One TCP server (HTTP, but every connection counts, so WebSocket upgrades and
// raw sockets do too) and one UDP socket (STUN from WebRTC) on the same port, on 0.0.0.0 so both
// the app side (127.0.0.1) and the renderer container (host.docker.internal) can reach it.
import { createSocket, type Socket as UdpSocket } from 'node:dgram';
import { createServer, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

export interface Canary {
  /** `http://127.0.0.1:<p>` (a leak from the app process) and `http://host.docker.internal:<p>`
   * (a leak from the renderer container), in that order. */
  urls: string[];
  /** TCP connections plus UDP datagrams received so far. */
  hits: () => number;
  /** What arrived, for failure messages: `GET /img`, `connection`, `udp from …`. */
  log: () => string[];
  close: () => Promise<void>;
}

export async function startCanary(): Promise<Canary> {
  const log: string[] = [];
  let hits = 0;
  const sockets = new Set<Socket>();
  const server: Server = createServer((req, res) => {
    log.push(`${req.method} ${req.url}`);
    res.writeHead(204).end();
  });
  server.on('connection', (socket) => {
    hits += 1;
    log.push('connection');
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  server.on('upgrade', (req, socket) => {
    log.push(`upgrade ${req.url}`);
    socket.destroy();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '0.0.0.0', resolve);
  });
  const { port } = server.address() as AddressInfo;

  const udp: UdpSocket = createSocket('udp4');
  udp.on('message', (_msg, from) => {
    hits += 1;
    log.push(`udp from ${from.address}:${from.port}`);
  });
  await new Promise<void>((resolve, reject) => {
    udp.once('error', reject);
    udp.bind(port, '0.0.0.0', resolve);
  });

  return {
    urls: [`http://127.0.0.1:${port}`, `http://host.docker.internal:${port}`],
    hits: () => hits,
    log: () => [...log],
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await Promise.all([
        new Promise<void>((resolve) => server.close(() => resolve())),
        new Promise<void>((resolve) => udp.close(() => resolve())),
      ]);
    },
  };
}
