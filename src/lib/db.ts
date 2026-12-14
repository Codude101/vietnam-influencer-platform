import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
  sqliteConfigured: boolean | undefined;
};

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.DEBUG_PRISMA === "1" ? ["query", "error", "warn"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}

/**
 * Enables WAL mode and busy_timeout on SQLite so 300+ concurrent requests (AT-12)
 * execute smoothly without lock contention. No-op when connected to PostgreSQL.
 */
export async function ensureDbPragmas(): Promise<void> {
  if (globalForPrisma.sqliteConfigured) return;
  const url = process.env.DATABASE_URL ?? "";
  if (url.startsWith("file:")) {
    try {
      await prisma.$queryRawUnsafe("PRAGMA journal_mode = WAL;");
      await prisma.$queryRawUnsafe("PRAGMA busy_timeout = 15000;");
      await prisma.$queryRawUnsafe("PRAGMA synchronous = NORMAL;");
      globalForPrisma.sqliteConfigured = true;
    } catch {
      // Ignore if database driver does not support SQLite pragmas
    }
  } else {
    globalForPrisma.sqliteConfigured = true;
  }
}
