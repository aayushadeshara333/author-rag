import express from 'express';
import cors from 'cors';
import { config } from './config/index.js';
import { checkConnection, client } from './config/database.js';
import { ensureSchemaReady } from './db/migrate.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import { logger } from './utils/logger.js';

// Routes
import booksRoutes from './routes/books.routes.js';
import ingestRoutes from './routes/ingest.routes.js';
import queryRoutes from './routes/query.routes.js';

const app = express();
app.disable('x-powered-by');

// ─── Global Middleware ─────────────────────────────────────────────────────────

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

app.use(
  cors({
    origin: config.CORS_ORIGIN === '*' ? true : config.CORS_ORIGIN.split(',').map((s) => s.trim()),
  })
);
app.use(express.json({ limit: '10mb' }));

// Request logging
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    logger.info(
      {
        method: req.method,
        url: req.originalUrl,
        status: res.statusCode,
        durationMs: duration,
      },
      'Request completed'
    );
  });
  next();
});

// ─── Health Check ──────────────────────────────────────────────────────────────

app.get('/health', async (_req, res) => {
  try {
    await client`SELECT 1`;
    res.json({
      status: 'ok',
      provider: config.AI_PROVIDER,
      embeddingModel: config.EMBEDDING_MODEL,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    logger.error({ err: error }, 'Health check DB failure');
    res.status(503).json({
      status: 'degraded',
      error: 'Database unavailable',
      timestamp: new Date().toISOString(),
    });
  }
});

// ─── API Routes ────────────────────────────────────────────────────────────────

app.use('/api/books', booksRoutes);
app.use('/api/ingest', ingestRoutes);
app.use('/api/query', queryRoutes);

// ─── Error Handling ────────────────────────────────────────────────────────────

app.use(notFoundHandler);
app.use(errorHandler);

// ─── Server Startup & Graceful Shutdown ────────────────────────────────────────

let server;

async function start() {
  await checkConnection();
  await ensureSchemaReady();

  server = app.listen(config.PORT, () => {
    logger.info(
      {
        port: config.PORT,
        env: config.NODE_ENV,
        provider: config.AI_PROVIDER,
        embeddingModel: config.EMBEDDING_MODEL,
        endpoints: [
          'GET /health',
          'GET /api/books',
          'DELETE /api/books/:id',
          'POST /api/ingest',
          'POST /api/ingest/upload',
          'POST /api/ingest/inspect-pdf',
          'POST /api/query',
          'POST /api/query/stream',
        ],
      },
      `🚀 AuthorGPT server running on http://localhost:${config.PORT}`
    );
  });
}

async function shutdown(signal) {
  logger.info({ signal }, 'Shutting down server gracefully...');
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await client.end({ timeout: 5 });
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

start().catch((err) => {
  logger.fatal({ err }, 'Failed to start server');
  process.exit(1);
});

export default app;
