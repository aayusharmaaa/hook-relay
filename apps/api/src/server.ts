import { connectDb, disconnectDb } from '@hookrelay/core';
import pino from 'pino';
import { createApp } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const logger = pino({ level: 'info' });

await connectDb(config.mongoUrl);
const server = createApp(config, logger).listen(config.port, () => {
  logger.info(`HookRelay API listening on http://localhost:${config.port}`);
});

async function shutdown(signal: string) {
  logger.info({ signal }, 'Shutting down');
  server.close();
  await disconnectDb();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
