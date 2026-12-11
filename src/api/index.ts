import { env } from '../shared/config/env.js';
import { disconnectPrisma } from '../shared/db/prisma.js';
import { closeMessaging } from '../shared/messaging/connection.js';
import { logger } from '../shared/observability/logger.js';
import { registerFaultHandlers } from '../shared/process/process.js';
import { buildApp } from './app.js';

registerFaultHandlers();

let app: Awaited<ReturnType<typeof buildApp>> | undefined;

async function main(): Promise<void> {
  app = await buildApp();

  await app.listen({ port: env.PORT, host: '0.0.0.0' });
  logger.info(`Order API listening on port ${env.PORT}`);
}

async function shutdown(signal: string): Promise<void> {
  logger.info(`Received ${signal}, shutting down gracefully...`);
  await closeMessaging();
  await disconnectPrisma();
  // Drain in-flight HTTP requests before exiting.
  if (app) await app.close();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

main().catch((error) => {
  logger.error({ err: error }, 'Failed to start API');
  process.exit(1);
});
