import { beforeEach, describe, expect, it, vi } from 'vitest';

const { deleteManyMock } = vi.hoisted(() => ({ deleteManyMock: vi.fn() }));

vi.mock('../../../src/shared/db/prisma', () => ({
  prisma: { processedMessage: { deleteMany: deleteManyMock } },
  disconnectPrisma: vi.fn(),
}));

import {
  pruneProcessedMessages,
  PROCESSED_RETENTION_MS,
} from '../../../src/shared/messaging/idempotency';

describe('pruneProcessedMessages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('deletes rows older than the retention window and returns the count', async () => {
    deleteManyMock.mockResolvedValue({ count: 7 });
    const now = new Date('2026-12-11T00:00:00.000Z');

    const pruned = await pruneProcessedMessages(now);

    expect(pruned).toBe(7);
    expect(deleteManyMock).toHaveBeenCalledTimes(1);
    const cutoff = deleteManyMock.mock.calls[0][0].where.createdAt.lt as Date;
    expect(cutoff.getTime()).toBe(now.getTime() - PROCESSED_RETENTION_MS);
  });
});
