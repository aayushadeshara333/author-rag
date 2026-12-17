import { randomUUID } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname } from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { config } from '../config/index.js';
import { validate } from '../middleware/validate.js';
import { ingestDocument, startAsyncUploadedIngestion } from '../services/ingestion.service.js';
import { extractPdfPages } from '../services/pdf.service.js';
import { logger } from '../utils/logger.js';

const router = Router();

const MAX_BYTES = config.MAX_UPLOAD_MB * 1024 * 1024;

// Stream uploads to OS temp dir rather than holding 50 MB buffers in V8 heap
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, tmpdir()),
    filename: (_req, file, cb) => {
      const ext = extname(file.originalname || '').toLowerCase();
      const safeExt = ['.pdf', '.txt', '.md'].includes(ext) ? ext : '.bin';
      cb(null, `author-rag-${randomUUID()}${safeExt}`);
    },
  }),
  limits: {
    fileSize: MAX_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const lower = (file.originalname || '').toLowerCase();
    const allowedMime =
      file.mimetype === 'application/pdf' ||
      file.mimetype === 'text/plain' ||
      file.mimetype === 'text/markdown' ||
      lower.endsWith('.pdf') ||
      lower.endsWith('.txt') ||
      lower.endsWith('.md');

    if (!allowedMime) {
      const err = new Error('Only PDF (.pdf) and text (.txt, .md) files are supported.');
      err.statusCode = 400;
      return cb(err);
    }
    cb(null, true);
  },
});

function handleSingleUpload(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        err.statusCode = 413;
        err.message = `File exceeds maximum allowed size of ${config.MAX_UPLOAD_MB} MB.`;
      }
      return next(err);
    }
    next();
  });
}

const ingestPathSchema = z.object({
  filePath: z.string().min(1, 'filePath is required'),
  title: z.string().trim().min(1, 'title is required').max(500),
  author: z.string().trim().min(1, 'author is required').max(255),
  replaceExisting: z.boolean().optional(),
});

const uploadFieldsSchema = z.object({
  title: z.string().trim().min(1, 'Book title is required').max(500),
  author: z.string().trim().min(1, 'Author name is required').max(255),
  replaceExisting: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => v === true || v === 'true'),
});

// ─── POST /api/ingest ──────────────────────────────────────────────────────────

/**
 * Ingest a local file (.txt, .md, or .pdf) by server path.
 * Disabled in production unless ALLOW_LOCAL_INGEST=true.
 */
router.post('/', validate(ingestPathSchema), async (req, res, next) => {
  try {
    if (!config.ALLOW_LOCAL_INGEST) {
      return res.status(403).json({
        success: false,
        error: {
          message: 'Local filesystem ingestion is disabled in production. Use /api/ingest/upload.',
        },
      });
    }

    const { filePath, title, author, replaceExisting } = req.body;
    logger.info({ filePath, title, author }, 'Ingest request received');

    const result = await ingestDocument({ filePath, title, author, replaceExisting });

    res.status(201).json({
      success: true,
      data: result,
      message: 'Document indexed successfully',
    });
  } catch (error) {
    next(error);
  }
});

// ─── POST /api/ingest/upload ───────────────────────────────────────────────────

/**
 * Upload and index a PDF (or .txt/.md) file with book title and author from modal form.
 */
router.post('/upload', handleSingleUpload, async (req, res, next) => {
  const tempPath = req.file?.path;
  try {
    if (!req.file || !tempPath) {
      const err = new Error('Please attach a PDF or text file in the "file" field.');
      err.statusCode = 400;
      throw err;
    }

    const parsed = uploadFieldsSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        error: {
          message: 'Validation failed',
          details: parsed.error.flatten().fieldErrors,
        },
      });
    }

    const { title, author, replaceExisting } = parsed.data;
    const { originalname, mimetype } = req.file;
    req.file = undefined;

    const result = await startAsyncUploadedIngestion({
      tempFilePath: tempPath,
      originalName: originalname,
      mimeType: mimetype,
      title,
      author,
      replaceExisting,
    });

    res.status(202).json({
      success: true,
      data: result,
      message: `"${result.title}" accepted for indexing (${result.chunksCreated} passages)`,
    });
  } catch (error) {
    next(error);
  } finally {
    if (tempPath) {
      await unlink(tempPath).catch(() => {});
    }
  }
});

// ─── POST /api/ingest/inspect-pdf ──────────────────────────────────────────────

/**
 * Quickly inspect an uploaded PDF's page count and embedded metadata
 * so the upload modal can prefill title/author hints before indexing.
 */
router.post('/inspect-pdf', handleSingleUpload, async (req, res, next) => {
  const tempPath = req.file?.path;
  try {
    if (!req.file || !tempPath) {
      const err = new Error('Please attach a PDF file.');
      err.statusCode = 400;
      throw err;
    }

    const { originalname, size } = req.file;
    req.file = undefined;

    let buffer = await readFile(tempPath);
    const { totalPages, rawTextLength, pdfMetadata } = await extractPdfPages(buffer);
    buffer = null;

    res.json({
      success: true,
      data: {
        fileName: originalname,
        fileSizeBytes: size,
        totalPages,
        extractedChars: rawTextLength,
        suggestedTitle: pdfMetadata.title || null,
        suggestedAuthor: pdfMetadata.author || null,
      },
    });
  } catch (error) {
    next(error);
  } finally {
    if (tempPath) {
      await unlink(tempPath).catch(() => {});
    }
  }
});

export default router;
