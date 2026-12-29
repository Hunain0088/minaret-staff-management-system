import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, Prisma } from './generated/prisma/client.js';
import { env } from './env.js';

export const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: env.DATABASE_URL, max: env.DEPLOYMENT === 'cloud' ? 8 : 15, connectionTimeoutMillis: 30_000 }),
  // When hundreds of people check out at the same second, the last ones wait a few seconds for their turn. They must not be turned away.
  transactionOptions: { maxWait: 30_000, timeout: 30_000 } });
export type Tx = Prisma.TransactionClient;
export { Prisma };

/** Serialises work on one subject (an employee, a user) for the length of the transaction. */
export async function lock(tx: Tx, key: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

/** True when the error is a violation of a unique/exclusion constraint. */
export function isConflict(e: unknown): boolean {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return true;
  const text = String((e as Error)?.message ?? '') + JSON.stringify((e as { meta?: unknown })?.meta ?? '');
  return /23505|23P01|exclusion constraint|unique constraint/i.test(text);
}
