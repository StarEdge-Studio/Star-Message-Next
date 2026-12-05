import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { startServer } from './app.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const staticDir = path.resolve(here, '../../web/dist');

async function main(): Promise<void> {
  const server = await startServer({
    port: Number(process.env.PORT ?? 8787),
    host: process.env.HOST ?? '0.0.0.0',
    staticDir,
    logger: process.env.LOG !== '0',
  });

  console.log(`star-message-next listening on ${server.url}`);
  console.log(`  websocket: ${server.url.replace('http', 'ws')}/ws`);
  console.log(`  health:    ${server.url}/healthz`);

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`\n${signal} received, shutting down`);
    await server.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (invokedDirectly) {
  void main();
}

export { main };
