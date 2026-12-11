import {
  inventoryRepository,
  InsufficientStockError,
  UnknownSkuError,
} from '../../shared/repositories/inventory.repository.js';
import {
  InventoryReleaseEvent,
  InventoryReservationFailedEvent,
  InventoryReservedEvent,
  OrderCreatedEvent,
} from '../../shared/types/order.js';
import { logger } from '../../shared/observability/logger.js';
import { trace } from '@opentelemetry/api';

const tracer = trace.getTracer('inventory-worker');

/**
 * Reserve stock for a newly created order. The `inventory.reserved` event is
 * enqueued in the outbox inside the reservation transaction (see
 * `inventoryRepository.reserve`), so the relay publishes it at-least-once
 * even if this process dies right after committing. Business failures
 * (insufficient stock / unknown SKU) enqueue `inventory.reservation.failed`
 * the same way. Transient infrastructure errors are rethrown so the
 * consumer can retry.
 */
export async function handleOrderCreated(
  event: OrderCreatedEvent,
): Promise<void> {
  await tracer.startActiveSpan('reserveStock', async (span) => {
    span.setAttribute('order.id', event.orderId);
    try {
      const reserved: InventoryReservedEvent = {
        orderId: event.orderId,
        customerName: event.customerName,
        totalAmount: event.totalAmount,
        items: event.items,
      };
      const result = await inventoryRepository.reserve(
        event.orderId,
        event.items,
        reserved,
      );
      logger.info(
        { orderId: event.orderId, result },
        'Reserved stock for order',
      );
    } catch (error) {
      const isBusinessFailure =
        error instanceof InsufficientStockError ||
        error instanceof UnknownSkuError;

      if (!isBusinessFailure) {
        // DB / broker trouble must not permanently fail the order.
        throw error;
      }

      const reason = error.message;
      const failed: InventoryReservationFailedEvent = {
        orderId: event.orderId,
        reason,
        items: event.items,
      };
      await inventoryRepository.enqueueReservationFailed(failed);
      logger.warn(
        { orderId: event.orderId, reason },
        'Stock reservation failed for order',
      );
    } finally {
      span.end();
    }
  });
}

/** Release previously reserved stock (compensation). */
export async function handleRelease(
  event: InventoryReleaseEvent,
): Promise<void> {
  await inventoryRepository.release(event.orderId, event.items);
  logger.info({ orderId: event.orderId }, 'Released stock for order');
}
