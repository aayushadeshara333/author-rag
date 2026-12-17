import { z } from 'zod';
import 'dotenv/config';

/**
 * Zod schema for environment variable validation.
 * Supports Cloudflare Workers AI (default when CLOUDFLARE_* vars are set) or Mistral AI.
 */
const envSchema = z
  .object({
    // Database
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),

    // AI Provider selection
    AI_PROVIDER: z.enum(['cloudflare', 'mistral']).optional(),

    // Cloudflare Workers AI
    CLOUDFLARE_ACCOUNT_ID: z.string().optional(),
    CLOUDFLARE_API_TOKEN: z.string().optional(),

    // Mistral AI (optional when using Cloudflare)
    MISTRAL_API_KEY: z.string().optional(),

    // Application
    PORT: z.coerce.number().default(3000),
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    CORS_ORIGIN: z.string().default('*'),
    MAX_UPLOAD_MB: z.coerce.number().min(1).max(200).default(50),
    AI_TIMEOUT_MS: z.coerce.number().min(2000).max(120000).default(30000),
    ALLOW_LOCAL_INGEST: z
      .string()
      .optional()
      .transform((v) => v === 'true'),

    // RAG Chunking Configuration
    CHUNK_SIZE: z.coerce.number().min(300).max(4000).default(1200),
    CHUNK_OVERLAP: z.coerce.number().min(0).max(1000).default(200),

    // RAG Retrieval & Reranking Configuration
    SIMILARITY_THRESHOLD: z.coerce.number().min(0).max(1).default(0.35),
    TOP_K: z.coerce.number().min(1).max(20).default(6),
    RERANK_CANDIDATES: z.coerce.number().min(5).max(40).default(18),
    RERANK_MIN_SCORE: z.coerce.number().min(0).max(10).default(3.0),
    RERANK_ENABLED: z
      .string()
      .optional()
      .transform((v) => (v === undefined ? true : v !== 'false')),
    QUERY_EXPANSION_ENABLED: z
      .string()
      .optional()
      .transform((v) => (v === undefined ? true : v !== 'false')),

    // Models (defaults resolved after provider detection)
    EMBEDDING_MODEL: z.string().optional(),
    LLM_MODEL: z.string().optional(),
    RERANK_MODEL: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    const hasCloudflare = Boolean(data.CLOUDFLARE_ACCOUNT_ID && data.CLOUDFLARE_API_TOKEN);
    const hasMistral = Boolean(data.MISTRAL_API_KEY);
    const provider = data.AI_PROVIDER || (hasCloudflare ? 'cloudflare' : 'mistral');

    if (provider === 'cloudflare' && !hasCloudflare) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['CLOUDFLARE_API_TOKEN'],
        message: 'CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required when AI_PROVIDER=cloudflare',
      });
    }

    if (provider === 'mistral' && !hasMistral) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['MISTRAL_API_KEY'],
        message: 'MISTRAL_API_KEY is required when AI_PROVIDER=mistral',
      });
    }
  });

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('❌ Invalid environment variables:');
  console.error(JSON.stringify(parsed.error.flatten().fieldErrors, null, 2));
  process.exit(1);
}

const raw = parsed.data;
const hasCloudflare = Boolean(raw.CLOUDFLARE_ACCOUNT_ID && raw.CLOUDFLARE_API_TOKEN);
const provider = raw.AI_PROVIDER || (hasCloudflare ? 'cloudflare' : 'mistral');

export const config = Object.freeze({
  ...raw,
  AI_PROVIDER: provider,
  ALLOW_LOCAL_INGEST: raw.ALLOW_LOCAL_INGEST || raw.NODE_ENV !== 'production',
  EMBEDDING_MODEL:
    raw.EMBEDDING_MODEL ||
    (provider === 'cloudflare' ? '@cf/qwen/qwen3-embedding-0.6b' : 'mistral-embed'),
  LLM_MODEL:
    raw.LLM_MODEL ||
    (provider === 'cloudflare' ? '@cf/meta/llama-3.3-70b-instruct-fp8-fast' : 'mistral-large-latest'),
  RERANK_MODEL:
    raw.RERANK_MODEL ||
    (provider === 'cloudflare' ? '@cf/meta/llama-3.3-70b-instruct-fp8-fast' : 'mistral-small-latest'),
});
