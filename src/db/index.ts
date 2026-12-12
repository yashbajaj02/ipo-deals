import { neon, neonConfig } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-http';
import * as schema from './schema';

/**
 * Architectural Notes on Database Connection:
 * 1. Uses Neon's Serverless HTTP driver via @neondatabase/serverless.
 * 2. HTTP queries avoid exhausting PostgreSQL connection limits in ephemeral Vercel serverless lambdas.
 * 3. Connection string is read strictly from process.env.DATABASE_URL (never hardcoded).
 * 4. Built for ₹0/month free-tier operation.
 */

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  // Graceful notice during build or initial unconfigured setup
  if (process.env.NEXT_PHASE !== 'phase-production-build') {
    console.info('ℹ️ [Neon DB] DATABASE_URL is not set. Database queries require configuration in .env.local.');
  }
}

// Retry a bounded number of times while Neon wakes. Ambiguous transport and
// gateway failures are safe to retry only for reads, never for SQL writes.
neonConfig.fetchFunction = async (input: RequestInfo | URL, init?: RequestInit) => {
  const readOnly = typeof init?.body === 'string' &&
    /^\s*select\b/i.test(JSON.parse(init.body).query ?? '');
  for (const delay of [0, 500, 1_500]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    try {
      const response = await fetch(input, init);
      if (!delay || delay === 500) {
        if (readOnly && [502, 503, 504].includes(response.status)) {
          await response.body?.cancel();
          continue;
        }
        if (response.status === 400) {
          const error = await response.clone().json().catch(() => null) as { code?: string } | null;
          // PostgreSQL rejected the connection before executing any SQL.
          if (error?.code === '57P03') {
            await response.body?.cancel();
            continue;
          }
        }
      }
      return response;
    } catch (error) {
      if (!readOnly || delay === 1_500 || init?.signal?.aborted) throw error;
    }
  }
  throw new Error('Neon connection retry exhausted');
};

// Neon HTTP driver instance with fallback dummy URL to avoid build-time crashes when DATABASE_URL is unconfigured
const sql = neon(connectionString || 'postgres://placeholder:placeholder@localhost:5432/stub');

export const db = drizzle(sql, { schema });
export type DatabaseInstance = typeof db;

/**
 * Helper to check if database configuration is present
 */
export function isDatabaseConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.includes('neon.tech'));
}
