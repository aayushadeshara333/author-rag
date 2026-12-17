import { createHash } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { extname } from 'node:path';
import { eq } from 'drizzle-orm';
import { config } from '../config/index.js';
import { db } from '../config/database.js';
import { books, parentChunks, chunks } from '../db/schema.js';
import { readTextFile, readBinaryFile } from '../utils/file-reader.js';
import { extractPdfPages } from './pdf.service.js';
import { chunkDocumentHierarchical } from './chunker.service.js';
import { embedDocuments } from './embedding.service.js';
import { logger } from '../utils/logger.js';

// Track live ingestion progress per bookId for instant status polling
const liveIngestionProgress = new Map();

/**
 * Return current ingestion progress/status for a book.
 */
export async function getBookIngestionStatus(bookId) {
  const [book] = await db
    .select({
      id: books.id,
      title: books.title,
      author: books.author,
      fileName: books.fileName,
      sourceType: books.sourceType,
      totalPages: books.totalPages,
      totalChunks: books.totalChunks,
      status: books.status,
      metadata: books.metadata,
    })
    .from(books)
    .where(eq(books.id, bookId))
    .limit(1);

  if (!book) return null;

  const live = liveIngestionProgress.get(bookId);
  return {
    bookId: book.id,
    title: book.title,
    author: book.author,
    fileName: book.fileName,
    sourceType: book.sourceType,
    totalPages: book.totalPages,
    totalChunks: book.totalChunks,
    status: book.status,
    chunksEmbedded: live?.chunksEmbedded ?? (book.status === 'indexed' ? book.totalChunks : 0),
    stage: live?.stage ?? (book.status === 'indexed' ? 'Complete' : book.status),
    errorMessage: live?.errorMessage ?? book.metadata?.errorMessage ?? null,
    elapsedSeconds: live?.elapsedSeconds ?? null,
  };
}

/**
 * Full synchronous ingestion pipeline for a file on disk (.txt, .md, or .pdf) — used by CLI seed.js.
 */
export async function ingestDocument({ filePath, title, author, replaceExisting = false }) {
  const ext = extname(filePath).toLowerCase();

  if (ext === '.pdf') {
    const { buffer, fileName } = await readBinaryFile(filePath);
    return ingestUploadedFile({
      buffer,
      originalName: fileName,
      mimeType: 'application/pdf',
      title,
      author,
      replaceExisting,
    });
  }

  const startTime = Date.now();
  logger.info({ filePath, title, author }, '📚 Starting text document ingestion');

  let { content, fileName, buffer } = await readTextFile(filePath);
  const fileHash = sha256(buffer);
  buffer = null;

  await handleDuplicateCheck({ fileHash, fileName, replaceExisting });

  const { parents, children } = chunkDocumentHierarchical({
    rawText: content,
    title,
    author,
  });
  content = null;

  return persistBookSync({
    title,
    author,
    fileName,
    sourceType: ext === '.md' ? 'md' : 'txt',
    fileHash,
    totalPages: null,
    parents,
    children,
    startTime,
  });
}

/**
 * Non-blocking upload ingestion for HTTP requests:
 * 1. Reads temp file, extracts PDF/text structure, chunks parent+child, and deletes temp file (<1s).
 * 2. Inserts a `books` row with `status='processing'` (preventing concurrent duplicate uploads).
 * 3. Starts background embedding + chunk persistence and returns immediately with `202` metadata.
 */
export async function startAsyncUploadedIngestion({
  tempFilePath,
  originalName,
  mimeType,
  title,
  author,
  replaceExisting = false,
}) {
  const startTime = Date.now();
  let buffer = null;

  try {
    buffer = await readFile(tempFilePath);
  } finally {
    await unlink(tempFilePath).catch(() => {});
  }

  const prepared = await parseAndPrepareUpload({
    buffer,
    originalName,
    mimeType,
    title,
    author,
    replaceExisting,
  });
  buffer = null;

  const { bookMeta, parents, children } = prepared;

  const [book] = await db
    .insert(books)
    .values({
      title: bookMeta.title,
      author: bookMeta.author,
      fileName: bookMeta.fileName,
      sourceType: bookMeta.sourceType,
      fileHash: bookMeta.fileHash,
      embeddingModel: config.EMBEDDING_MODEL,
      totalPages: bookMeta.totalPages,
      totalChunks: children.length,
      status: 'processing',
      metadata: bookMeta.metadata,
    })
    .returning();

  liveIngestionProgress.set(book.id, {
    chunksEmbedded: 0,
    totalChunks: children.length,
    stage: 'Generating embeddings...',
  });

  // Fire background indexing without blocking the HTTP upload response
  void completeBackgroundIndexing({
    bookId: book.id,
    parents,
    children,
    existingMetadata: bookMeta.metadata,
    startTime,
  });

  return {
    bookId: book.id,
    title: book.title,
    author: book.author,
    fileName: book.fileName,
    sourceType: book.sourceType,
    embeddingModel: book.embeddingModel,
    totalPages: book.totalPages,
    parentChunksCreated: parents.length,
    chunksCreated: children.length,
    detectedChaptersCount: bookMeta.metadata.detectedChaptersCount,
    status: 'processing',
  };
}

async function completeBackgroundIndexing({
  bookId,
  parents,
  children,
  existingMetadata,
  startTime,
}) {
  try {
    const textsToEmbed = children.map((c) => c.contextualContent || c.content);
    const embeddings = await embedDocuments(textsToEmbed, {
      onProgress: ({ completed, total }) => {
        liveIngestionProgress.set(bookId, {
          chunksEmbedded: completed,
          totalChunks: total,
          stage: `Embedding passages (${completed}/${total})...`,
        });
      },
    });

    liveIngestionProgress.set(bookId, {
      chunksEmbedded: children.length,
      totalChunks: children.length,
      stage: 'Saving index to PostgreSQL...',
    });

    await db.transaction(async (tx) => {
      const parentIdByIndex = new Map();
      const BATCH_SIZE = 50;

      for (let i = 0; i < parents.length; i += BATCH_SIZE) {
        const batch = parents.slice(i, i + BATCH_SIZE).map((p) => ({
          bookId,
          parentIndex: p.index,
          content: p.content,
          chapter: p.chapter,
          pageStart: p.pageStart,
          pageEnd: p.pageEnd,
          tokenCount: p.tokenCount,
          metadata: p.metadata,
        }));
        const inserted = await tx
          .insert(parentChunks)
          .values(batch)
          .returning({ id: parentChunks.id, parentIndex: parentChunks.parentIndex });
        for (const row of inserted) {
          parentIdByIndex.set(row.parentIndex, row.id);
        }
      }

      const chunkRecords = children.map((chunk, i) => ({
        bookId,
        parentId: parentIdByIndex.get(chunk.parentIndex) || null,
        content: chunk.content,
        contextualContent: chunk.contextualContent,
        chunkIndex: chunk.index,
        pageStart: chunk.pageStart,
        pageEnd: chunk.pageEnd,
        chapter: chunk.chapter,
        tokenCount: chunk.tokenCount,
        embedding: embeddings[i],
        metadata: chunk.metadata,
      }));

      for (let i = 0; i < chunkRecords.length; i += BATCH_SIZE) {
        await tx.insert(chunks).values(chunkRecords.slice(i, i + BATCH_SIZE));
      }

      await tx
        .update(books)
        .set({ status: 'indexed' })
        .where(eq(books.id, bookId));
    });

    const elapsed = Number(((Date.now() - startTime) / 1000).toFixed(2));
    liveIngestionProgress.set(bookId, {
      chunksEmbedded: children.length,
      totalChunks: children.length,
      stage: 'Complete',
      elapsedSeconds: elapsed,
    });

    logger.info(
      {
        bookId,
        parentChunksCreated: parents.length,
        chunksCreated: children.length,
        elapsedSeconds: elapsed,
      },
      '✅ Background document indexing complete'
    );

    setTimeout(() => liveIngestionProgress.delete(bookId), 5 * 60 * 1000).unref?.();
  } catch (error) {
    logger.error({ err: error, bookId }, '❌ Background document indexing failed');
    liveIngestionProgress.set(bookId, {
      chunksEmbedded: 0,
      totalChunks: children.length,
      stage: 'Failed',
      errorMessage: error.message,
    });
    await db
      .update(books)
      .set({
        status: 'failed',
        metadata: { ...existingMetadata, errorMessage: error.message },
      })
      .where(eq(books.id, bookId))
      .catch(() => {});
  }
}

/**
 * Synchronous upload ingestion helper (used for direct buffer ingestion / tests).
 */
export async function ingestUploadedFile({
  buffer,
  originalName,
  mimeType,
  title,
  author,
  replaceExisting = false,
}) {
  const startTime = Date.now();
  const prepared = await parseAndPrepareUpload({
    buffer,
    originalName,
    mimeType,
    title,
    author,
    replaceExisting,
  });
  // eslint-disable-next-line no-param-reassign
  buffer = null;

  return persistBookSync({
    ...prepared.bookMeta,
    parents: prepared.parents,
    children: prepared.children,
    startTime,
  });
}

async function parseAndPrepareUpload({
  buffer,
  originalName,
  mimeType,
  title,
  author,
  replaceExisting,
}) {
  const ext = extname(originalName || '').toLowerCase();
  const isPdf = mimeType === 'application/pdf' || ext === '.pdf';

  logger.info(
    { originalName, sizeBytes: buffer.length, isPdf, title, author },
    '📚 Parsing uploaded document'
  );

  const fileHash = sha256(buffer);
  await handleDuplicateCheck({ fileHash, fileName: originalName, replaceExisting });

  let hierarchy;
  let totalPages = null;
  let pdfMetadata = {};
  let markdownLength = 0;
  let boilerplatePagesSkipped = 0;

  if (isPdf) {
    const extracted = await extractPdfPages(buffer);
    totalPages = extracted.totalPages;
    pdfMetadata = extracted.pdfMetadata;
    markdownLength = extracted.markdown.length;
    boilerplatePagesSkipped = extracted.boilerplatePagesSkipped;

    hierarchy = chunkDocumentHierarchical({
      pages: extracted.pages,
      title,
      author,
    });
  } else {
    const content = buffer.toString('utf-8');
    if (!content.trim()) {
      const err = new Error('Uploaded text file is empty.');
      err.statusCode = 400;
      throw err;
    }
    markdownLength = content.length;
    hierarchy = chunkDocumentHierarchical({
      rawText: content,
      title,
      author,
    });
  }

  if (!hierarchy.children.length) {
    const err = new Error('Document produced zero indexable text chunks.');
    err.statusCode = 422;
    throw err;
  }

  const { parents, children } = hierarchy;
  const detectedChapters = [...new Set(parents.map((p) => p.chapter).filter(Boolean))];
  const toc = [];
  const seenChapters = new Set();
  for (const p of parents) {
    if (p.chapter && !seenChapters.has(p.chapter)) {
      seenChapters.add(p.chapter);
      toc.push({ chapter: p.chapter, pageStart: p.pageStart, parentIndex: p.index });
    }
  }

  const avgChunkSize = Math.round(
    children.reduce((sum, c) => sum + c.content.length, 0) / children.length
  );

  return {
    parents,
    children,
    bookMeta: {
      title: title.trim(),
      author: author.trim(),
      fileName: originalName || `${title}.pdf`,
      sourceType: isPdf ? 'pdf' : 'txt',
      fileHash,
      totalPages,
      metadata: {
        ingestionVersion: 4,
        format: 'markdown-hierarchical',
        hierarchical: true,
        parentChunksCount: parents.length,
        embeddingModel: config.EMBEDDING_MODEL,
        avgChunkSize,
        markdownLength,
        boilerplatePagesSkipped,
        detectedChaptersCount: detectedChapters.length,
        detectedChapters: detectedChapters.slice(0, 60),
        tableOfContents: toc.slice(0, 80),
        pdfMetadata,
      },
    },
  };
}

async function handleDuplicateCheck({ fileHash, fileName, replaceExisting }) {
  const existingByHash = await db
    .select({ id: books.id, title: books.title, author: books.author, status: books.status })
    .from(books)
    .where(eq(books.fileHash, fileHash))
    .limit(1);

  if (existingByHash.length > 0) {
    const match = existingByHash[0];
    if (replaceExisting || match.status === 'failed') {
      logger.info(
        { existingBookId: match.id, status: match.status },
        'Replacing previously indexed/failed book with matching file hash'
      );
      await db.delete(books).where(eq(books.id, match.id));
      return;
    }
    const err = new Error(
      match.status === 'processing'
        ? `"${match.title}" is currently being indexed. Please wait for it to finish.`
        : `This file is already indexed as "${match.title}" by ${match.author}.`
    );
    err.statusCode = 409;
    err.existingBook = match;
    throw err;
  }

  if (replaceExisting && fileName) {
    const existingByName = await db
      .select({ id: books.id })
      .from(books)
      .where(eq(books.fileName, fileName));

    for (const row of existingByName) {
      logger.info({ existingBookId: row.id, fileName }, 'Replacing legacy indexed book by fileName');
      await db.delete(books).where(eq(books.id, row.id));
    }
  }
}

async function persistBookSync({
  title,
  author,
  fileName,
  sourceType,
  fileHash,
  totalPages,
  metadata = {},
  parents,
  children,
  startTime,
}) {
  const textsToEmbed = children.map((c) => c.contextualContent || c.content);
  const embeddings = await embedDocuments(textsToEmbed);

  const result = await db.transaction(async (tx) => {
    const [book] = await tx
      .insert(books)
      .values({
        title,
        author,
        fileName,
        sourceType,
        fileHash,
        embeddingModel: config.EMBEDDING_MODEL,
        totalPages,
        totalChunks: children.length,
        status: 'indexed',
        metadata,
      })
      .returning();

    const parentIdByIndex = new Map();
    const BATCH_SIZE = 50;

    for (let i = 0; i < parents.length; i += BATCH_SIZE) {
      const batch = parents.slice(i, i + BATCH_SIZE).map((p) => ({
        bookId: book.id,
        parentIndex: p.index,
        content: p.content,
        chapter: p.chapter,
        pageStart: p.pageStart,
        pageEnd: p.pageEnd,
        tokenCount: p.tokenCount,
        metadata: p.metadata,
      }));
      const inserted = await tx
        .insert(parentChunks)
        .values(batch)
        .returning({ id: parentChunks.id, parentIndex: parentChunks.parentIndex });
      for (const row of inserted) {
        parentIdByIndex.set(row.parentIndex, row.id);
      }
    }

    const chunkRecords = children.map((chunk, i) => ({
      bookId: book.id,
      parentId: parentIdByIndex.get(chunk.parentIndex) || null,
      content: chunk.content,
      contextualContent: chunk.contextualContent,
      chunkIndex: chunk.index,
      pageStart: chunk.pageStart,
      pageEnd: chunk.pageEnd,
      chapter: chunk.chapter,
      tokenCount: chunk.tokenCount,
      embedding: embeddings[i],
      metadata: chunk.metadata,
    }));

    for (let i = 0; i < chunkRecords.length; i += BATCH_SIZE) {
      await tx.insert(chunks).values(chunkRecords.slice(i, i + BATCH_SIZE));
    }

    return book;
  });

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(2);
  logger.info(
    {
      bookId: result.id,
      parentChunksCreated: parents.length,
      chunksCreated: children.length,
      totalPages,
      embeddingModel: config.EMBEDDING_MODEL,
      elapsedSeconds: elapsed,
    },
    '✅ Hierarchical document ingestion complete'
  );

  return {
    bookId: result.id,
    title: result.title,
    author: result.author,
    fileName: result.fileName,
    sourceType: result.sourceType,
    embeddingModel: result.embeddingModel,
    totalPages: result.totalPages,
    parentChunksCreated: parents.length,
    chunksCreated: children.length,
    detectedChaptersCount: metadata.detectedChaptersCount || 0,
    elapsedSeconds: parseFloat(elapsed),
  };
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}
