import { Mistral } from '@mistralai/mistralai';
import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';

const mistralClient = config.MISTRAL_API_KEY
  ? new Mistral({ apiKey: config.MISTRAL_API_KEY })
  : null;

const MAX_RETRIES = 4;

function getCloudflareBaseUrl() {
  return `https://api.cloudflare.com/client/v4/accounts/${config.CLOUDFLARE_ACCOUNT_ID}/ai/v1`;
}

function getCloudflareHeaders() {
  return {
    Authorization: `Bearer ${config.CLOUDFLARE_API_TOKEN}`,
    'Content-Type': 'application/json',
  };
}

function buildRequestSignal(externalSignal, timeoutMs = config.AI_TIMEOUT_MS) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return externalSignal ? AbortSignal.any([timeoutSignal, externalSignal]) : timeoutSignal;
}

/**
 * Call the configured AI provider to create dense vector embeddings.
 * Returns L2-normalized vectors in input order.
 */
export async function createEmbeddings(inputs, { signal } = {}) {
  if (!inputs.length) return [];

  if (config.AI_PROVIDER === 'cloudflare') {
    return withRetry(
      async () => {
        const res = await fetch(`${getCloudflareBaseUrl()}/embeddings`, {
          method: 'POST',
          headers: getCloudflareHeaders(),
          signal: buildRequestSignal(signal),
          body: JSON.stringify({
            model: config.EMBEDDING_MODEL,
            input: inputs,
          }),
        });

        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.data) {
          const msg =
            json?.errors?.[0]?.message ||
            json?.error?.message ||
            `Cloudflare embeddings failed with HTTP ${res.status}`;
          const err = new Error(msg);
          err.statusCode = res.status;
          throw err;
        }

        const sorted = [...json.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
        return sorted.map((item) => normalizeL2(item.embedding));
      },
      'embeddings',
      signal
    );
  }

  return withRetry(
    async () => {
      const response = await mistralClient.embeddings.create({
        model: config.EMBEDDING_MODEL,
        inputs,
      });
      return response.data.map((item) => normalizeL2(item.embedding));
    },
    'embeddings',
    signal
  );
}

/**
 * Call the configured AI provider for non-streaming chat completion.
 */
export async function completeChat({
  model = config.LLM_MODEL,
  messages,
  temperature = 0.1,
  maxTokens = 1200,
  jsonMode = false,
  timeoutMs = config.AI_TIMEOUT_MS,
  signal,
}) {
  if (config.AI_PROVIDER === 'cloudflare') {
    return withRetry(
      async () => {
        const payload = {
          model,
          messages,
          temperature,
          max_tokens: maxTokens,
        };
        if (jsonMode && typeof jsonMode === 'object') {
          payload.response_format = { type: 'json_schema', json_schema: jsonMode };
        }

        const res = await fetch(`${getCloudflareBaseUrl()}/chat/completions`, {
          method: 'POST',
          headers: getCloudflareHeaders(),
          signal: buildRequestSignal(signal, timeoutMs),
          body: JSON.stringify(payload),
        });

        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.choices?.[0]?.message) {
          const msg =
            json?.errors?.[0]?.message ||
            json?.error?.message ||
            `Cloudflare chat failed with HTTP ${res.status}`;
          const err = new Error(msg);
          err.statusCode = res.status;
          throw err;
        }

        return {
          content: json.choices[0].message.content || '',
          tokensUsed: json.usage?.total_tokens || 0,
          model: json.model || model,
        };
      },
      'chat',
      signal
    );
  }

  return withRetry(
    async () => {
      const response = await mistralClient.chat.complete({
        model,
        messages,
        temperature,
        maxTokens,
        ...(jsonMode && { responseFormat: { type: 'json_object' } }),
      });
      return {
        content: response.choices[0].message.content || '',
        tokensUsed: response.usage?.totalTokens || 0,
        model,
      };
    },
    'chat',
    signal
  );
}

/**
 * Stream chat completions token-by-token via OpenAI-compatible SSE (Cloudflare) or Mistral SDK.
 */
export async function streamChat({
  model = config.LLM_MODEL,
  messages,
  temperature = 0.1,
  maxTokens = 1200,
  onToken,
  signal,
}) {
  if (config.AI_PROVIDER === 'cloudflare') {
    const res = await fetch(`${getCloudflareBaseUrl()}/chat/completions`, {
      method: 'POST',
      headers: getCloudflareHeaders(),
      signal: buildRequestSignal(signal, Math.max(config.AI_TIMEOUT_MS, 60000)),
      body: JSON.stringify({
        model,
        messages,
        temperature,
        max_tokens: maxTokens,
        stream: true,
      }),
    });

    if (!res.ok || !res.body) {
      const json = await res.json().catch(() => null);
      const msg =
        json?.errors?.[0]?.message ||
        json?.error?.message ||
        `Cloudflare streaming failed with HTTP ${res.status}`;
      const err = new Error(msg);
      err.statusCode = res.status;
      throw err;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';
    let tokensUsed = 0;

    const handleLine = (rawLine) => {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) return;
      const dataStr = line.slice(5).trim();
      if (!dataStr || dataStr === '[DONE]') return;

      try {
        const parsed = JSON.parse(dataStr);
        const delta = parsed?.choices?.[0]?.delta?.content;
        if (typeof delta === 'string' && delta.length > 0) {
          fullText += delta;
          onToken(delta);
        }
        if (parsed?.usage?.total_tokens) {
          tokensUsed = parsed.usage.total_tokens;
        }
      } catch {
        // Ignore partial or non-JSON keepalive frames
      }
    };

    try {
      while (true) {
        if (signal?.aborted) break;
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) handleLine(line);
      }

      if (buffer.trim() && !signal?.aborted) handleLine(buffer);
    } finally {
      await reader.cancel().catch(() => {});
    }

    return { answer: fullText, model, tokensUsed };
  }

  const stream = await mistralClient.chat.stream({
    model,
    messages,
    temperature,
    maxTokens,
  });

  let fullAnswer = '';
  let tokensUsed = 0;

  for await (const event of stream) {
    if (signal?.aborted) break;
    const delta = event?.data?.choices?.[0]?.delta?.content;
    if (typeof delta === 'string' && delta.length > 0) {
      fullAnswer += delta;
      onToken(delta);
    }
    if (event?.data?.usage?.totalTokens) {
      tokensUsed = event.data.usage.totalTokens;
    }
  }

  return { answer: fullAnswer, model, tokensUsed };
}

/**
 * Parse JSON safely even if an LLM wrapped it in ```json ... ``` fences.
 */
export function extractJson(text) {
  const cleaned = (text || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error('Model response did not contain valid JSON');
  }
}

function getCloudflareRunUrl(model) {
  return `https://api.cloudflare.com/client/v4/accounts/${config.CLOUDFLARE_ACCOUNT_ID}/ai/run/${model}`;
}

/**
 * Cross-encoder passage reranker using Cloudflare @cf/baai/bge-reranker-base.
 * Returns normalized scores aligned by candidate index: [{ id, rawScore, normalizedScore }].
 */
export async function rerankCrossEncoder({ query, texts, signal }) {
  if (!texts.length) return [];

  return withRetry(
    async () => {
      const res = await fetch(getCloudflareRunUrl('@cf/baai/bge-reranker-base'), {
        method: 'POST',
        headers: getCloudflareHeaders(),
        signal: buildRequestSignal(signal, Math.min(config.AI_TIMEOUT_MS, 12000)),
        body: JSON.stringify({
          query,
          contexts: texts.map((text) => ({ text })),
        }),
      });

      const json = await res.json().catch(() => null);
      const list = json?.result?.response;
      if (!res.ok || !Array.isArray(list)) {
        const msg =
          json?.errors?.[0]?.message ||
          `Cloudflare BGE reranker failed with HTTP ${res.status}`;
        const err = new Error(msg);
        err.statusCode = res.status;
        throw err;
      }

      return list.map((item) => {
        const raw = Math.max(0, Math.min(1, Number(item.score) || 0));
        // Log-scaled 0..10 display score: 0.02 -> ~2.38, 0.08 -> ~4.75, 0.16 -> ~6.13, 0.50 -> ~8.51
        const normalized = Number(Math.min(10, 5 * Math.log10(1 + raw * 99)).toFixed(2));
        return {
          id: Number(item.id),
          rawScore: raw,
          normalizedScore: normalized,
        };
      });
    },
    'rerank',
    signal
  );
}

function normalizeL2(vec) {
  if (!Array.isArray(vec) || vec.length === 0) return vec;
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) normSq += vec[i] * vec[i];
  const norm = Math.sqrt(normSq);
  if (!norm || Math.abs(norm - 1) < 1e-4) return vec;
  return vec.map((v) => v / norm);
}

async function withRetry(fn, label, externalSignal) {
  let attempt = 0;
  while (attempt < MAX_RETRIES) {
    if (externalSignal?.aborted) {
      const abortErr = new Error('Request aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    attempt++;
    try {
      return await fn();
    } catch (error) {
      if (externalSignal?.aborted || error?.name === 'AbortError') {
        throw error;
      }

      const isRetryable =
        error?.statusCode === 429 ||
        error?.statusCode >= 500 ||
        error?.name === 'TimeoutError' ||
        /rate limit|timeout|ECONNRESET|429|5\d{2}|fetch failed/i.test(error?.message || '');

      if (!isRetryable || attempt >= MAX_RETRIES) {
        logger.error({ err: error, attempt, label }, 'AI provider request failed');
        throw error;
      }

      const backoffMs = Math.min(8000, 500 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 250);
      logger.warn({ attempt, backoffMs, label }, 'Retrying AI provider request after backoff');
      await new Promise((r) => setTimeout(r, backoffMs));
    }
  }
}
