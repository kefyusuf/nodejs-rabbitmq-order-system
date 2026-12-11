import {
  InventoryReservedEvent,
  InventoryReservationFailedEvent,
  OrderProcessedEvent,
} from '../../shared/types/order.js';
import { resolveOrderStatus } from '../../shared/domain/order.js';
import { orderRepository } from '../../shared/repositories/order.repository.js';
import { OutboxEventInput } from '../../shared/storage/OrderStore.js';
import { ROUTING_KEYS } from '../../shared/messaging/constants.js';
import { logger } from '../../shared/observability/logger.js';
import { trace } from '@opentelemetry/api';

const PROCESSING_DELAY_MS = 1500;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const tracer = trace.getTracer('order-worker');

/**
 * Stock was reserved successfully. Apply the business rule (total amount cap);
 * the status change and the resulting saga events (confirm, or release +
 * fail) are written atomically via the transactional outbox — the relay
 * publishes them, so a crash cannot lose the downstream event.
 */
export async function handleInventoryReserved(
  event: InventoryReservedEvent,
): Promise<void> {
  await tracer.startActiveSpan('handleInventoryReserved', async (span) => {
    span.setAttribute('order.id', event.orderId);
    try {
      // Log the order id only — customer names are PII and stay out of logs.
      logger.info({ orderId: event.orderId }, 'Processing reserved order');

      await sleep(PROCESSING_DELAY_MS);

      const status = resolveOrderStatus(event.totalAmount);
      const processedEvent: OrderProcessedEvent = {
        orderId: event.orderId,
        status,
        processedAt: new Date().toISOString(),
      };

      const events: OutboxEventInput[] =
        status === 'CONFIRMED'
          ? [
              {
                type: ROUTING_KEYS.ORDER_CONFIRMED,
                payload: processedEvent,
                messageId: `order.confirmed:${event.orderId}`,
              },
            ]
          : [
              // Business rule rejected the order after stock was reserved:
              // release it (compensation) and fail the order, atomically.
              {
                type: ROUTING_KEYS.INVENTORY_RELEASE,
                payload: {
                  orderId: event.orderId,
                  items: event.items,
                },
                messageId: `inventory.release:${event.orderId}`,
              },
              {
                type: ROUTING_KEYS.ORDER_FAILED,
                payload: processedEvent,
                messageId: `order.failed:${event.orderId}`,
              },
            ];

      await orderRepository.updateStatusWithOutbox(
        event.orderId,
        status,
        events,
      );

      logger.info({ orderId: event.orderId, status }, 'Order processed');
    } finally {
      span.end();
    }
  });
}

/** Stock reservation failed (e.g. out of stock) — mark the order FAILED. */
export async function handleInventoryFailed(
  event: InventoryReservationFailedEvent,
): Promise<void> {
  await tracer.startActiveSpan('handleInventoryFailed', async (span) => {
    span.setAttribute('order.id', event.orderId);
    try {
      logger.warn(
        { orderId: event.orderId, reason: event.reason },
        'Order failed reservation',
      );

      const processedEvent: OrderProcessedEvent = {
        orderId: event.orderId,
        status: 'FAILED',
        processedAt: new Date().toISOString(),
      };

      await orderRepository.updateStatusWithOutbox(event.orderId, 'FAILED', [
        {
          type: ROUTING_KEYS.ORDER_FAILED,
          payload: processedEvent,
          messageId: `order.failed:${event.orderId}`,
        },
      ]);
    } finally {
      span.end();
    }
  });
}
