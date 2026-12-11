import { createHash } from 'node:crypto';
import { ConsumeMessage } from 'amqplib';
import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../db/prisma.js';

export function getMessageId(message: ConsumeMessage): string {
  if (message.properties.messageId) {
    return message.properties.messageId;
  }
  return createHash('sha256').update(message.content).digest('hex');
}

export function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

/**
 * Claim a message id after successful handling. Returns false when another
 * consumer already claimed it (duplicate delivery).
 */
export async function markProcessed(
  messageId: string,
  queue: string,
): Promise<boolean> {
  try {
    await prisma.processedMessage.create({ data: { messageId, queue } });
    return true;
  } catch (error) {
    if (isUniqueViolation(error)) {
      return false;
    }
    throw error;
  }
}

export async function isAlreadyProcessed(messageId: string): Promise<boolean> {
  const existing = await prisma.processedMessage.findUnique({
    where: { messageId },
  });
  return existing !== null;
}

/**
 * Retention for the idempotency ledger: rows older than the redelivery
 * horizon (retries + reconnect replays happen within minutes; the DLQ
 * inspection window is days) are deleted so the table cannot grow forever.
 * Returns the number of pruned rows.
 */
export const PROCESSED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export async function pruneProcessedMessages(
  now: Date = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - PROCESSED_RETENTION_MS);
  const result = await prisma.processedMessage.deleteMany({
    where: { createdAt: { lt: cutoff } },
  });
  return result.count;
}
