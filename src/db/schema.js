import {
  pgTable,
  uuid,
  varchar,
  text,
  integer,
  timestamp,
  jsonb,
  index,
} from 'drizzle-orm/pg-core';
import { customType } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';

// ─── Custom pgvector Type ──────────────────────────────────────────────────────

/**
 * Custom Drizzle type for pgvector's `vector(n)` column.
 * Handles serialization between JS arrays and pgvector's string format.
 */
const vector = customType({
  dataType() {
    return 'vector(1024)';
  },
  toDriver(value) {
    return `[${value.join(',')}]`;
  },
  fromDriver(value) {
    if (typeof value === 'string') {
      return value
        .slice(1, -1)
        .split(',')
        .map(Number);
    }
    return value;
  },
});

// ─── Tables ────────────────────────────────────────────────────────────────────

export const books = pgTable(
  'books',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    title: varchar('title', { length: 500 }).notNull(),
    author: varchar('author', { length: 255 }).notNull(),
    fileName: varchar('file_name', { length: 500 }).notNull(),
    sourceType: varchar('source_type', { length: 20 }).notNull().default('txt'),
    fileHash: varchar('file_hash', { length: 64 }),
    embeddingModel: varchar('embedding_model', { length: 120 }),
    totalPages: integer('total_pages'),
    totalChunks: integer('total_chunks').notNull().default(0),
    status: varchar('status', { length: 30 }).notNull().default('indexed'),
    metadata: jsonb('metadata').default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('books_file_hash_idx').on(table.fileHash)]
);

export const parentChunks = pgTable(
  'parent_chunks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    parentIndex: integer('parent_index').notNull(),
    content: text('content').notNull(),
    chapter: varchar('chapter', { length: 500 }),
    pageStart: integer('page_start'),
    pageEnd: integer('page_end'),
    tokenCount: integer('token_count'),
    metadata: jsonb('metadata').default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('parent_chunks_book_idx').on(table.bookId, table.parentIndex)]
);

export const chunks = pgTable(
  'chunks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    parentId: uuid('parent_id').references(() => parentChunks.id, { onDelete: 'cascade' }),
    content: text('content').notNull(),
    contextualContent: text('contextual_content'),
    chunkIndex: integer('chunk_index').notNull(),
    pageStart: integer('page_start'),
    pageEnd: integer('page_end'),
    chapter: varchar('chapter', { length: 500 }),
    tokenCount: integer('token_count'),
    embedding: vector('embedding').notNull(),
    metadata: jsonb('metadata').default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('chunks_book_id_idx').on(table.bookId),
    index('chunks_book_chunk_idx').on(table.bookId, table.chunkIndex),
    index('chunks_parent_id_idx').on(table.parentId),
  ]
);

// ─── Relations ─────────────────────────────────────────────────────────────────

export const booksRelations = relations(books, ({ many }) => ({
  parentChunks: many(parentChunks),
  chunks: many(chunks),
}));

export const parentChunksRelations = relations(parentChunks, ({ one, many }) => ({
  book: one(books, {
    fields: [parentChunks.bookId],
    references: [books.id],
  }),
  children: many(chunks),
}));

export const chunksRelations = relations(chunks, ({ one }) => ({
  book: one(books, {
    fields: [chunks.bookId],
    references: [books.id],
  }),
  parent: one(parentChunks, {
    fields: [chunks.parentId],
    references: [parentChunks.id],
  }),
}));
