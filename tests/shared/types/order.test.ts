import { describe, expect, it } from 'vitest';
import {
  createOrderSchema,
  inventoryReservedEventSchema,
  orderCreatedEventSchema,
} from '../../../src/shared/types/order';

const validItem = {
  productId: 'p-1',
  name: 'Keyboard',
  quantity: 1,
  unitPrice: 2500,
};

describe('createOrderSchema', () => {
  it('accepts a valid order payload', () => {
    const result = createOrderSchema.safeParse({
      customerName: 'Alice',
      items: [validItem],
    });

    expect(result.success).toBe(true);
  });

  it('rejects an empty customer name', () => {
    const result = createOrderSchema.safeParse({
      customerName: '',
      items: [validItem],
    });

    expect(result.success).toBe(false);
  });

  it('rejects an order without items', () => {
    const result = createOrderSchema.safeParse({
      customerName: 'Alice',
      items: [],
    });

    expect(result.success).toBe(false);
  });

  it('rejects negative or zero prices and quantities', () => {
    for (const override of [
      { quantity: 0 },
      { quantity: -1 },
      { quantity: 1.5 },
      { unitPrice: 0 },
      { unitPrice: -10 },
    ]) {
      const result = createOrderSchema.safeParse({
        customerName: 'Alice',
        items: [{ ...validItem, ...override }],
      });

      expect(result.success).toBe(false);
    }
  });

  it('rejects items with blank product ids or names', () => {
    for (const override of [{ productId: '' }, { name: '' }]) {
      const result = createOrderSchema.safeParse({
        customerName: 'Alice',
        items: [{ ...validItem, ...override }],
      });

      expect(result.success).toBe(false);
    }
  });

  it('rejects more than 100 line items', () => {
    const result = createOrderSchema.safeParse({
      customerName: 'Alice',
      items: Array.from({ length: 101 }, () => validItem),
    });

    expect(result.success).toBe(false);
  });

  it('rejects non-finite prices and totals beyond the storable Decimal range', () => {
    const infinite = createOrderSchema.safeParse({
      customerName: 'Alice',
      items: [{ ...validItem, unitPrice: Number.POSITIVE_INFINITY }],
    });
    expect(infinite.success).toBe(false);

    const oversized = createOrderSchema.safeParse({
      customerName: 'Alice',
      items: [{ ...validItem, quantity: 10_000, unitPrice: 1_000_000 }],
    });
    expect(oversized.success).toBe(false);
  });
});

describe('event schemas', () => {
  it('accepts well-formed saga events', () => {
    expect(
      orderCreatedEventSchema.safeParse({
        orderId: 'order-1',
        customerName: 'Alice',
        totalAmount: 2500,
        items: [validItem],
        createdAt: '2026-01-01T00:00:00.000Z',
      }).success,
    ).toBe(true);
    expect(
      inventoryReservedEventSchema.safeParse({
        orderId: 'order-1',
        customerName: 'Alice',
        totalAmount: 2500,
        items: [validItem],
      }).success,
    ).toBe(true);
  });

  it('rejects malformed saga events instead of casting them', () => {
    // A reservation-failed payload must not validate as a reserved event.
    expect(
      inventoryReservedEventSchema.safeParse({
        orderId: 'order-1',
        reason: 'out of stock',
        items: [validItem],
      }).success,
    ).toBe(false);
    expect(
      orderCreatedEventSchema.safeParse({
        orderId: 'order-1',
        customerName: 'Alice',
        items: [validItem],
        createdAt: '2026-01-01T00:00:00.000Z',
      }).success,
    ).toBe(false);
  });
});
