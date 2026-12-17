import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { config } from './index.js';
import * as schema from '../db/schema.js';
import { logger } from '../utils/logger.js';

const needsSsl =
  config.DATABASE_URL.includes('sslmode=require') ||
  config.DATABASE_URL.includes('neon.tech') ||
  config.DATABASE_URL.includes('supabase.');

/**
 * postgres.js client — connection pooling is handled internally.
 * Pool capped cleanly for free-tier cloud Postgres providers (Neon/Supabase).
 */
const client = postgres(config.DATABASE_URL, {
  max: config.NODE_ENV === 'production' ? 10 : 5,
  idle_timeout: 20,
  connect_timeout: 15,
  ...(needsSsl && { ssl: 'require' }),
  onnotice: () => {},
});

/**
 * Drizzle ORM instance with full schema awareness for relational queries.
 */
export const db = drizzle(client, { schema });

/**
 * Raw postgres client — used for raw SQL queries (e.g., pgvector operations).
 */
export { client };

/**
 * Verify database connectivity at startup.
 */
export async function checkConnection() {
  try {
    await client`SELECT 1`;
    logger.info('✅ Database connection established');
  } catch (error) {
    logger.fatal({ err: error }, '❌ Database connection failed');
    process.exit(1);
  }
}
