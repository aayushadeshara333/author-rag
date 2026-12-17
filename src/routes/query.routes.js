import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { retrieveChunks } from '../services/retrieval.service.js';
import { generateAnswer, generateAnswerStream } from '../services/llm.service.js';
import { logger } from '../utils/logger.js';

const router = Router();

const historyItemSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().trim().min(1).max(4000),
});

const querySchema = z.object({
  question: z.string().trim().min(1, 'question is required').max(2000),
  bookId: z.string().uuid().optional().nullable(),
  history: z.array(historyItemSchema).max(10).optional(),
  topK: z.number().int().min(1).max(20).optional(),
  threshold: z.number().min(0).max(1).optional(),
  useExpansion: z.boolean().optional(),
  useRerank: z.boolean().optional(),
  expandNeighbors: z.boolean().optional(),
});

function formatSources(chunks) {
  return chunks.map((c) => ({
    chunkId: c.id,
    bookId: c.bookId,
    bookTitle: c.bookTitle,
    bookAuthor: c.bookAuthor,
    content: c.content,
    matchedSnippet: c.matchedSnippet || null,
    isParentPromoted: Boolean(c.isParentPromoted),
    chunkIndex: c.chunkIndex,
    pageStart: c.pageStart,
    pageEnd: c.pageEnd,
    chapter: c.chapter,
    similarityScore: c.similarity,
    ftsScore: c.ftsScore,
    rrfScore: c.rrfScore,
    rerankScore: c.rerankScore,
    matchType: c.matchType,
  }));
}

// ─── POST /api/query ───────────────────────────────────────────────────────────

router.post('/', validate(querySchema), async (req, res, next) => {
  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) abortController.abort();
  });

  try {
    const {
      question,
      bookId,
      topK,
      threshold,
      useExpansion,
      useRerank,
      expandNeighbors,
    } = req.body;

    logger.info({ question: question.slice(0, 100), bookId: bookId || 'all' }, 'Query request received');

    // Treat every question as a fresh standalone query with no prior chat context
    const { chunks, meta: retrievalMeta } = await retrieveChunks({
      question,
      bookId: bookId || null,
      history: [],
      topK,
      threshold: threshold ?? null,
      useExpansion,
      useRerank,
      expandNeighbors,
      signal: abortController.signal,
    });

    const { answer, model, tokensUsed } = await generateAnswer({
      question,
      chunks,
      history: [],
      signal: abortController.signal,
    });

    if (res.writableEnded) return;

    res.status(200).json({
      success: true,
      data: {
        answer,
        sources: formatSources(chunks),
        meta: {
          model,
          tokensUsed,
          chunksRetrieved: chunks.length,
          ...retrievalMeta,
        },
      },
    });
  } catch (error) {
    if (error?.name === 'AbortError') return;
    next(error);
  }
});

// ─── POST /api/query/stream ────────────────────────────────────────────────────

router.post('/stream', validate(querySchema), async (req, res, next) => {
  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) abortController.abort();
  });

  try {
    const {
      question,
      bookId,
      topK,
      threshold,
      useExpansion,
      useRerank,
      expandNeighbors,
    } = req.body;

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendEvent = (event, data) => {
      if (res.writableEnded || abortController.signal.aborted) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    // Treat every question as a fresh standalone query with no prior chat context
    const { chunks, meta: retrievalMeta } = await retrieveChunks({
      question,
      bookId: bookId || null,
      history: [],
      topK,
      threshold: threshold ?? null,
      useExpansion,
      useRerank,
      expandNeighbors,
      signal: abortController.signal,
    });

    sendEvent('sources', {
      sources: formatSources(chunks),
      retrievalMeta,
    });

    const { model, tokensUsed } = await generateAnswerStream({
      question,
      chunks,
      history: [],
      signal: abortController.signal,
      onToken: (token) => sendEvent('token', { token }),
    });

    sendEvent('done', {
      meta: {
        model,
        tokensUsed,
        chunksRetrieved: chunks.length,
        ...retrievalMeta,
      },
    });

    if (!res.writableEnded) res.end();
  } catch (error) {
    if (error?.name === 'AbortError' || abortController.signal.aborted) {
      if (!res.writableEnded) res.end();
      return;
    }
    if (!res.headersSent) {
      return next(error);
    }
    res.write(`event: error\ndata: ${JSON.stringify({ message: error.message })}\n\n`);
    res.end();
  }
});

export default router;
