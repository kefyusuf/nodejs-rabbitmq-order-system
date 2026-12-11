import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/shared/db/prisma', () => ({
  prisma: {},
  disconnectPrisma: vi.fn(),
}));

import { aggregateLines } from '../../../src/shared/repositories/inventory.repository';

function item(productId: string, quantity: number) {
  return { productId, name: productId, quantity, unitPrice: 10 };
}

describe('aggregateLines', () => {
  it('sums duplicate SKUs so availability is checked against the total', () => {
    // 6 + 6 against 10 available must be seen as one request for 12,
    // not two requests for 6 that each pass the stock check.
    expect(aggregateLines([item('prod-1', 6), item('prod-1', 6)])).toEqual([
      { sku: 'prod-1', quantity: 12 },
    ]);
  });

  it('keeps distinct SKUs separate and returns them sorted', () => {
    expect(
      aggregateLines([item('prod-2', 1), item('prod-1', 2), item('prod-2', 3)]),
    ).toEqual([
      { sku: 'prod-1', quantity: 2 },
      { sku: 'prod-2', quantity: 4 },
    ]);
  });
});
