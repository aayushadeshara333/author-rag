import { Router } from 'express';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../config/database.js';
import { books } from '../db/schema.js';
import { getBookIngestionStatus } from '../services/ingestion.service.js';
import { getChunkContext } from '../services/retrieval.service.js';

const router = Router();

const uuidParamSchema = z.string().uuid('Invalid book ID');

// ─── GET /api/books ────────────────────────────────────────────────────────────

router.get('/', async (_req, res, next) => {
  try {
    const rows = await db
      .select({
        id: books.id,
        title: books.title,
        author: books.author,
        fileName: books.fileName,
        sourceType: books.sourceType,
        embeddingModel: books.embeddingModel,
        totalPages: books.totalPages,
        totalChunks: books.totalChunks,
        status: books.status,
        metadata: books.metadata,
        createdAt: books.createdAt,
      })
      .from(books)
      .orderBy(desc(books.createdAt));

    res.json({ success: true, data: rows });
  } catch (error) {
    next(error);
  }
});

// ─── GET /api/books/:id ────────────────────────────────────────────────────────

router.get('/:id', async (req, res, next) => {
  try {
    const parsedId = uuidParamSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      return res.status(400).json({ success: false, error: { message: 'Invalid book ID' } });
    }

    const [book] = await db
      .select()
      .from(books)
      .where(eq(books.id, parsedId.data))
      .limit(1);

    if (!book) {
      return res.status(404).json({ success: false, error: { message: 'Book not found' } });
    }

    res.json({ success: true, data: book });
  } catch (error) {
    next(error);
  }
});

// ─── GET /api/books/:id/status ─────────────────────────────────────────────────

router.get('/:id/status', async (req, res, next) => {
  try {
    const parsedId = uuidParamSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      return res.status(400).json({ success: false, error: { message: 'Invalid book ID' } });
    }

    const status = await getBookIngestionStatus(parsedId.data);
    if (!status) {
      return res.status(404).json({ success: false, error: { message: 'Book not found' } });
    }

    res.json({ success: true, data: status });
  } catch (error) {
    next(error);
  }
});

// ─── GET /api/books/:id/chunks/:chunkIndex/context ─────────────────────────────

router.get('/:id/chunks/:chunkIndex/context', async (req, res, next) => {
  try {
    const parsedId = uuidParamSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      return res.status(400).json({ success: false, error: { message: 'Invalid book ID' } });
    }

    const chunkIndex = Number.parseInt(req.params.chunkIndex, 10);
    if (!Number.isFinite(chunkIndex) || chunkIndex < 0) {
      return res.status(400).json({ success: false, error: { message: 'Invalid chunkIndex' } });
    }

    const radius = Math.min(3, Math.max(1, Number.parseInt(req.query.radius || '1', 10) || 1));
    const context = await getChunkContext(parsedId.data, chunkIndex, radius);

    res.json({
      success: true,
      data: {
        bookId: parsedId.data,
        targetChunkIndex: context.targetChunkIndex,
        chunks: context.chunks,
      },
    });
  } catch (error) {
    next(error);
  }
});

// ─── DELETE /api/books/:id ─────────────────────────────────────────────────────

router.delete('/:id', async (req, res, next) => {
  try {
    const parsedId = uuidParamSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      return res.status(400).json({ success: false, error: { message: 'Invalid book ID' } });
    }

    const [deleted] = await db
      .delete(books)
      .where(eq(books.id, parsedId.data))
      .returning({ id: books.id, title: books.title });

    if (!deleted) {
      return res.status(404).json({ success: false, error: { message: 'Book not found' } });
    }

    res.json({
      success: true,
      data: deleted,
      message: `"${deleted.title}" removed from library`,
    });
  } catch (error) {
    next(error);
  }
});

export default router;
