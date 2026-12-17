import { client } from '../config/database.js';
import { logger } from '../utils/logger.js';

/**
 * Idempotently ensures PostgreSQL has pgvector, pg_trgm, parent-child tables,
 * weighted tsvector FTS (chapter A + content B, excluding repeated book/author boilerplate),
 * and HNSW + GIN + trigram + composite indexes without dropping existing data.
 */
export async function ensureSchemaReady() {
  logger.info('🔧 Checking and upgrading database schema...');

  await client`CREATE EXTENSION IF NOT EXISTS vector`;
  await client`CREATE EXTENSION IF NOT EXISTS pg_trgm`;

  await client`
    CREATE TABLE IF NOT EXISTS books (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      title VARCHAR(500) NOT NULL,
      author VARCHAR(255) NOT NULL,
      file_name VARCHAR(500) NOT NULL,
      source_type VARCHAR(20) NOT NULL DEFAULT 'txt',
      file_hash VARCHAR(64),
      embedding_model VARCHAR(120),
      total_pages INTEGER,
      total_chunks INTEGER NOT NULL DEFAULT 0,
      status VARCHAR(30) NOT NULL DEFAULT 'indexed',
      metadata JSONB DEFAULT '{}',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await client`ALTER TABLE books ADD COLUMN IF NOT EXISTS source_type VARCHAR(20) NOT NULL DEFAULT 'txt'`;
  await client`ALTER TABLE books ADD COLUMN IF NOT EXISTS file_hash VARCHAR(64)`;
  await client`ALTER TABLE books ADD COLUMN IF NOT EXISTS embedding_model VARCHAR(120)`;
  await client`ALTER TABLE books ADD COLUMN IF NOT EXISTS total_pages INTEGER`;
  await client`ALTER TABLE books ADD COLUMN IF NOT EXISTS status VARCHAR(30) NOT NULL DEFAULT 'indexed'`;
  await client`ALTER TABLE books ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'`;

  await client`
    CREATE TABLE IF NOT EXISTS parent_chunks (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      book_id UUID NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      parent_index INTEGER NOT NULL,
      content TEXT NOT NULL,
      chapter VARCHAR(500),
      page_start INTEGER,
      page_end INTEGER,
      token_count INTEGER,
      metadata JSONB DEFAULT '{}',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await client`
    CREATE TABLE IF NOT EXISTS chunks (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      book_id UUID NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      parent_id UUID REFERENCES parent_chunks(id) ON DELETE CASCADE,
      content TEXT NOT NULL,
      contextual_content TEXT,
      chunk_index INTEGER NOT NULL,
      page_start INTEGER,
      page_end INTEGER,
      chapter VARCHAR(500),
      token_count INTEGER,
      embedding vector(1024) NOT NULL,
      metadata JSONB DEFAULT '{}',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await client`ALTER TABLE chunks ADD COLUMN IF NOT EXISTS parent_id UUID REFERENCES parent_chunks(id) ON DELETE CASCADE`;
  await client`ALTER TABLE chunks ADD COLUMN IF NOT EXISTS contextual_content TEXT`;
  await client`ALTER TABLE chunks ADD COLUMN IF NOT EXISTS page_start INTEGER`;
  await client`ALTER TABLE chunks ADD COLUMN IF NOT EXISTS page_end INTEGER`;
  await client`ALTER TABLE chunks ADD COLUMN IF NOT EXISTS chapter VARCHAR(500)`;
  await client`ALTER TABLE chunks ADD COLUMN IF NOT EXISTS token_count INTEGER`;

  // Ensure search_vector uses weighted chapter (A) + clean content (B), never repeated book/author header
  await client`
    DO $$
    DECLARE
      expr text;
    BEGIN
      SELECT pg_get_expr(adbin, adrelid)
      INTO expr
      FROM pg_attrdef d
      JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
      WHERE d.adrelid = 'chunks'::regclass AND a.attname = 'search_vector';

      IF expr IS NULL THEN
        ALTER TABLE chunks
        ADD COLUMN search_vector tsvector
        GENERATED ALWAYS AS (
          setweight(to_tsvector('english', coalesce(chapter, '')), 'A') ||
          setweight(to_tsvector('english', content), 'B')
        ) STORED;
      ELSIF expr LIKE '%contextual_content%' THEN
        DROP INDEX IF EXISTS chunks_search_vector_idx;
        ALTER TABLE chunks DROP COLUMN search_vector;
        ALTER TABLE chunks
        ADD COLUMN search_vector tsvector
        GENERATED ALWAYS AS (
          setweight(to_tsvector('english', coalesce(chapter, '')), 'A') ||
          setweight(to_tsvector('english', content), 'B')
        ) STORED;
      END IF;
    END $$;
  `;

  await client`CREATE INDEX IF NOT EXISTS books_file_hash_idx ON books(file_hash)`;
  await client`CREATE INDEX IF NOT EXISTS parent_chunks_book_idx ON parent_chunks(book_id, parent_index)`;
  await client`CREATE INDEX IF NOT EXISTS chunks_book_id_idx ON chunks(book_id)`;
  await client`CREATE INDEX IF NOT EXISTS chunks_book_chunk_idx ON chunks(book_id, chunk_index)`;
  await client`CREATE INDEX IF NOT EXISTS chunks_parent_id_idx ON chunks(parent_id)`;
  await client`CREATE INDEX IF NOT EXISTS chunks_search_vector_idx ON chunks USING GIN (search_vector)`;
  await client`CREATE INDEX IF NOT EXISTS chunks_content_trgm_idx ON chunks USING GIN (content gin_trgm_ops)`;
  await client`
    CREATE INDEX IF NOT EXISTS chunks_embedding_idx
    ON chunks
    USING hnsw (embedding vector_cosine_ops)
    WITH (m = 16, ef_construction = 64)
  `;

  logger.info('✅ Database schema and indexes verified');
}
