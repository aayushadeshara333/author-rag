import type {
  Book,
  ChunkContextItem,
  PdfInspection,
  QueryMeta,
  RetrievalSettings,
  SourceExcerpt,
} from '@/types/rag';

const API_BASE = (process.env.NEXT_PUBLIC_API_URL || '').replace(/\/$/, '');

function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

export class ApiError extends Error {
  status: number;
  existingBook?: { id: string; title: string; author: string };

  constructor(
    message: string,
    status: number,
    existingBook?: { id: string; title: string; author: string }
  ) {
    super(message);
    this.status = status;
    this.existingBook = existingBook;
  }
}

async function parseJsonResponse<T>(res: Response): Promise<T> {
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.success) {
    const message = json?.error?.message || `Request failed (${res.status})`;
    throw new ApiError(message, res.status, json?.error?.existingBook);
  }
  return json.data as T;
}

export async function fetchBooks(): Promise<Book[]> {
  const res = await fetch(apiUrl('/api/books'), { cache: 'no-store' });
  return parseJsonResponse<Book[]>(res);
}

export async function deleteBook(bookId: string): Promise<{ id: string; title: string }> {
  const res = await fetch(apiUrl(`/api/books/${bookId}`), { method: 'DELETE' });
  return parseJsonResponse<{ id: string; title: string }>(res);
}

export async function inspectPdfFile(file: File, signal?: AbortSignal): Promise<PdfInspection> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch(apiUrl('/api/ingest/inspect-pdf'), {
    method: 'POST',
    body: form,
    signal,
  });
  return parseJsonResponse<PdfInspection>(res);
}

export interface BookIngestionStatus {
  bookId: string;
  title: string;
  author: string;
  fileName: string;
  sourceType: string;
  totalPages: number | null;
  totalChunks: number;
  status: 'processing' | 'indexed' | 'failed' | string;
  chunksEmbedded: number;
  stage: string;
  errorMessage: string | null;
  elapsedSeconds: number | null;
}

export async function fetchBookStatus(bookId: string): Promise<BookIngestionStatus> {
  const res = await fetch(apiUrl(`/api/books/${bookId}/status`), { cache: 'no-store' });
  return parseJsonResponse<BookIngestionStatus>(res);
}

export async function uploadBookFile(params: {
  file: File;
  title: string;
  author: string;
  replaceExisting?: boolean;
  onProgress?: (progress: { chunksEmbedded: number; totalChunks: number; stage: string }) => void;
}): Promise<{
  bookId: string;
  title: string;
  author: string;
  fileName: string;
  sourceType: string;
  totalPages: number | null;
  chunksCreated: number;
  detectedChaptersCount?: number;
  elapsedSeconds: number;
}> {
  const form = new FormData();
  form.append('file', params.file);
  form.append('title', params.title.trim());
  form.append('author', params.author.trim());
  if (params.replaceExisting) {
    form.append('replaceExisting', 'true');
  }

  const res = await fetch(apiUrl('/api/ingest/upload'), {
    method: 'POST',
    body: form,
  });
  const initial = await parseJsonResponse<{
    bookId: string;
    title: string;
    author: string;
    fileName: string;
    sourceType: string;
    totalPages: number | null;
    chunksCreated: number;
    detectedChaptersCount?: number;
    elapsedSeconds?: number;
    status?: string;
  }>(res);

  if (initial.status !== 'processing') {
    return {
      ...initial,
      elapsedSeconds: initial.elapsedSeconds ?? 0,
    };
  }

  params.onProgress?.({
    chunksEmbedded: 0,
    totalChunks: initial.chunksCreated,
    stage: `Parsed ${initial.chunksCreated} passages. Starting embeddings...`,
  });

  // Poll indexing progress until complete (prevents HTTP proxy timeouts on large PDFs)
  const startedAt = Date.now();
  while (true) {
    await new Promise((resolve) => setTimeout(resolve, 750));
    const status = await fetchBookStatus(initial.bookId);

    params.onProgress?.({
      chunksEmbedded: status.chunksEmbedded,
      totalChunks: status.totalChunks,
      stage: status.stage,
    });

    if (status.status === 'indexed') {
      return {
        bookId: status.bookId,
        title: status.title,
        author: status.author,
        fileName: status.fileName,
        sourceType: status.sourceType,
        totalPages: status.totalPages,
        chunksCreated: status.totalChunks,
        detectedChaptersCount: initial.detectedChaptersCount,
        elapsedSeconds:
          status.elapsedSeconds ?? Number(((Date.now() - startedAt) / 1000).toFixed(2)),
      };
    }

    if (status.status === 'failed') {
      throw new ApiError(status.errorMessage || 'Book indexing failed.', 500);
    }
  }
}

export async function fetchChunkContext(
  bookId: string,
  chunkIndex: number,
  radius = 1
): Promise<{ bookId: string; targetChunkIndex: number; chunks: ChunkContextItem[] }> {
  const res = await fetch(apiUrl(`/api/books/${bookId}/chunks/${chunkIndex}/context?radius=${radius}`));
  return parseJsonResponse(res);
}

export async function queryBookStream(
  params: {
    question: string;
    bookId: string | null;
    history?: Array<{ role: 'user' | 'assistant'; content: string }>;
    settings: RetrievalSettings;
  },
  handlers: {
    onSources: (sources: SourceExcerpt[], retrievalMeta: QueryMeta) => void;
    onToken: (token: string) => void;
    onDone: (meta: QueryMeta) => void;
  },
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch(apiUrl('/api/query/stream'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      question: params.question,
      bookId: params.bookId,
      history: params.history,
      topK: params.settings.topK,
      useExpansion: params.settings.useExpansion,
      useRerank: params.settings.useRerank,
      expandNeighbors: true,
    }),
  });

  if (!res.ok || !res.body) {
    const json = await res.json().catch(() => null);
    throw new ApiError(json?.error?.message || `Query failed (${res.status})`, res.status);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const processBlock = (block: string) => {
    const lines = block.split('\n');
    let eventName = 'message';
    const dataLines: string[] = [];

    for (const line of lines) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }

    if (!dataLines.length) return;
    const payload = JSON.parse(dataLines.join('\n'));

    if (eventName === 'sources') {
      handlers.onSources(payload.sources || [], payload.retrievalMeta || {});
    } else if (eventName === 'token') {
      handlers.onToken(payload.token || '');
    } else if (eventName === 'done') {
      handlers.onDone(payload.meta || {});
    } else if (eventName === 'error') {
      throw new ApiError(payload.message || 'Streaming error', 500);
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let sepIndex = buffer.indexOf('\n\n');
    while (sepIndex !== -1) {
      const block = buffer.slice(0, sepIndex).trim();
      buffer = buffer.slice(sepIndex + 2);
      if (block) processBlock(block);
      sepIndex = buffer.indexOf('\n\n');
    }
  }

  if (buffer.trim()) {
    processBlock(buffer.trim());
  }
}
