import net from 'node:net';
import { s5RuntimePaths } from './osPrincipal.js';

export function brokerRequest(request, { socketPath = process.env.TECP_S5_SOCKET || s5RuntimePaths().socketPath, timeoutMs = 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let buf = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('BROKER_TIMEOUT'));
    }, timeoutMs);
    socket.on('connect', () => {
      socket.write(`${JSON.stringify(request)}\n`);
    });
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (buf.includes('\n')) {
        clearTimeout(timer);
        socket.end();
        try {
          resolve(JSON.parse(buf.split('\n')[0]));
        } catch (err) {
          reject(err);
        }
      }
    });
    socket.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}
