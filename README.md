# AuthorGPT 📚

A production-ready Retrieval-Augmented Generation (RAG) workspace for uploading book PDFs and asking natural-language questions **strictly grounded** in the book text. Built with Next.js, Express, Mistral AI, and PostgreSQL + pgvector (`HNSW` + `GIN` hybrid search).

## Key Capabilities

- **PDF Upload & Book Naming Modal**: Drag-and-drop PDF upload with automatic page/metadata inspection, book title & author form validation, duplicate detection, and one-click replacement/re-indexing.
- **Structure-Aware PDF Parsing & Precision Chunking**:
  - Per-page PDF extraction (`pdfjs-dist`) preserving exact page numbers (`pageStart`, `pageEnd`) and layout blocks.
  - Automatic removal of repeating running headers/footers and standalone page numbers.
  - Hyphenated line-break repair and font-size / pattern heading detection for chapters & sections.
  - Sentence-aligned overlap (`Intl.Segmenter` + abbreviation guard) so words and sentences are never sliced mid-thought.
  - Contextual breadcrumb enrichment (`[Book | Author | Section | Pages]`) embedded alongside clean display prose.
- **Hybrid Retrieval + Cross-Passage Reranking**:
  - Natural question rewriting & keyword extraction.
  - Parallel `pgvector` HNSW cosine search (`hnsw.iterative_scan = relaxed_order`, `ef_search = 120`) + PostgreSQL `tsvector` GIN full-text search fused via Reciprocal Rank Fusion (RRF).
  - LLM cross-passage reranker scoring direct answerability (`0–10`) before final context selection.
  - Adjacent neighbor chunk context expansion (`+ Expand context` in the UI).
- **Grounded Answers & Interactive Citations**:
  - Streaming SSE responses with inline `[Excerpt N]` citation pills linked directly to verifiable book passages, page numbers, and chapter breadcrumbs.

## Tech Stack

| Component | Technology |
|-----------|-----------|
| Frontend | Next.js 15 (App Router, TypeScript, Tailwind CSS v4) |
| Backend API | Express.js (Node.js 20+ ESM) |
| PDF Extraction | `pdfjs-dist` + `multer` |
| Embeddings | Mistral AI (`mistral-embed`, 1024-dim) |
| Reranking & Query Plan | Mistral AI (`mistral-small-latest`) |
| Grounded Generation | Mistral AI (`mistral-large-latest`) |
| Vector + FTS DB | PostgreSQL 17 + `pgvector` 0.8 (HNSW) + `GIN` `tsvector` |
| ORM & Validation | Drizzle ORM + Zod |

## Prerequisites

- **Node.js** 20+
- **PostgreSQL** 15+ with `pgvector`
- **Mistral AI** API key with active API budget

## Quick Start

### 1. Install Dependencies

```bash
npm install
npm --prefix web install
```

### 2. Configure Environment

```bash
cp .env.example .env
# Edit .env with your DATABASE_URL and MISTRAL_API_KEY
```

### 3. Setup / Migrate Database Schema & Indexes

```bash
npm run setup-db
```

### 4. Seed Sample Data (Optional)

```bash
npm run seed
```

### 5. Run Backend & Frontend

Terminal 1 (Express RAG API on `http://localhost:3000`):
```bash
npm run dev
```

Terminal 2 (Next.js frontend on `http://localhost:3001`):
```bash
npm run dev:web
```

Open `http://localhost:3001` in your browser.

## API Endpoints

- `GET /health` — Server and health status
- `GET /api/books` — List all indexed books
- `GET /api/books/:id` — Get single book details
- `DELETE /api/books/:id` — Delete a book and cascade its chunks
- `GET /api/books/:id/chunks/:chunkIndex/context?radius=1` — Fetch neighboring chunks around a cited excerpt
- `POST /api/ingest/inspect-pdf` — Inspect uploaded PDF page count and embedded metadata
- `POST /api/ingest/upload` — Multipart upload (`file`, `title`, `author`, optional `replaceExisting`)
- `POST /api/ingest` — Index a local `.pdf`, `.txt`, or `.md` file by `filePath`
- `POST /api/query` — Hybrid retrieval + reranked grounded answer JSON response
- `POST /api/query/stream` — SSE streaming retrieval sources + token-by-token answer

## Testing

```bash
npm test
npm --prefix web run build
```

## License

MIT
