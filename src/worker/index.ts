import { Channel, ConsumeMessage } from 'amqplib';
import { ZodError } from 'zod';
import { disconnectPrisma } from '../shared/db/prisma.js';
import { closeMessaging, getChannel } from '../shared/messaging/connection.js';
import {
  getMessageId,
  isAlreadyProcessed,
  markProcessed,
} from '../shared/messaging/idempotency.js';
import {
  CONSUMER_SETTINGS,
  QUEUES,
  ROUTING_KEYS,
} from '../shared/messaging/constants.js';
import { republishForRetry } from '../shared/messaging/publisher.js';
import {
  orderEventsDeadLetteredTotal,
  orderEventsProcessedTotal,
} from '../shared/observability/metrics.js';
import { logger } from '../shared/observability/logger.js';
import { initTracing } from '../shared/observability/tracing.js';
import { registerFaultHandlers } from '../shared/process/process.js';
import {
  inventoryReservationFailedEventSchema,
  inventoryReservedEventSchema,
} from '../shared/types/order.js';
import {
  handleInventoryFailed,
  handleInventoryReserved,
} from './handlers/inventory-events.handler.js';

registerFaultHandlers();
initTracing('order-worker');

const RETRY_HEADER = 'x-retry-count';

function getRetryCount(message: ConsumeMessage): number {
  const value = message.properties.headers?.[RETRY_HEADER];
  return typeof value === 'number' ? value : 0;
}

function isPoison(error: unknown): boolean {
  // Malformed JSON / schema-invalid payloads will never succeed on retry.
  return error instanceof SyntaxError || error instanceof ZodError;
}

async function processMessage(
  channel: Channel,
  message: ConsumeMessage | null,
): Promise<void> {
  if (!message) {
    return;
  }

  const messageId = getMessageId(message);
  // Discriminate on the AMQP `type` property (set at publish time and
  // preserved across retry dead-lettering). `fields.routingKey` is only a
  // fallback for messages published before `type` was stamped: after a
  // retry hop it holds the retry queue's dead-letter routing key instead
  // of the original event type, which used to misroute retried
  // reservation-failed events into the reserved handler.
  const eventType = message.properties.type ?? message.fields.routingKey;

  if (
    eventType !== ROUTING_KEYS.INVENTORY_RESERVED &&
    eventType !== ROUTING_KEYS.INVENTORY_RESERVATION_FAILED
  ) {
    logger.error(
      { eventType, messageId },
      'Unknown event type, dead-lettering message',
    );
    channel.nack(message, false, false);
    orderEventsDeadLetteredTotal.inc();
    return;
  }

  try {
    // Idempotency: skip redeliveries that were already processed
    // (retries after a crash, or reconnects that replay unacked messages).
    if (await isAlreadyProcessed(messageId)) {
      channel.ack(message);
      return;
    }

    if (eventType === ROUTING_KEYS.INVENTORY_RESERVATION_FAILED) {
      const event = inventoryReservationFailedEventSchema.parse(
        JSON.parse(message.content.toString()),
      );
      await handleInventoryFailed(event);
    } else {
      const event = inventoryReservedEventSchema.parse(
        JSON.parse(message.content.toString()),
      );
      await handleInventoryReserved(event);
    }

    await markProcessed(messageId, QUEUES.ORDER_PROCESSING);
    orderEventsProcessedTotal.inc();
    channel.ack(message);
  } catch (error) {
    if (isPoison(error)) {
      logger.error(
        { err: error, messageId },
        'Malformed message, dead-lettering to DLQ',
      );
      channel.nack(message, false, false);
      orderEventsDeadLetteredTotal.inc();
      return;
    }

    const retryCount = getRetryCount(message);
    logger.error(
      { err: error, retryCount },
      `Failed to process message (retry ${retryCount}/${CONSUMER_SETTINGS.MAX_RETRIES})`,
    );

    if (retryCount < CONSUMER_SETTINGS.MAX_RETRIES) {
      // Preserve messageId so outbox redeliveries still dedupe after a retry.
      await republishForRetry(
        QUEUES.ORDER_PROCESSING_RETRY,
        message.content,
        message.properties,
        RETRY_HEADER,
        retryCount + 1,
      );
      channel.ack(message);
      logger.warn(
        `Message scheduled for retry in ${CONSUMER_SETTINGS.RETRY_DELAY_MS}ms (attempt ${retryCount + 1}/${CONSUMER_SETTINGS.MAX_RETRIES})`,
      );
    } else {
      // Requeue=false dead-letters the message to orders.dlx -> DLQ.
      channel.nack(message, false, false);
      orderEventsDeadLetteredTotal.inc();
      logger.error(
        `Message moved to dead letter queue: ${QUEUES.ORDER_PROCESSING_DLQ}`,
      );
    }
  }
}

async function startConsuming(): Promise<void> {
  const channel = await getChannel();
  await channel.prefetch(CONSUMER_SETTINGS.PREFETCH_COUNT);

  await channel.consume(QUEUES.ORDER_PROCESSING, (message) => {
    void processMessage(channel, message);
  });

  logger.info(
    `Worker listening on queue: ${QUEUES.ORDER_PROCESSING} (prefetch: ${CONSUMER_SETTINGS.PREFETCH_COUNT})`,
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
  logger.error({ err: error }, 'Failed to start worker');
  process.exit(1);
});
