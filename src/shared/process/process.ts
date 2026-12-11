import { logger } from '../observability/logger.js';

/**
 * Crash-safe defaults: a Node process that hits an uncaught exception or an
 * unhandled promise rejection is in an undefined state, so we log and exit
 * (the orchestrator restarts the process). Call once per entrypoint.
 */
export function registerFaultHandlers(): void {
  process.on('uncaughtException', (error: Error) => {
    logger.error({ err: error }, 'Uncaught exception, exiting');
    process.exit(1);
  });

  process.on('unhandledRejection', (reason: unknown) => {
    if (reason instanceof Error) {
      logger.error({ err: reason }, 'Unhandled rejection, exiting');
    } else {
      logger.error({ reason: String(reason) }, 'Unhandled rejection, exiting');
    }
    process.exit(1);
  });
}
