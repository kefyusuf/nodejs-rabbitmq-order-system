import { Channel, ConsumeMessage } from 'amqplib';
import { disconnectPrisma } from '../shared/db/prisma.js';
import { closeMessaging, getChannel } from '../shared/messaging/connection.js';
import {
  getMessageId,
  isAlreadyProcessed,
  markProcessed,
} from '../shared/messaging/idempotency.js';
import { CONSUMER_SETTINGS, QUEUES } from '../shared/messaging/constants.js';
import { republishForRetry } from '../shared/messaging/publisher.js';
import { logger } from '../shared/observability/logger.js';
import { initTracing } from '../shared/observability/tracing.js';
import { registerFaultHandlers } from '../shared/process/process.js';
import { ZodError } from 'zod';
import { orderProcessedEventSchema } from '../shared/types/order.js';
import { handleOrderProcessed } from './handlers/order-processed.handler.js';

registerFaultHandlers();
initTracing('order-notification');

const RETRY_HEADER = 'x-retry-count';

function getRetryCount(message: ConsumeMessage): number {
  const value = message.properties.headers?.[RETRY_HEADER];
  return typeof value === 'number' ? value : 0;
}

async function processMessage(
  channel: Channel,
  message: ConsumeMessage | null,
): Promise<void> {
  if (!message) {
    return;
  }

  const messageId = getMessageId(message);

  try {
    // Idempotency: at-least-once delivery must not send duplicate emails.
    if (await isAlreadyProcessed(messageId)) {
      channel.ack(message);
      return;
    }

    const event = orderProcessedEventSchema.parse(
      JSON.parse(message.content.toString()),
    );
    await handleOrderProcessed(event);
    await markProcessed(messageId, QUEUES.ORDER_NOTIFICATIONS);
    channel.ack(message);
  } catch (error) {
    // Malformed events dead-letter for inspection (not silently dropped);
    // transient mail failures are retried.
    if (error instanceof SyntaxError || error instanceof ZodError) {
      logger.error(
        { err: error },
        `Malformed notification event, dead-lettering to ${QUEUES.ORDER_NOTIFICATIONS_DLQ}`,
      );
      channel.nack(message, false, false);
      return;
    }

    const retryCount = getRetryCount(message);
    logger.error({ err: error }, 'Failed to send notification');

    if (retryCount < CONSUMER_SETTINGS.MAX_RETRIES) {
      await republishForRetry(
        QUEUES.ORDER_NOTIFICATIONS_RETRY,
        message.content,
        message.properties,
        RETRY_HEADER,
        retryCount + 1,
      );
      channel.ack(message);
    } else {
      channel.nack(message, false, false);
      logger.error(
        `Message moved to dead letter queue: ${QUEUES.ORDER_NOTIFICATIONS_DLQ}`,
      );
    }
  }
}

async function startConsuming(): Promise<void> {
  const channel = await getChannel();
  await channel.prefetch(CONSUMER_SETTINGS.PREFETCH_COUNT);

  await channel.consume(QUEUES.ORDER_NOTIFICATIONS, (message) => {
    void processMessage(channel, message);
  });

  logger.info(
    `Notification worker listening on queue: ${QUEUES.ORDER_NOTIFICATIONS}`,
  );
}

async function shutdown(signal: string): Promise<void> {
  logger.info(`Received ${signal}, shutting down gracefully...`);
  await closeMessaging();
  await disconnectPrisma();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

startConsuming().catch((error) => {
  logger.error({ err: error }, 'Failed to start notification worker');
  process.exit(1);
});
