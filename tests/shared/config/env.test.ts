import { describe, expect, it } from 'vitest';
import { envSchema } from '../../../src/shared/config/env';

const base = {
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/orders',
  RABBITMQ_URL: 'amqp://guest:guest@localhost:5672',
};

describe('envSchema', () => {
  it('parses SMTP_SECURE "false" as false (no boolean coercion)', () => {
    expect(envSchema.parse({ ...base, SMTP_SECURE: 'false' }).SMTP_SECURE).toBe(
      false,
    );
    expect(envSchema.parse({ ...base, SMTP_SECURE: 'true' }).SMTP_SECURE).toBe(
      true,
    );
  });

  it('rejects malformed connection URLs', () => {
    expect(() =>
      envSchema.parse({ ...base, DATABASE_URL: 'not-a-url' }),
    ).toThrow();
    expect(() => envSchema.parse({ ...base, RABBITMQ_URL: '::bad' })).toThrow();
  });

  it('requires a 32+ character JWT secret in production', () => {
    expect(() =>
      envSchema.parse({
        ...base,
        NODE_ENV: 'production',
        JWT_SECRET: 'too-short',
      }),
    ).toThrow();
    expect(() =>
      envSchema.parse({
        ...base,
        NODE_ENV: 'production',
        JWT_SECRET: 'dev-insecure-change-me',
      }),
    ).toThrow();
    expect(
      envSchema.parse({
        ...base,
        NODE_ENV: 'production',
        JWT_SECRET: 'a'.repeat(32),
      }).JWT_SECRET,
    ).toHaveLength(32);
  });

  it('requires the postgres store in production', () => {
    expect(() =>
      envSchema.parse({
        ...base,
        NODE_ENV: 'production',
        JWT_SECRET: 'a'.repeat(32),
        STORE: 'in-memory',
      }),
    ).toThrow();
  });

  it('requires SMTP_HOST when MAIL_MODE is smtp', () => {
    expect(() => envSchema.parse({ ...base, MAIL_MODE: 'smtp' })).toThrow();
    expect(
      envSchema.parse({ ...base, MAIL_MODE: 'smtp', SMTP_HOST: 'smtp.local' })
        .SMTP_HOST,
    ).toBe('smtp.local');
  });
});
