import { type AddressInfo, createConnection, createServer, type Socket } from 'node:net';
import type { Gate } from '../types/gate.ts';

/** Opens a gate on 127.0.0.1 that passes each connection both ways to the server at `serverPort`. */
export async function openGate(serverPort: number): Promise<Gate> {
  const sockets: Socket[] = [];
  const passing: Socket[] = [];
  let isSilent = false;
  const keep = (socket: Socket): Socket => {
    // A cut or a close reaches the other end as a reset.
    socket.on('error', () => {});
    sockets.push(socket);
    return socket;
  };
  const server = createServer((socket) => {
    keep(socket);
    if (isSilent) {
      return;
    }
    const upstream = keep(createConnection(serverPort, '127.0.0.1'));
    socket.pipe(upstream);
    upstream.pipe(socket);
    passing.push(socket, upstream);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    port: (server.address() as AddressInfo).port,
    silence: () => {
      isSilent = true;
    },
    cut: () => {
      for (const socket of passing) {
        socket.destroy();
      }
    },
    stall: () => {
      for (const socket of passing) {
        socket.unpipe();
        socket.pause();
      }
    },
    close: async () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error === undefined ? resolve() : reject(error)));
      });
    },
  };
}
