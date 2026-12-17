import 'dotenv/config';
import { ensureSchemaReady } from '../src/db/migrate.js';
import { client } from '../src/config/database.js';
import { logger } from '../src/utils/logger.js';

/**
 * Database setup script.
 * Creates pgvector extension, tables, hybrid FTS columns, and HNSW/GIN indexes.
 * Run: `npm run setup-db`
 */
async function setup() {
  try {
    await ensureSchemaReady();
    logger.info('🎉 Database setup complete!');
  } catch (error) {
    logger.error({ err: error }, '❌ Database setup failed');
    throw error;
  } finally {
    await client.end();
  }
}

setup().catch(() => process.exit(1));
