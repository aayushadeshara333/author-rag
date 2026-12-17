export interface Book {
  id: string;
  title: string;
  author: string;
  fileName: string;
  sourceType: 'pdf' | 'txt' | 'md' | string;
  embeddingModel?: string | null;
  totalPages: number | null;
  totalChunks: number;
  status: string;
  metadata?: {
    avgChunkSize?: number;
    detectedChaptersCount?: number;
    detectedChapters?: string[];
    ingestionVersion?: number;
  };
  createdAt: string;
}

export interface SourceExcerpt {
  chunkId: string;
  bookId: string;
  bookTitle: string;
  bookAuthor: string;
  content: string;
  matchedSnippet?: string | null;
  isParentPromoted?: boolean;
  chunkIndex: number;
  pageStart: number | null;
  pageEnd: number | null;
  chapter: string | null;
  similarityScore: number;
  ftsScore: number;
  rrfScore: number;
  rerankScore: number | null;
  matchType: 'hybrid' | 'vector' | 'lexical' | string;
}

export interface QueryMeta {
  model?: string;
  tokensUsed?: number;
  chunksRetrieved?: number;
  rewrittenQuery?: string;
  altQuery?: string | null;
  keywords?: string;
  candidatesEvaluated?: number;
  latencyMs?: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  sources?: SourceExcerpt[];
  meta?: QueryMeta;
  isStreaming?: boolean;
  error?: string;
  bookScopeLabel?: string;
  createdAt: string;
}

export interface PdfInspection {
  fileName: string;
  fileSizeBytes: number;
  totalPages: number;
  extractedChars: number;
  suggestedTitle: string | null;
  suggestedAuthor: string | null;
}

export interface ChunkContextItem {
  id: string;
  bookId: string;
  content: string;
  matchedSnippet?: string | null;
  isParentPromoted?: boolean;
  chunkIndex: number;
  pageStart: number | null;
  pageEnd: number | null;
  chapter: string | null;
}

export interface RetrievalSettings {
  topK: number;
  useExpansion: boolean;
  useRerank: boolean;
}
