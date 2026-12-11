import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/shared/repositories/inventory.repository', () => ({
  inventoryRepository: {
    reserve: vi.fn(),
    release: vi.fn(),
    enqueueReservationFailed: vi.fn(),
  },
  InsufficientStockError: class extends Error {
    constructor(
      public sku: string,
      public requested: number,
      public available: number,
    ) {
      super('InsufficientStockError');
    }
  },
  UnknownSkuError: class extends Error {
    constructor(public sku: string) {
      super(`Unknown SKU: ${sku}`);
    }
  },
}));

import {
  inventoryRepository,
  InsufficientStockError,
  UnknownSkuError,
} from '../../../src/shared/repositories/inventory.repository';
import {
  handleOrderCreated,
  handleRelease,
} from '../../../src/inventory-worker/handlers/inventory.handler';
import {
  OrderCreatedEvent,
  InventoryReleaseEvent,
} from '../../../src/shared/types/order';

const mockedReserve = vi.mocked(inventoryRepository.reserve);
const mockedRelease = vi.mocked(inventoryRepository.release);
const mockedEnqueueFailed = vi.mocked(
  inventoryRepository.enqueueReservationFailed,
);

const items = [
  { productId: 'prod-1', name: 'Keyboard', quantity: 2, unitPrice: 500 },
];

function orderCreated(): OrderCreatedEvent {
  return {
    orderId: 'order-1',
    customerName: 'Alice',
    totalAmount: 1000,
    items,
    createdAt: new Date().toISOString(),
  };
}

describe('inventory worker handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedReserve.mockResolvedValue('reserved');
    mockedRelease.mockResolvedValue(undefined);
    mockedEnqueueFailed.mockResolvedValue(undefined);
  });

  it('reserves stock with the reserved event enqueued in the same transaction', async () => {
    await handleOrderCreated(orderCreated());

    expect(mockedReserve).toHaveBeenCalledWith(
      'order-1',
      items,
      expect.objectContaining({ orderId: 'order-1', totalAmount: 1000 }),
    );
    expect(mockedEnqueueFailed).not.toHaveBeenCalled();
  });

  it('enqueues inventory.reservation.failed when stock is insufficient', async () => {
    mockedReserve.mockRejectedValue(new InsufficientStockError('prod-1', 2, 0));

    await handleOrderCreated(orderCreated());

    expect(mockedEnqueueFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        orderId: 'order-1',
        reason: expect.any(String),
        items,
      }),
    );
  });

  it('enqueues inventory.reservation.failed for unknown SKUs', async () => {
    mockedReserve.mockRejectedValue(new UnknownSkuError('prod-unknown'));

    await handleOrderCreated(orderCreated());

    expect(mockedEnqueueFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        orderId: 'order-1',
        reason: expect.stringContaining('prod-unknown'),
      }),
    );
  });

  it('rethrows transient failures so the consumer can retry', async () => {
    mockedReserve.mockRejectedValue(new Error('db down'));

    await expect(handleOrderCreated(orderCreated())).rejects.toThrow('db down');
    expect(mockedEnqueueFailed).not.toHaveBeenCalled();
  });

  it('releases stock on a release event', async () => {
    const event: InventoryReleaseEvent = { orderId: 'order-1', items };
    await handleRelease(event);

    expect(mockedRelease).toHaveBeenCalledWith('order-1', items);
  });
});
