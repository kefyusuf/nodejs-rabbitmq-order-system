import { beforeEach, describe, expect, it, vi } from 'vitest';

const { queryRawMock } = vi.hoisted(() => ({ queryRawMock: vi.fn() }));

vi.mock('../../src/shared/db/prisma', () => ({
  prisma: { $queryRaw: queryRawMock, $disconnect: vi.fn() },
  disconnectPrisma: vi.fn(),
}));
vi.mock('../../src/shared/repositories/order.repository', () => ({
  orderRepository: { create: vi.fn(), findById: vi.fn(), findAll: vi.fn() },
}));
vi.mock('../../src/shared/repositories/inventory.repository', () => ({
  inventoryRepository: { list: vi.fn(), getBySku: vi.fn() },
}));

import { buildApp } from '../../src/api/app';
import { orderRepository } from '../../src/shared/repositories/order.repository';

const mockedFindAll = vi.mocked(orderRepository.findAll);

async function getToken(
  app: Awaited<ReturnType<typeof buildApp>>,
): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/auth/token',
    payload: { username: 'tester' },
  });
  return (res.json() as { token: string }).token;
}

describe('app', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryRawMock.mockResolvedValue([{ ok: 1 }]);
  });

  it('sets baseline security headers on responses', async () => {
    const app = await buildApp({ logger: false });

    const response = await app.inject({ method: 'GET', url: '/health' });

    expect(response.statusCode).toBe(200);
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBe('DENY');
    expect(response.headers['content-security-policy']).toContain(
      "default-src 'none'",
    );
    await app.close();
  });

  it('GET /ready reports database readiness only (200 up, 503 down)', async () => {
    const app = await buildApp({ logger: false });

    const up = await app.inject({ method: 'GET', url: '/ready' });
    expect(up.statusCode).toBe(200);
    expect(up.json().database).toBe(true);

    queryRawMock.mockRejectedValueOnce(new Error('db down'));
    const down = await app.inject({ method: 'GET', url: '/ready' });
    expect(down.statusCode).toBe(503);
    expect(down.json().database).toBe(false);
    await app.close();
  });

  it('POST /auth/token validates the body and expires tokens after 1h', async () => {
    const app = await buildApp({ logger: false });

    const missing = await app.inject({
      method: 'POST',
      url: '/auth/token',
      payload: {},
    });
    expect(missing.statusCode).toBe(400);

    const blank = await app.inject({
      method: 'POST',
      url: '/auth/token',
      payload: { username: '   ' },
    });
    expect(blank.statusCode).toBe(400);

    const token = await getToken(app);
    const payload = JSON.parse(
      Buffer.from(token.split('.')[1], 'base64url').toString(),
    ) as { sub: string; iat: number; exp?: number };
    expect(payload.sub).toBe('tester');
    expect(payload.exp).toBeDefined();
    expect((payload.exp ?? 0) - payload.iat).toBe(3600);
    await app.close();
  });

  it('GET /orders rejects out-of-range pagination without hitting the store', async () => {
    const app = await buildApp({ logger: false });
    const token = await getToken(app);

    for (const url of [
      '/orders?limit=0',
      '/orders?limit=1001',
      '/orders?offset=-1',
    ]) {
      const response = await app.inject({
        method: 'GET',
        url,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(400);
    }
    expect(mockedFindAll).not.toHaveBeenCalled();
    await app.close();
  });
});
