import { PrismaClient } from '@prisma/client'

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
  prismaWalInit: Promise<void> | undefined
}

export const db =
  globalForPrisma.prisma ??
  new PrismaClient({
    log:
      process.env.PRISMA_LOG_QUERIES === '1' || process.env.PRISMA_LOG_QUERIES === 'true'
        ? ['query', 'warn', 'error']
        : ['warn', 'error'],
  })

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = db

/**
 * Ensure SQLite runs in WAL mode with a 5 s busy timeout so concurrent
 * UI requests, background tasks, and telemetry writes do not collide.
 */
export function ensureSqliteWal(): Promise<void> {
  if (!globalForPrisma.prismaWalInit) {
    globalForPrisma.prismaWalInit = (async () => {
      try {
        await db.$queryRawUnsafe('PRAGMA journal_mode = WAL;')
        await db.$queryRawUnsafe('PRAGMA busy_timeout = 5000;')
        await db.$queryRawUnsafe('PRAGMA synchronous = NORMAL;')
        await db.$queryRawUnsafe('PRAGMA foreign_keys = ON;')
      } catch {
        // Non-fatal if running against a read-only or non-SQLite test harness
      }
    })()
  }
  return globalForPrisma.prismaWalInit
}

void ensureSqliteWal()
