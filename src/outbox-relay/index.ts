import { closeMessaging, getChannel } from '../shared/messaging/connection.js';
import { orderEventsPublishedTotal } from '../shared/observability/metrics.js';
import { logger } from '../shared/observability/logger.js';
import { prisma } from '../shared/db/prisma.js';
import { publishMessage } from '../shared/messaging/publisher.js';
import { pruneProcessedMessages } from '../shared/messaging/idempotency.js';
import { initTracing } from '../shared/observability/tracing.js';
import { registerFaultHandlers } from '../shared/process/process.js';
import { Prisma } from '../generated/prisma/client.js';

registerFaultHandlers();
initTracing('order-outbox-relay');

const POLL_INTERVAL_MS = 1000;
const BATCH_SIZE = 50;
/** A claim older than this is considered abandoned (relay died mid-batch). */
const CLAIM_STALE_MS = 30_000;
/** Run the processed_messages retention prune roughly every hour of ticks. */
const PRUNE_EVERY_TICKS = 3600;

type OutboxRow = { id: string; type: string; payload: unknown };

/**
 * Claim a disjoint batch of unpublished rows in a SHORT transaction:
 * `FOR UPDATE SKIP LOCKED` picks rows no other replica claimed, and the
 * `claimedAt` stamp (committed immediately) is the claim. Broker I/O then
 * happens outside any transaction, so a slow broker cannot wedge the relay
 * holding row locks. Delivery stays at-least-once: a crash after publishing
 * but before marking leaves the row unpublished (reclaimable once its claim
 * goes stale) and consumers dedupe via the deterministic message id.
 */
async function claimPending(): Promise<OutboxRow[]> {
  const staleBefore = new Date(Date.now() - CLAIM_STALE_MS);
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<OutboxRow[]>(
      Prisma.sql`SELECT * FROM "Outbox" WHERE "published" = false AND ("claimedAt" IS NULL OR "claimedAt" <= ${staleBefore}) ORDER BY "createdAt" ASC LIMIT ${BATCH_SIZE} FOR UPDATE SKIP LOCKED`,
    );
    if (rows.length > 0) {
      await tx.outbox.updateMany({
        where: { id: { in: rows.map((row) => row.id) } },
        data: { claimedAt: new Date() },
      });
    }
    return rows;
  });
}

async function publishPending(): Promise<number> {
  await getChannel();

  const claimed = await claimPending();

  let published = 0;
  for (const row of claimed) {
    await publishMessage(row.type, row.payload, row.id);
    await prisma.outbox.update({
      where: { id: row.id },
      data: { published: true },
    });
    published += 1;
  }

  if (published > 0) {
    orderEventsPublishedTotal.inc(published);
    logger.info(`Outbox relay published ${published} event(s)`);
  }
  return published;
}

let timer: NodeJS.Timeout | undefined;
let inFlight: Promise<void> | null = null;
let tickCount = 0;

/**
 * Single-flight poll: if a tick is still running (slow broker/DB), skip the
 * next one instead of piling up overlapping polls.
 */
async function tick(): Promise<void> {
  if (inFlight) {
    return;
  }
  inFlight = (async () => {
    await publishPending();
    tickCount += 1;
    if (tickCount % PRUNE_EVERY_TICKS === 0) {
      const pruned = await pruneProcessedMessages();
      if (pruned > 0) {
        logger.info({ pruned }, 'Pruned processed_messages retention');
      }
    }
  })()
    .catch((error) => {
      logger.error({ err: error }, 'Outbox relay error');
    })
    .finally(() => {
      inFlight = null;
    });
  await inFlight;
}

async function main(): Promise<void> {
  await getChannel();
  logger.info('Outbox relay started');
  timer = setInterval(() => {
    void tick();
  }, POLL_INTERVAL_MS);
}

async function shutdown(signal: string): Promise<void> {
  logger.info(`Received ${signal}, shutting down gracefully...`);
  if (timer) clearInterval(timer);
  // Drain the in-flight poll so a batch is not abandoned mid-publish.
  if (inFlight) await inFlight;
  await closeMessaging();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

main().catch((error) => {
  logger.error({ err: error }, 'Failed to start outbox relay');
  process.exit(1);
});
