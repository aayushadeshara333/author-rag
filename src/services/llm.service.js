import { config } from '../config/index.js';
import { completeChat, streamChat } from './ai-client.service.js';
import { logger } from '../utils/logger.js';

const LLM_MODEL = config.LLM_MODEL;

/**
 * Strict grounding system prompt with structured inline citations.
 */
const SYSTEM_PROMPT = `You are AuthorGPT — an AI research assistant that answers questions STRICTLY using the provided book excerpts.

STRICT RULES:
1. Answer ONLY from the provided excerpts. NEVER draw from outside knowledge, memory, or training data.
2. Cite every factual claim inline using the exact tag format [Excerpt N] (for example: [Excerpt 1] or [Excerpt 2, Excerpt 3]).
3. If the excerpts do not contain enough evidence to answer the question, respond clearly:
   "I couldn't find information about this in the indexed book excerpts. The retrieved passages do not cover this topic."
4. When quoting directly, use quotation marks and cite [Excerpt N]. Do not alter the author's meaning.
5. Distinguish clearly between multiple retrieved books if searching across the whole library.
6. If prior conversation turns are provided, use them only to understand what the user is referring to—never treat prior assistant messages as a source of facts without grounding in the current excerpts.`;

function buildPromptPayload({ question, chunks, history = [] }) {
  const contextBlock = chunks
    .map((chunk, i) => {
      const metaParts = [
        `Excerpt ${i + 1}`,
        chunk.bookTitle ? `Book: "${chunk.bookTitle}"` : null,
        chunk.chapter ? `Section: ${chunk.chapter}` : null,
        chunk.pageStart
          ? chunk.pageEnd && chunk.pageEnd !== chunk.pageStart
            ? `Pages ${chunk.pageStart}-${chunk.pageEnd}`
            : `Page ${chunk.pageStart}`
          : null,
        chunk.rerankScore !== null && chunk.rerankScore !== undefined
          ? `Relevance: ${chunk.rerankScore}/10`
          : `Similarity: ${chunk.similarity}`,
      ]
        .filter(Boolean)
        .join(' | ');

      const neighborNotes = [];
      if (chunk.neighbors?.before) {
        neighborNotes.push(`[Preceding context]: ...${chunk.neighbors.before}`);
      }
      if (chunk.neighbors?.after) {
        neighborNotes.push(`[Following context]: ${chunk.neighbors.after}...`);
      }

      return `--- ${metaParts} ---\n${chunk.content}${
        neighborNotes.length ? `\n${neighborNotes.join('\n')}` : ''
      }`;
    })
    .join('\n\n');

  const priorTurns = Array.isArray(history)
    ? history
        .slice(-4)
        .map((h) => ({
          role: h.role === 'assistant' ? 'assistant' : 'user',
          content: h.content.slice(0, 600),
        }))
    : [];

  const userMessage = `Based ONLY on the following book excerpts, answer the user's question thoroughly and cite [Excerpt N] inline for every point.

BOOK EXCERPTS:
${contextBlock}

QUESTION: ${question}

Answer strictly from the excerpts above. If the answer isn't supported by the excerpts, say so clearly.`;

  return [
    { role: 'system', content: SYSTEM_PROMPT },
    ...priorTurns,
    { role: 'user', content: userMessage },
  ];
}

/**
 * Generate a grounded answer from retrieved context chunks.
 */
export async function generateAnswer({ question, chunks, history = [], signal }) {
  if (!chunks.length) {
    return {
      answer:
        "I couldn't find relevant passages in the indexed book(s) to answer this question. Try rephrasing or checking if the topic is covered in the selected book.",
      model: LLM_MODEL,
      tokensUsed: 0,
    };
  }

  const messages = buildPromptPayload({ question, chunks, history });

  logger.info(
    { question: question.slice(0, 100), contextChunks: chunks.length, model: LLM_MODEL },
    'Generating grounded answer'
  );

  try {
    const result = await completeChat({
      model: LLM_MODEL,
      messages,
      temperature: 0.1,
      maxTokens: 1200,
      signal,
    });

    logger.info({ tokensUsed: result.tokensUsed, model: result.model }, 'Answer generated');

    return {
      answer: result.content,
      model: result.model,
      tokensUsed: result.tokensUsed,
    };
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    logger.error({ err: error }, 'LLM generation failed');
    throw new Error(`Answer generation failed: ${error.message}`);
  }
}

/**
 * Stream a grounded answer token-by-token via callback.
 */
export async function generateAnswerStream({ question, chunks, history = [], onToken, signal }) {
  if (!chunks.length) {
    const fallback =
      "I couldn't find relevant passages in the indexed book(s) to answer this question. Try rephrasing or checking if the topic is covered in the selected book.";
    onToken(fallback);
    return { answer: fallback, model: LLM_MODEL, tokensUsed: 0 };
  }

  const messages = buildPromptPayload({ question, chunks, history });

  return streamChat({
    model: LLM_MODEL,
    messages,
    temperature: 0.1,
    maxTokens: 1200,
    onToken,
    signal,
  });
}
