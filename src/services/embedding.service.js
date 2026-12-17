import { config } from '../config/index.js';
import { createEmbeddings } from './ai-client.service.js';
import { logger } from '../utils/logger.js';

const BATCH_SIZE = 16;
const CONCURRENCY = 3;
const DEFAULT_BOOK_QUERY_INSTRUCTION =
  'Given a natural language question about a book, retrieve relevant passages from the book that answer the question';

function isQwenEmbeddingModel() {
  return /qwen3-embedding/i.test(config.EMBEDDING_MODEL);
}

/**
 * Format a search query for instruction-aware models like Qwen3-Embedding-0.6B.
 */
export function formatQueryForEmbedding(queryText, instruction = DEFAULT_BOOK_QUERY_INSTRUCTION) {
  if (!isQwenEmbeddingModel()) return queryText;
  return `Instruct: ${instruction}\nQuery: ${queryText}`;
}

/**
 * Embed a single search query (applying Qwen3's Instruct prefix when active).
 */
export async function embedQuery(queryText, instruction, options = {}) {
  const formatted = formatQueryForEmbedding(queryText, instruction);
  const [vec] = await embedDocuments([formatted], options);
  return vec;
}

/**
 * Embed one or more search queries in a single batch (applying Qwen3's Instruct prefix).
 */
export async function embedQueries(queries, instruction, options = {}) {
  if (!queries.length) return [];
  const formatted = queries.map((q) => formatQueryForEmbedding(q, instruction));
  return embedDocuments(formatted, options);
}

/**
 * Embed a single document or raw text (without query instruction prefix).
 */
export async function embedText(text, options = {}) {
  const result = await embedDocuments([text], options);
  return result[0];
}

/**
 * Embed document passages in bounded-concurrency batches (without query instruction prefix).
 * Preserves exact input order and emits progress updates via optional onProgress callback.
 */
export async function embedDocuments(texts, { signal, onProgress } = {}) {
  if (!texts.length) return [];

  const batches = [];
  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    batches.push({
      batchIndex: batches.length,
      texts: texts.slice(i, i + BATCH_SIZE),
    });
  }

  const batchResults = new Array(batches.length);
  let nextIdx = 0;
  let completedTexts = 0;

  logger.info(
    {
      totalTexts: texts.length,
      totalBatches: batches.length,
      concurrency: CONCURRENCY,
      provider: config.AI_PROVIDER,
      model: config.EMBEDDING_MODEL,
    },
    'Starting batch embedding'
  );

  async function worker() {
    while (true) {
      if (signal?.aborted) {
        const abortErr = new Error('Embedding aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      }

      const current = nextIdx++;
      if (current >= batches.length) return;

      const batch = batches[current];
      const embeddings = await createEmbeddings(batch.texts, { signal });
      batchResults[batch.batchIndex] = embeddings;

      completedTexts += batch.texts.length;
      if (onProgress) {
        onProgress({ completed: Math.min(completedTexts, texts.length), total: texts.length });
      }
    }
  }

  const workerCount = Math.min(CONCURRENCY, batches.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const allEmbeddings = batchResults.flat();

  logger.info(
    { totalEmbeddings: allEmbeddings.length, dimensions: allEmbeddings[0]?.length },
    'Batch embedding complete'
  );

  return allEmbeddings;
}

/**
 * Alias for document batch embedding (kept for compatibility).
 */
export async function embedBatch(texts, options = {}) {
  return embedDocuments(texts, options);
}
