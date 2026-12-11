import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/shared/repositories/order.repository', () => ({
  orderRepository: { updateStatusWithOutbox: vi.fn() },
}));

import { orderRepository } from '../../../src/shared/repositories/order.repository';
import {
  handleInventoryFailed,
  handleInventoryReserved,
} from '../../../src/worker/handlers/inventory-events.handler';
import {
  InventoryReservedEvent,
  InventoryReservationFailedEvent,
} from '../../../src/shared/types/order';
import { OutboxEventInput } from '../../../src/shared/storage/OrderStore';

const mockedTransition = vi.mocked(orderRepository.updateStatusWithOutbox);

const items = [
  { productId: 'prod-1', name: 'Keyboard', quantity: 1, unitPrice: 500 },
];

function reservedEvent(totalAmount: number): InventoryReservedEvent {
  return { orderId: 'order-1', customerName: 'Alice', totalAmount, items };
}
function failedEvent(): InventoryReservationFailedEvent {
  return { orderId: 'order-1', reason: 'out of stock', items };
}

function eventsOf(call: unknown[]): OutboxEventInput[] {
  return call[2] as OutboxEventInput[];
}

describe('order worker (inventory saga)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mockedTransition.mockResolvedValue({
      id: 'order-1',
      customerName: 'Alice',
      items: [],
      totalAmount: 100,
      status: 'CONFIRMED',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('confirms orders within the limit and enqueues order.confirmed atomically', async () => {
    const pending = handleInventoryReserved(reservedEvent(5000));
    await vi.advanceTimersByTimeAsync(1500);
    await pending;

    expect(mockedTransition).toHaveBeenCalledTimes(1);
    const call = mockedTransition.mock.calls[0];
    expect(call[0]).toBe('order-1');
    expect(call[1]).toBe('CONFIRMED');
    const events = eventsOf(call);
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('order.confirmed');
    expect(events[0].messageId).toBe('order.confirmed:order-1');
    expect(events[0].payload).toEqual(
      expect.objectContaining({ orderId: 'order-1', status: 'CONFIRMED' }),
    );
  });

  it('fails orders above the limit, enqueues release + order.failed atomically', async () => {
    const pending = handleInventoryReserved(reservedEvent(20000));
    await vi.advanceTimersByTimeAsync(1500);
    await pending;

    expect(mockedTransition).toHaveBeenCalledTimes(1);
    const call = mockedTransition.mock.calls[0];
    expect(call[1]).toBe('FAILED');
    const events = eventsOf(call);
    expect(events.map((e) => e.type)).toEqual([
      'inventory.release',
      'order.failed',
    ]);
    expect(events[0].payload).toEqual(
      expect.objectContaining({ orderId: 'order-1', items }),
    );
    expect(events[1].messageId).toBe('order.failed:order-1');
  });

  it('marks the order FAILED and enqueues order.failed when reservation failed', async () => {
    await handleInventoryFailed(failedEvent());

    const call = mockedTransition.mock.calls[0];
    expect(call[0]).toBe('order-1');
    expect(call[1]).toBe('FAILED');
    expect(eventsOf(call)[0].type).toBe('order.failed');
  });

  it('propagates repository failures to the caller', async () => {
    mockedTransition.mockRejectedValue(new Error('db down'));

    const pending = handleInventoryReserved(reservedEvent(100));
    const expectation = expect(pending).rejects.toThrow('db down');
    await vi.advanceTimersByTimeAsync(1500);
    await expectation;
  });
});
