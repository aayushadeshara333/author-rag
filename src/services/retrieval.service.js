import { client } from '../config/database.js';
import { config } from '../config/index.js';
import { completeChat, extractJson, rerankCrossEncoder } from './ai-client.service.js';
import { embedQueries } from './embedding.service.js';
import { logger } from '../utils/logger.js';

const BGE_MIN_RAW_SCORE = 0.04;

/**
 * Production hybrid + hierarchical retrieval pipeline:
 * 1. Validate scoped book existence & embedding-model compatibility
 * 2. Multi-turn aware Query Analysis & Expansion
 * 3. 4-leg PostgreSQL Hybrid Search on crisp child chunks:
 *    - Primary dense vector (pgvector HNSW iterative scan)
 *    - Alt-query dense vector
 *    - Weighted GIN tsvector FTS (chapter A + content B)
 *    - pg_trgm similarity fallback when FTS hits are sparse
 * 4. Reciprocal Rank Fusion (RRF)
 * 5. Cross-encoder reranking (@cf/baai/bge-reranker-base on Cloudflare, LLM fallback on Mistral)
 * 6. Small-to-Big Parent Promotion (deduplicated by parent_id with full parent passage context)
 */
export async function retrieveChunks({
  question,
  bookId = null,
  history = [],
  topK = config.TOP_K,
  threshold = null,
  useExpansion = config.QUERY_EXPANSION_ENABLED,
  useRerank = config.RERANK_ENABLED,
  expandNeighbors = true,
  signal,
}) {
  const startMs = Date.now();
  const safeTopK = Math.min(20, Math.max(1, topK || config.TOP_K));
  const candidateLimit = Math.max(config.RERANK_CANDIDATES, safeTopK * 4, 24);
  const vectorFloor = threshold !== null ? Math.min(threshold, 0.35) : 0.22;

  if (bookId) {
    const [targetBook] = await client`
      SELECT id, title, status, embedding_model AS "embeddingModel"
      FROM books
      WHERE id = ${bookId}
      LIMIT 1
    `;
    if (!targetBook) {
      const err = new Error('Selected book was not found in the library.');
      err.statusCode = 404;
      throw err;
    }
    if (targetBook.status === 'processing') {
      const err = new Error(`"${targetBook.title}" is still being indexed. Please try again in a few seconds.`);
      err.statusCode = 409;
      throw err;
    }
    if (targetBook.status === 'failed') {
      const err = new Error(`"${targetBook.title}" failed to index. Please delete and re-upload it.`);
      err.statusCode = 422;
      throw err;
    }
    if (targetBook.embeddingModel && targetBook.embeddingModel !== config.EMBEDDING_MODEL) {
      const err = new Error(
        `"${targetBook.title}" was indexed with "${targetBook.embeddingModel}", which is incompatible with the active embedding model "${config.EMBEDDING_MODEL}". Please re-index this book first.`
      );
      err.statusCode = 409;
      throw err;
    }
  }

  logger.info(
    {
      question: question.slice(0, 120),
      bookId,
      historyTurns: history.length,
      topK: safeTopK,
      embeddingModel: config.EMBEDDING_MODEL,
      useExpansion,
      useRerank,
    },
    'Starting hybrid hierarchical retrieval'
  );

  // Step 1: Multi-turn Query Analysis & Expansion
  const rewriteStart = Date.now();
  const queryPlan = useExpansion
    ? await analyzeQuery(question, { history, signal })
    : {
        cleanQuestion: question,
        semanticQuery: question,
        altQuery: null,
        keywords: extractFallbackKeywords(question),
      };
  const rewriteMs = Date.now() - rewriteStart;

  const queriesToEmbed = [queryPlan.cleanQuestion || question];
  if (
    queryPlan.semanticQuery &&
    queryPlan.semanticQuery.toLowerCase() !== queriesToEmbed[0].toLowerCase()
  ) {
    queriesToEmbed.push(queryPlan.semanticQuery);
  }

  // Step 2: Embed queries in one batch
  const embedStart = Date.now();
  const embeddings = await embedQueries(queriesToEmbed, undefined, { signal });
  const embedMs = Date.now() - embedStart;

  const primaryVec = `[${embeddings[0].join(',')}]`;
  const altVec = embeddings[1] ? `[${embeddings[1].join(',')}]` : null;

  // Step 3: 4-leg Hybrid Search inside transaction
  const dbStart = Date.now();
  const { vectorRows, altVectorRows, ftsRows, trgmRows } = await client.begin(async (tx) => {
    await tx`SET LOCAL hnsw.iterative_scan = relaxed_order`;
    await tx`SET LOCAL hnsw.ef_search = 120`;

    const vecLimit = Math.max(28, candidateLimit);

    const vRows = bookId
      ? await tx`
          SELECT
            c.id, c.book_id AS "bookId", c.parent_id AS "parentId",
            b.title AS "bookTitle", b.author AS "bookAuthor",
            c.content, c.chunk_index AS "chunkIndex", c.page_start AS "pageStart",
            c.page_end AS "pageEnd", c.chapter, c.metadata,
            p.content AS "parentContent", p.parent_index AS "parentIndex",
            p.page_start AS "parentPageStart", p.page_end AS "parentPageEnd",
            p.chapter AS "parentChapter",
            1 - (c.embedding <=> ${primaryVec}::vector) AS similarity
          FROM chunks c
          JOIN books b ON b.id = c.book_id
          LEFT JOIN parent_chunks p ON p.id = c.parent_id
          WHERE c.book_id = ${bookId}
            AND (b.embedding_model = ${config.EMBEDDING_MODEL} OR b.embedding_model IS NULL)
            AND 1 - (c.embedding <=> ${primaryVec}::vector) >= ${vectorFloor}
          ORDER BY c.embedding <=> ${primaryVec}::vector ASC
          LIMIT ${vecLimit}
        `
      : await tx`
          SELECT
            c.id, c.book_id AS "bookId", c.parent_id AS "parentId",
            b.title AS "bookTitle", b.author AS "bookAuthor",
            c.content, c.chunk_index AS "chunkIndex", c.page_start AS "pageStart",
            c.page_end AS "pageEnd", c.chapter, c.metadata,
            p.content AS "parentContent", p.parent_index AS "parentIndex",
            p.page_start AS "parentPageStart", p.page_end AS "parentPageEnd",
            p.chapter AS "parentChapter",
            1 - (c.embedding <=> ${primaryVec}::vector) AS similarity
          FROM chunks c
          JOIN books b ON b.id = c.book_id
          LEFT JOIN parent_chunks p ON p.id = c.parent_id
          WHERE (b.embedding_model = ${config.EMBEDDING_MODEL} OR b.embedding_model IS NULL)
            AND 1 - (c.embedding <=> ${primaryVec}::vector) >= ${vectorFloor}
          ORDER BY c.embedding <=> ${primaryVec}::vector ASC
          LIMIT ${vecLimit}
        `;

    let aRows = [];
    if (altVec) {
      aRows = bookId
        ? await tx`
            SELECT
              c.id, c.book_id AS "bookId", c.parent_id AS "parentId",
              b.title AS "bookTitle", b.author AS "bookAuthor",
              c.content, c.chunk_index AS "chunkIndex", c.page_start AS "pageStart",
              c.page_end AS "pageEnd", c.chapter, c.metadata,
              p.content AS "parentContent", p.parent_index AS "parentIndex",
              p.page_start AS "parentPageStart", p.page_end AS "parentPageEnd",
              p.chapter AS "parentChapter",
              1 - (c.embedding <=> ${altVec}::vector) AS similarity
            FROM chunks c
            JOIN books b ON b.id = c.book_id
            LEFT JOIN parent_chunks p ON p.id = c.parent_id
            WHERE c.book_id = ${bookId}
              AND (b.embedding_model = ${config.EMBEDDING_MODEL} OR b.embedding_model IS NULL)
              AND 1 - (c.embedding <=> ${altVec}::vector) >= ${vectorFloor}
            ORDER BY c.embedding <=> ${altVec}::vector ASC
            LIMIT 16
          `
        : await tx`
            SELECT
              c.id, c.book_id AS "bookId", c.parent_id AS "parentId",
              b.title AS "bookTitle", b.author AS "bookAuthor",
              c.content, c.chunk_index AS "chunkIndex", c.page_start AS "pageStart",
              c.page_end AS "pageEnd", c.chapter, c.metadata,
              p.content AS "parentContent", p.parent_index AS "parentIndex",
              p.page_start AS "parentPageStart", p.page_end AS "parentPageEnd",
              p.chapter AS "parentChapter",
              1 - (c.embedding <=> ${altVec}::vector) AS similarity
            FROM chunks c
            JOIN books b ON b.id = c.book_id
            LEFT JOIN parent_chunks p ON p.id = c.parent_id
            WHERE (b.embedding_model = ${config.EMBEDDING_MODEL} OR b.embedding_model IS NULL)
              AND 1 - (c.embedding <=> ${altVec}::vector) >= ${vectorFloor}
            ORDER BY c.embedding <=> ${altVec}::vector ASC
            LIMIT 16
          `;
    }

    const ftsQueryStr = buildOrTsQuery(queryPlan.keywords || question);
    let fRows = [];
    if (ftsQueryStr) {
      fRows = bookId
        ? await tx`
            SELECT
              c.id, c.book_id AS "bookId", c.parent_id AS "parentId",
              b.title AS "bookTitle", b.author AS "bookAuthor",
              c.content, c.chunk_index AS "chunkIndex", c.page_start AS "pageStart",
              c.page_end AS "pageEnd", c.chapter, c.metadata,
              p.content AS "parentContent", p.parent_index AS "parentIndex",
              p.page_start AS "parentPageStart", p.page_end AS "parentPageEnd",
              p.chapter AS "parentChapter",
              1 - (c.embedding <=> ${primaryVec}::vector) AS similarity,
              ts_rank_cd(c.search_vector, to_tsquery('english', ${ftsQueryStr})) AS fts_rank
            FROM chunks c
            JOIN books b ON b.id = c.book_id
            LEFT JOIN parent_chunks p ON p.id = c.parent_id
            WHERE c.book_id = ${bookId}
              AND c.search_vector @@ to_tsquery('english', ${ftsQueryStr})
            ORDER BY fts_rank DESC
            LIMIT 25
          `
        : await tx`
            SELECT
              c.id, c.book_id AS "bookId", c.parent_id AS "parentId",
              b.title AS "bookTitle", b.author AS "bookAuthor",
              c.content, c.chunk_index AS "chunkIndex", c.page_start AS "pageStart",
              c.page_end AS "pageEnd", c.chapter, c.metadata,
              p.content AS "parentContent", p.parent_index AS "parentIndex",
              p.page_start AS "parentPageStart", p.page_end AS "parentPageEnd",
              p.chapter AS "parentChapter",
              1 - (c.embedding <=> ${primaryVec}::vector) AS similarity,
              ts_rank_cd(c.search_vector, to_tsquery('english', ${ftsQueryStr})) AS fts_rank
            FROM chunks c
            JOIN books b ON b.id = c.book_id
            LEFT JOIN parent_chunks p ON p.id = c.parent_id
            WHERE (b.embedding_model = ${config.EMBEDDING_MODEL} OR b.embedding_model IS NULL)
              AND c.search_vector @@ to_tsquery('english', ${ftsQueryStr})
            ORDER BY fts_rank DESC
            LIMIT 25
          `;
    }

    // Leg 4: pg_trgm fallback for rare proper nouns / typos when FTS returns few results
    let tRows = [];
    const trgmProbe = (queryPlan.keywords || question).trim().slice(0, 80);
    if (fRows.length < 5 && trgmProbe.length >= 4) {
      tRows = bookId
        ? await tx`
            SELECT
              c.id, c.book_id AS "bookId", c.parent_id AS "parentId",
              b.title AS "bookTitle", b.author AS "bookAuthor",
              c.content, c.chunk_index AS "chunkIndex", c.page_start AS "pageStart",
              c.page_end AS "pageEnd", c.chapter, c.metadata,
              p.content AS "parentContent", p.parent_index AS "parentIndex",
              p.page_start AS "parentPageStart", p.page_end AS "parentPageEnd",
              p.chapter AS "parentChapter",
              1 - (c.embedding <=> ${primaryVec}::vector) AS similarity,
              word_similarity(${trgmProbe}, c.content) AS trgm_rank
            FROM chunks c
            JOIN books b ON b.id = c.book_id
            LEFT JOIN parent_chunks p ON p.id = c.parent_id
            WHERE c.book_id = ${bookId}
              AND word_similarity(${trgmProbe}, c.content) >= 0.35
            ORDER BY trgm_rank DESC
            LIMIT 10
          `
        : await tx`
            SELECT
              c.id, c.book_id AS "bookId", c.parent_id AS "parentId",
              b.title AS "bookTitle", b.author AS "bookAuthor",
              c.content, c.chunk_index AS "chunkIndex", c.page_start AS "pageStart",
              c.page_end AS "pageEnd", c.chapter, c.metadata,
              p.content AS "parentContent", p.parent_index AS "parentIndex",
              p.page_start AS "parentPageStart", p.page_end AS "parentPageEnd",
              p.chapter AS "parentChapter",
              1 - (c.embedding <=> ${primaryVec}::vector) AS similarity,
              word_similarity(${trgmProbe}, c.content) AS trgm_rank
            FROM chunks c
            JOIN books b ON b.id = c.book_id
            LEFT JOIN parent_chunks p ON p.id = c.parent_id
            WHERE (b.embedding_model = ${config.EMBEDDING_MODEL} OR b.embedding_model IS NULL)
              AND word_similarity(${trgmProbe}, c.content) >= 0.35
            ORDER BY trgm_rank DESC
            LIMIT 10
          `;
    }

    return { vectorRows: vRows, altVectorRows: aRows, ftsRows: fRows, trgmRows: tRows };
  });
  const dbMs = Date.now() - dbStart;

  // Step 4: Reciprocal Rank Fusion (RRF) on child chunks
  const fused = fuseWithRRF({ vectorRows, altVectorRows, ftsRows, trgmRows });
  const topCandidates = fused.slice(0, candidateLimit);

  if (!topCandidates.length) {
    return {
      chunks: [],
      meta: {
        rewrittenQuery: queryPlan.semanticQuery,
        altQuery: queryPlan.altQuery,
        keywords: queryPlan.keywords,
        candidatesEvaluated: 0,
        latencyMs: Date.now() - startMs,
        timings: { rewriteMs, embedMs, dbMs, rerankMs: 0 },
      },
    };
  }

  // Step 5: Precision Cross-Encoder Reranking using clean filler-free query (never guessed definitions)
  const rerankStart = Date.now();
  const rerankQuery = queryPlan.semanticQuery || queryPlan.cleanQuestion || question;
  let rankedChildren;
  if (useRerank) {
    rankedChildren = await rerankCandidates(
      rerankQuery,
      topCandidates,
      { signal }
    );
  } else {
    rankedChildren = topCandidates.filter(
      (c) => threshold === null || c.similarity >= threshold
    );
  }
  const rerankMs = Date.now() - rerankStart;

  // Step 6: Small-to-Big Parent Promotion & Deduplication
  const promoted = promoteToParentPassages(rankedChildren, safeTopK);

  // Attach neighbor snippets only for non-parent-promoted legacy chunks
  if (expandNeighbors && promoted.some((c) => !c.isParentPromoted)) {
    await attachNeighborSnippets(promoted.filter((c) => !c.isParentPromoted));
  }

  const latencyMs = Date.now() - startMs;
  logger.info(
    {
      vectorHits: vectorRows.length,
      ftsHits: ftsRows.length,
      trgmHits: trgmRows.length,
      fusedCount: fused.length,
      rerankedPassing: rankedChildren.length,
      returned: promoted.length,
      topRerank: promoted[0]?.rerankScore,
      topSim: promoted[0]?.similarity,
      timings: { rewriteMs, embedMs, dbMs, rerankMs },
      latencyMs,
    },
    'Hybrid hierarchical retrieval complete'
  );

  return {
    chunks: promoted,
    meta: {
      rewrittenQuery: queryPlan.semanticQuery,
      altQuery: queryPlan.altQuery,
      keywords: queryPlan.keywords,
      candidatesEvaluated: topCandidates.length,
      latencyMs,
      timings: { rewriteMs, embedMs, dbMs, rerankMs },
    },
  };
}

/**
 * Deduplicate child hits by parent_id and promote each winning hit
 * to its full Parent Passage while preserving the matched child snippet.
 */
function promoteToParentPassages(rankedChildren, topK) {
  const result = [];
  const seenParents = new Set();

  for (const child of rankedChildren) {
    if (child.parentId) {
      if (seenParents.has(child.parentId)) continue;
      seenParents.add(child.parentId);

      result.push({
        ...child,
        matchedSnippet: child.content,
        content: child.parentContent || child.content,
        pageStart: child.parentPageStart ?? child.pageStart,
        pageEnd: child.parentPageEnd ?? child.pageEnd,
        chapter: child.parentChapter ?? child.chapter,
        isParentPromoted: Boolean(child.parentContent),
      });
    } else {
      result.push({
        ...child,
        matchedSnippet: child.content,
        isParentPromoted: false,
      });
    }

    if (result.length >= topK) break;
  }

  return result;
}

/**
 * Fetch surrounding context for the UI "+ Expand context" button.
 * Uses adjacent parent_chunks when the book uses hierarchical indexing,
 * falling back to adjacent chunks for legacy flat books.
 */
export async function getChunkContext(bookId, chunkIndex, radius = 1) {
  const [target] = await client`
    SELECT c.id, c.parent_id AS "parentId", p.parent_index AS "parentIndex"
    FROM chunks c
    LEFT JOIN parent_chunks p ON p.id = c.parent_id
    WHERE c.book_id = ${bookId} AND c.chunk_index = ${chunkIndex}
    LIMIT 1
  `;

  if (target?.parentId && target.parentIndex !== null && target.parentIndex !== undefined) {
    const minP = Math.max(0, target.parentIndex - radius);
    const maxP = target.parentIndex + radius;
    const rows = await client`
      SELECT
        p.id,
        p.book_id AS "bookId",
        p.content,
        p.parent_index AS "chunkIndex",
        p.page_start AS "pageStart",
        p.page_end AS "pageEnd",
        p.chapter
      FROM parent_chunks p
      WHERE p.book_id = ${bookId}
        AND p.parent_index BETWEEN ${minP} AND ${maxP}
      ORDER BY p.parent_index ASC
    `;
    return {
      targetChunkIndex: target.parentIndex,
      chunks: rows,
    };
  }

  const minIdx = Math.max(0, chunkIndex - radius);
  const maxIdx = chunkIndex + radius;
  const rows = await client`
    SELECT
      c.id,
      c.book_id AS "bookId",
      c.content,
      c.chunk_index AS "chunkIndex",
      c.page_start AS "pageStart",
      c.page_end AS "pageEnd",
      c.chapter
    FROM chunks c
    WHERE c.book_id = ${bookId}
      AND c.chunk_index BETWEEN ${minIdx} AND ${maxIdx}
    ORDER BY c.chunk_index ASC
  `;
  return {
    targetChunkIndex: chunkIndex,
    chunks: rows,
  };
}

function fuseWithRRF({ vectorRows, altVectorRows, ftsRows, trgmRows = [] }) {
  const K = 50;
  const map = new Map();

  const ensureEntry = (row) => {
    if (!map.has(row.id)) {
      map.set(row.id, {
        id: row.id,
        bookId: row.bookId,
        parentId: row.parentId || null,
        parentIndex: row.parentIndex ?? null,
        parentContent: row.parentContent || null,
        parentPageStart: row.parentPageStart ?? null,
        parentPageEnd: row.parentPageEnd ?? null,
        parentChapter: row.parentChapter ?? null,
        bookTitle: row.bookTitle,
        bookAuthor: row.bookAuthor,
        content: row.content,
        chunkIndex: row.chunkIndex,
        pageStart: row.pageStart ?? row.metadata?.pageStart ?? null,
        pageEnd: row.pageEnd ?? row.metadata?.pageEnd ?? null,
        chapter: row.chapter ?? row.metadata?.chapter ?? null,
        metadata: row.metadata || {},
        similarity: parseFloat(Number(row.similarity || 0).toFixed(4)),
        ftsScore: 0,
        rrfScore: 0,
        rerankScore: null,
        hits: new Set(),
      });
    }
    return map.get(row.id);
  };

  vectorRows.forEach((row, idx) => {
    const entry = ensureEntry(row);
    entry.rrfScore += 1.0 / (K + idx + 1);
    entry.hits.add('vector');
  });

  altVectorRows.forEach((row, idx) => {
    const entry = ensureEntry(row);
    entry.rrfScore += 0.55 / (K + idx + 1);
    entry.hits.add('vector');
  });

  ftsRows.forEach((row, idx) => {
    const entry = ensureEntry(row);
    entry.ftsScore = parseFloat(Number(row.fts_rank || 0).toFixed(4));
    entry.rrfScore += 0.85 / (K + idx + 1);
    entry.hits.add('lexical');
  });

  trgmRows.forEach((row, idx) => {
    const entry = ensureEntry(row);
    entry.ftsScore = Math.max(entry.ftsScore, parseFloat(Number(row.trgm_rank || 0).toFixed(4)));
    entry.rrfScore += 0.5 / (K + idx + 1);
    entry.hits.add('lexical');
  });

  return [...map.values()]
    .map((entry) => {
      const matchType =
        entry.hits.has('vector') && entry.hits.has('lexical')
          ? 'hybrid'
          : entry.hits.has('lexical')
          ? 'lexical'
          : 'vector';
      return {
        ...entry,
        rrfScore: parseFloat(entry.rrfScore.toFixed(5)),
        matchType,
        hits: undefined,
      };
    })
    .sort((a, b) => b.rrfScore - a.rrfScore);
}

async function analyzeQuery(question, { history = [], signal } = {}) {
  const trimmed = question.trim();
  const hasHistory = Array.isArray(history) && history.length > 0;

  if (!hasHistory && trimmed.split(/\s+/).length <= 4) {
    return {
      cleanQuestion: trimmed,
      semanticQuery: trimmed,
      altQuery: null,
      keywords: extractFallbackKeywords(trimmed),
    };
  }

  const recentHistoryBlock = hasHistory
    ? `RECENT CONVERSATION:\n${history
        .slice(-4)
        .map((h) => `${h.role.toUpperCase()}: ${h.content.slice(0, 260)}`)
        .join('\n')}\n\n`
    : '';

  try {
    const response = await completeChat({
      model: config.RERANK_MODEL,
      temperature: 0,
      maxTokens: 220,
      jsonMode: true,
      timeoutMs: 10000,
      signal,
      messages: [
        {
          role: 'system',
          content: `You normalize search queries for a book RAG system. NEVER guess, define, or invent explanations from outside knowledge (for example, do NOT guess what "1 percent rule" means).
Output ONLY valid JSON (no markdown fences) with keys:
- "cleanQuestion": the user's question with spelling typos fixed and any pronouns ("it", "that", "he") resolved from recent conversation. Keep the user's exact concepts and intent.
- "searchQuery": a short neutral keyword/topic search phrase (strip filler like "what did the author convey/say", keep numbers/terms intact).
- "keywords": array of 3-6 specific content words, numbers, or proper nouns for full-text search (no stopwords).`,
        },
        { role: 'user', content: `${recentHistoryBlock}CURRENT QUESTION: ${trimmed}` },
      ],
    });

    const rawParsed = extractJson(response.content);
    const parsed = rawParsed?.response && typeof rawParsed.response === 'object' ? rawParsed.response : rawParsed;
    const cleanQuestion =
      typeof parsed.cleanQuestion === 'string' && parsed.cleanQuestion.trim()
        ? parsed.cleanQuestion.trim()
        : trimmed;
    const searchQuery =
      typeof parsed.searchQuery === 'string' && parsed.searchQuery.trim()
        ? parsed.searchQuery.trim()
        : cleanQuestion;
    return {
      cleanQuestion,
      semanticQuery: searchQuery,
      altQuery: null,
      keywords: Array.isArray(parsed.keywords)
        ? parsed.keywords.filter((k) => typeof k === 'string' && k.trim()).join(' ')
        : extractFallbackKeywords(cleanQuestion),
    };
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') throw err;
    logger.warn({ err }, 'Query expansion failed; falling back to raw query');
    return {
      cleanQuestion: trimmed,
      semanticQuery: trimmed,
      altQuery: null,
      keywords: extractFallbackKeywords(trimmed),
    };
  }
}

async function rerankCandidates(question, candidates, { signal } = {}) {
  // Primary path: dedicated cross-encoder (@cf/baai/bge-reranker-base) on Cloudflare
  if (config.AI_PROVIDER === 'cloudflare') {
    try {
      const texts = candidates.map((c) => {
        const prefix = c.chapter ? `${c.chapter}: ` : '';
        return `${prefix}${c.content}`.slice(0, 1200);
      });

      const scores = await rerankCrossEncoder({ query: question, texts, signal });
      const scoreMap = new Map(scores.map((s) => [s.id, s]));

      return candidates
        .map((c, idx) => {
          const entry = scoreMap.get(idx);
          return {
            ...c,
            rawRerankScore: entry ? entry.rawScore : 0,
            rerankScore: entry ? entry.normalizedScore : 0,
          };
        })
        .filter((c) => c.rawRerankScore >= BGE_MIN_RAW_SCORE)
        .sort((a, b) => b.rawRerankScore - a.rawRerankScore || b.rrfScore - a.rrfScore);
    } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError') throw err;
      logger.warn({ err }, 'BGE cross-encoder rerank failed; falling back to RRF');
      return candidates;
    }
  }

  // Fallback path for non-Cloudflare providers: LLM listwise scorer
  try {
    const formatted = candidates
      .map((c, idx) => `[${idx}] (${c.bookTitle})\n${c.content.slice(0, 800)}`)
      .join('\n\n');

    const response = await completeChat({
      model: config.RERANK_MODEL,
      temperature: 0,
      maxTokens: 700,
      jsonMode: true,
      timeoutMs: 15000,
      signal,
      messages: [
        {
          role: 'system',
          content: `Rate each candidate [0..N] from 0 to 10 on how directly it answers the question. Output ONLY JSON: { "rankings": [ { "idx": 0, "score": 8.5 } ] }`,
        },
        { role: 'user', content: `QUESTION: ${question}\n\nCANDIDATES:\n${formatted}` },
      ],
    });

    const rawParsed = extractJson(response.content);
    const rankings = rawParsed?.rankings || rawParsed?.response?.rankings || [];
    const scoreMap = new Map();
    if (Array.isArray(rankings)) {
      for (const item of rankings) {
        const idxNum = Number(item?.idx);
        const scoreNum = Number(item?.score);
        if (Number.isFinite(idxNum) && Number.isFinite(scoreNum)) {
          scoreMap.set(idxNum, Math.max(0, Math.min(10, scoreNum)));
        }
      }
    }

    return candidates
      .map((c, idx) => ({
        ...c,
        rerankScore: scoreMap.has(idx) ? Number(scoreMap.get(idx).toFixed(2)) : 4.0,
      }))
      .filter((c) => c.rerankScore >= config.RERANK_MIN_SCORE)
      .sort((a, b) => b.rerankScore - a.rerankScore || b.rrfScore - a.rrfScore);
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') throw err;
    logger.warn({ err }, 'LLM reranking failed; falling back to RRF ranking');
    return candidates;
  }
}

async function attachNeighborSnippets(chunks) {
  if (!chunks.length) return;

  const bookIds = [...new Set(chunks.map((c) => c.bookId))];
  const neededIndices = [
    ...new Set(chunks.flatMap((c) => [Math.max(0, c.chunkIndex - 1), c.chunkIndex + 1])),
  ];

  const neighborRows = await client`
    SELECT book_id AS "bookId", chunk_index AS "chunkIndex", content
    FROM chunks
    WHERE book_id = ANY(${bookIds}::uuid[])
      AND chunk_index = ANY(${neededIndices}::int[])
  `;

  const lookup = new Map();
  for (const r of neighborRows) {
    lookup.set(`${r.bookId}:${r.chunkIndex}`, r.content);
  }

  for (const chunk of chunks) {
    const prev = lookup.get(`${chunk.bookId}:${chunk.chunkIndex - 1}`) || null;
    const next = lookup.get(`${chunk.bookId}:${chunk.chunkIndex + 1}`) || null;
    chunk.neighbors = {
      before: prev ? prev.slice(-320).trim() : null,
      after: next ? next.slice(0, 320).trim() : null,
    };
  }
}

function extractFallbackKeywords(text) {
  const stopwords = new Set([
    'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'did', 'do', 'does',
    'for', 'from', 'how', 'i', 'in', 'is', 'it', 'of', 'on', 'or', 'say', 'says',
    'that', 'the', 'their', 'this', 'to', 'was', 'what', 'when', 'where', 'which',
    'who', 'why', 'with', 'would', 'about', 'author', 'book', 'explain', 'tell',
  ]);

  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !stopwords.has(w))
    .slice(0, 8)
    .join(' ');
}

function buildOrTsQuery(keywordText) {
  const tokens = (keywordText || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2)
    .slice(0, 8);

  if (!tokens.length) return '';
  return [...new Set(tokens)].join(' | ');
}
