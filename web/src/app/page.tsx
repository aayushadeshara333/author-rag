'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  BookOpen,
  CheckCircle2,
  FileSearch,
  Library,
  PanelRight,
  RotateCcw,
  SlidersHorizontal,
  Square,
  Upload,
} from 'lucide-react';
import { AnswerText } from '@/components/AnswerText';
import { LibraryRail } from '@/components/LibraryRail';
import { SourceInspector } from '@/components/SourceInspector';
import { UploadBookModal } from '@/components/UploadBookModal';
import { deleteBook, fetchBooks, queryBookStream } from '@/lib/api';
import type { Book, ChatMessage, RetrievalSettings, SourceExcerpt } from '@/types/rag';

function getStarterQuestions(book: Book | null): string[] {
  if (!book) {
    return [
      'How does identity change relate to building lasting habits?',
      'What does the author say about premature abstraction in system design?',
      'Why is code review described as a knowledge-sharing mechanism?',
    ];
  }

  const lowerTitle = book.title.toLowerCase();
  if (lowerTitle.includes('atomic habits')) {
    return [
      'Why was James Clear flown in a helicopter to Cincinnati?',
      'How does identity change drive lasting habit formation?',
      'What are the four laws of behavior change and how do they map to the habit loop?',
    ];
  }
  if (lowerTitle.includes('thoughtful engineering')) {
    return [
      'What are the four pillars of a good software system?',
      'What is the Rule of Three for avoiding premature abstraction?',
      'Why should caching be treated as a trade-off rather than a first solution?',
    ];
  }

  return [
    `What is the central thesis of ${book.title}?`,
    `What key principles or frameworks does ${book.author} introduce?`,
    `Summarize the main examples used in ${book.title}.`,
  ];
}

export default function HomePage() {
  const [books, setBooks] = useState<Book[]>([]);
  const [isLoadingBooks, setIsLoadingBooks] = useState(true);
  const [booksError, setBooksError] = useState<string | null>(null);
  const [selectedBookId, setSelectedBookId] = useState<string | null>(null);

  // Maintain isolated Q&A threads and active sources per book scope ('all' or book UUID)
  const [messagesByScope, setMessagesByScope] = useState<Record<string, ChatMessage[]>>({});
  const [sourcesByScope, setSourcesByScope] = useState<Record<string, SourceExcerpt[]>>({});
  const [pinnedSourceId, setPinnedSourceId] = useState<string | null>(null);

  const [questionInput, setQuestionInput] = useState('');
  const [isQuerying, setIsQuerying] = useState(false);
  const [isUploadOpen, setIsUploadOpen] = useState(false);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);

  const [settings, setSettings] = useState<RetrievalSettings>({
    topK: 6,
    useExpansion: true,
    useRerank: true,
  });
  const [showSettings, setShowSettings] = useState(false);

  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const threadEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const scopeKey = selectedBookId ?? 'all';
  const messages = messagesByScope[scopeKey] ?? [];
  const activeSources = sourcesByScope[scopeKey] ?? [];

  const loadBooks = useCallback(async (selectId?: string) => {
    setIsLoadingBooks(true);
    setBooksError(null);
    try {
      const list = await fetchBooks();
      setBooks(list);
      if (selectId) {
        setSelectedBookId(selectId);
      } else {
        setSelectedBookId((prev) => {
          if (prev && list.some((b) => b.id === prev)) return prev;
          return list.length > 0 ? list[0].id : null;
        });
      }
    } catch (err) {
      setBooksError(
        err instanceof Error ? err.message : 'Unable to reach the AuthorGPT backend API.'
      );
    } finally {
      setIsLoadingBooks(false);
    }
  }, []);

  useEffect(() => {
    void loadBooks();
  }, [loadBooks]);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, isQuerying, scopeKey]);

  useEffect(() => {
    if (!mobileRailOpen && !mobileInspectorOpen && !showSettings) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileRailOpen(false);
        setMobileInspectorOpen(false);
        setShowSettings(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileRailOpen, mobileInspectorOpen, showSettings]);

  const selectedBook = useMemo(
    () => books.find((b) => b.id === selectedBookId) || null,
    [books, selectedBookId]
  );

  const starterQuestions = useMemo(() => getStarterQuestions(selectedBook), [selectedBook]);

  const handleSelectBook = (bookId: string | null) => {
    if (isQuerying) {
      abortRef.current?.abort();
    }
    setSelectedBookId(bookId);
    setPinnedSourceId(null);
  };

  const handleClearThread = () => {
    if (isQuerying) return;
    setMessagesByScope((prev) => ({ ...prev, [scopeKey]: [] }));
    setSourcesByScope((prev) => ({ ...prev, [scopeKey]: [] }));
    setPinnedSourceId(null);
  };

  const handleDeleteBook = async (bookId: string) => {
    await deleteBook(bookId);
    setBooks((prev) => prev.filter((b) => b.id !== bookId));
    setMessagesByScope((prev) => {
      const next = { ...prev };
      delete next[bookId];
      return next;
    });
    setSourcesByScope((prev) => {
      const next = { ...prev };
      delete next[bookId];
      return next;
    });
    if (selectedBookId === bookId) {
      setSelectedBookId(null);
      setPinnedSourceId(null);
    }
  };

  const handleUploadSuccess = async (result: {
    bookId: string;
    title: string;
    author: string;
    chunksCreated: number;
    totalPages: number | null;
  }) => {
    await loadBooks(result.bookId);
    setPinnedSourceId(null);
    setUploadNotice(
      `Indexed "${result.title}" (${result.chunksCreated} chunks${
        result.totalPages ? `, ${result.totalPages} pages` : ''
      }).`
    );
    setTimeout(() => setUploadNotice(null), 7000);
  };

  const submitQuestion = async (rawQuestion?: string) => {
    const q = (rawQuestion ?? questionInput).trim();
    if (!q || isQuerying) return;

    const targetScopeKey = scopeKey;
    const targetBookId = selectedBookId;

    setQuestionInput('');
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }

    const scopeLabel = selectedBook ? selectedBook.title : 'All Indexed Books';
    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: q,
      bookScopeLabel: scopeLabel,
      createdAt: new Date().toISOString(),
    };

    const assistantId = `a-${Date.now()}`;
    const assistantMsg: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      sources: [],
      isStreaming: true,
      bookScopeLabel: scopeLabel,
      createdAt: new Date().toISOString(),
    };

    setMessagesByScope((prev) => ({
      ...prev,
      [targetScopeKey]: [...(prev[targetScopeKey] ?? []), userMsg, assistantMsg],
    }));
    setPinnedSourceId(null);
    setIsQuerying(true);

    const controller = new AbortController();
    abortRef.current = controller;

    const recentHistory = (messagesByScope[targetScopeKey] ?? [])
      .filter((m) => !m.isStreaming && !m.error && m.content.trim())
      .slice(-6)
      .map((m) => ({ role: m.role, content: m.content }));

    try {
      await queryBookStream(
        {
          question: q,
          bookId: targetBookId,
          history: recentHistory,
          settings,
        },
        {
          onSources: (sources, retrievalMeta) => {
            setSourcesByScope((prev) => ({ ...prev, [targetScopeKey]: sources }));
            setMessagesByScope((prev) => ({
              ...prev,
              [targetScopeKey]: (prev[targetScopeKey] ?? []).map((m) =>
                m.id === assistantId ? { ...m, sources, meta: retrievalMeta } : m
              ),
            }));
          },
          onToken: (token) => {
            setMessagesByScope((prev) => ({
              ...prev,
              [targetScopeKey]: (prev[targetScopeKey] ?? []).map((m) =>
                m.id === assistantId ? { ...m, content: m.content + token } : m
              ),
            }));
          },
          onDone: (meta) => {
            setMessagesByScope((prev) => ({
              ...prev,
              [targetScopeKey]: (prev[targetScopeKey] ?? []).map((m) =>
                m.id === assistantId ? { ...m, isStreaming: false, meta } : m
              ),
            }));
          },
        },
        controller.signal
      );
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        setMessagesByScope((prev) => ({
          ...prev,
          [targetScopeKey]: (prev[targetScopeKey] ?? []).map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  isStreaming: false,
                  content: m.content || 'Generation stopped.',
                }
              : m
          ),
        }));
      } else {
        const message = err instanceof Error ? err.message : 'Query failed.';
        setMessagesByScope((prev) => ({
          ...prev,
          [targetScopeKey]: (prev[targetScopeKey] ?? []).map((m) =>
            m.id === assistantId ? { ...m, isStreaming: false, error: message } : m
          ),
        }));
      }
    } finally {
      abortRef.current = null;
      setIsQuerying(false);
    }
  };

  const handleSelectCitation = (source: SourceExcerpt, messageSources?: SourceExcerpt[]) => {
    if (messageSources && messageSources.length > 0) {
      setSourcesByScope((prev) => ({ ...prev, [scopeKey]: messageSources }));
    }
    setPinnedSourceId(source.chunkId);
    setMobileInspectorOpen(true);
  };

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-[#F6F8F7] text-[#111C18]">
      {/* Desktop Left Emerald Library Rail */}
      <div className="hidden lg:block">
        <LibraryRail
          books={books}
          selectedBookId={selectedBookId}
          isLoading={isLoadingBooks}
          onSelectBook={handleSelectBook}
          onOpenUpload={() => setIsUploadOpen(true)}
          onDeleteBook={handleDeleteBook}
        />
      </div>

      {/* Mobile Library Drawer */}
      {mobileRailOpen && (
        <div
          className="fixed inset-0 z-40 flex bg-[#091814]/60 backdrop-blur-[1px] lg:hidden"
          onClick={() => setMobileRailOpen(false)}
        >
          <div onClick={(e) => e.stopPropagation()} className="h-full max-w-[86vw]">
            <LibraryRail
              books={books}
              selectedBookId={selectedBookId}
              isLoading={isLoadingBooks}
              onSelectBook={handleSelectBook}
              onOpenUpload={() => {
                setMobileRailOpen(false);
                setIsUploadOpen(true);
              }}
              onDeleteBook={handleDeleteBook}
              onCloseMobile={() => setMobileRailOpen(false)}
            />
          </div>
        </div>
      )}

      {/* Center Q&A Workspace */}
      <main className="flex min-w-0 flex-1 flex-col bg-[#F6F8F7]">
        {/* Top Bar */}
        <header className="relative flex min-h-14 shrink-0 items-center justify-between gap-2 border-b border-[#DCE4E0] bg-[#FAFBFB] px-3 py-2 sm:h-16 sm:px-6 lg:px-7">
          <div className="flex min-w-0 flex-1 items-center gap-2.5 sm:gap-3">
            <button
              type="button"
              onClick={() => setMobileRailOpen(true)}
              aria-label="Open book library"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#DCE4E0] bg-white text-[#111C18] hover:bg-[#EAEFEE] lg:hidden"
            >
              <Library className="h-4 w-4" />
            </button>

            <div className="min-w-0">
              <h1 className="truncate text-sm font-semibold text-[#111C18] sm:text-base">
                {selectedBook ? selectedBook.title : 'All Indexed Books'}
              </h1>
              <p className="font-tabular truncate text-[11px] text-[#435951] sm:text-xs">
                {selectedBook
                  ? `${selectedBook.author} · ${
                      selectedBook.totalPages ? `${selectedBook.totalPages} pages · ` : ''
                    }${selectedBook.totalChunks} chunks`
                  : `${books.length} books indexed · Hybrid pgvector + Reranker`}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {messages.length > 0 && !isQuerying && (
              <button
                type="button"
                onClick={handleClearThread}
                title="Clear conversation for this book"
                aria-label="Clear conversation"
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#DCE4E0] bg-white px-2.5 text-xs font-medium text-[#435951] hover:bg-[#EAEFEE] hover:text-[#111C18]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Clear</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setIsUploadOpen(true)}
              aria-label="Upload Book PDF"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#C5D2CC] bg-white px-2.5 text-xs font-semibold text-[#111C18] transition-colors hover:bg-[#EAEFEE] sm:px-3 lg:hidden"
            >
              <Upload className="h-3.5 w-3.5 text-[#146B4F]" />
              <span className="hidden sm:inline">Upload PDF</span>
            </button>

            <button
              type="button"
              onClick={() => setShowSettings((v) => !v)}
              aria-expanded={showSettings}
              aria-label="Retrieval settings"
              className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors sm:px-3 ${
                showSettings
                  ? 'border-[#146B4F] bg-[#E0F0E9] text-[#0F543D]'
                  : 'border-[#DCE4E0] bg-white text-[#435951] hover:bg-[#EAEFEE]'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span className="hidden md:inline">Retrieval</span>
              <span className="font-tabular rounded bg-[#EAEFEE] px-1.5 py-0.5 text-[11px] text-[#111C18]">
                Top-{settings.topK}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setMobileInspectorOpen(true)}
              aria-label="Open source inspector"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#DCE4E0] bg-white px-2.5 text-xs font-medium text-[#111C18] hover:bg-[#EAEFEE] xl:hidden"
            >
              <PanelRight className="h-4 w-4 text-[#146B4F]" />
              <span className="font-tabular">{activeSources.length}</span>
            </button>
          </div>

          {/* Retrieval Settings Popover */}
          {showSettings && (
            <>
              <div
                className="fixed inset-0 z-20"
                onClick={() => setShowSettings(false)}
                aria-hidden="true"
              />
              <div className="absolute top-[56px] right-3 z-30 w-[min(calc(100vw-1.5rem),18rem)] rounded-xl border border-[#C5D2CC] bg-white p-4 shadow-[0_14px_32px_rgba(16,38,32,0.14)] sm:top-[60px] sm:right-6 lg:right-7">
              <div className="mb-3 flex items-center justify-between">
                <span className="text-xs font-bold text-[#111C18]">Retrieval Pipeline</span>
                <button
                  type="button"
                  onClick={() => setShowSettings(false)}
                  className="text-xs text-[#435951] hover:text-[#111C18]"
                >
                  Done
                </button>
              </div>

              <div className="space-y-3 text-xs">
                <div>
                  <div className="mb-1 flex items-center justify-between text-[#435951]">
                    <label htmlFor="topk-range">Excerpts returned (Top-K)</label>
                    <span className="font-tabular font-semibold text-[#111C18]">{settings.topK}</span>
                  </div>
                  <input
                    id="topk-range"
                    type="range"
                    min={2}
                    max={12}
                    value={settings.topK}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, topK: Number.parseInt(e.target.value, 10) }))
                    }
                    className="w-full accent-[#146B4F]"
                  />
                </div>

                <label className="flex cursor-pointer items-center justify-between gap-2 pt-1 text-[#111C18]">
                  <span>Query expansion & rewrite</span>
                  <input
                    type="checkbox"
                    checked={settings.useExpansion}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, useExpansion: e.target.checked }))
                    }
                    className="h-4 w-4 accent-[#146B4F]"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between gap-2 text-[#111C18]">
                  <span>Cross-passage reranking</span>
                  <input
                    type="checkbox"
                    checked={settings.useRerank}
                    onChange={(e) => setSettings((s) => ({ ...s, useRerank: e.target.checked }))}
                    className="h-4 w-4 accent-[#146B4F]"
                  />
                </label>
              </div>
            </div>
            </>
          )}
        </header>

        {/* Global Notices */}
        {uploadNotice && (
          <div className="mx-3 mt-3 flex items-center justify-between gap-2 rounded-lg border border-[#BCE0D2] bg-[#E0F0E9] px-3.5 py-2.5 text-xs font-medium text-[#0F543D] sm:mx-7 sm:px-4">
            <span className="flex min-w-0 items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span className="break-words">{uploadNotice}</span>
            </span>
            <button
              type="button"
              onClick={() => setUploadNotice(null)}
              className="shrink-0 text-xs underline underline-offset-4"
            >
              Dismiss
            </button>
          </div>
        )}

        {booksError && (
          <div className="mx-3 mt-3 flex items-center justify-between gap-2 rounded-lg border border-[#F2BFC2] bg-[#FDF0F1] px-3.5 py-2.5 text-xs text-[#9E1F25] sm:mx-7 sm:px-4">
            <span className="flex min-w-0 items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span className="break-words">{booksError}</span>
            </span>
            <button
              type="button"
              onClick={() => void loadBooks()}
              className="shrink-0 font-semibold underline underline-offset-4"
            >
              Retry
            </button>
          </div>
        )}

        {/* Q&A Conversation Stream */}
        <div className="flex-1 overflow-y-auto px-3 py-4 sm:px-6 sm:py-6 md:px-8">
          <div className="mx-auto flex max-w-[68ch] flex-col gap-5 sm:gap-6">
            {messages.length === 0 ? (
              <div className="my-auto rounded-2xl border border-[#DCE4E0] bg-white p-4 shadow-[0_2px_10px_rgba(16,38,32,0.03)] sm:p-8">
                <div className="flex items-start gap-3 sm:items-center">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#E0F0E9] text-[#146B4F]">
                    <FileSearch className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="text-base font-bold text-[#111C18] sm:text-lg">
                      {selectedBook
                        ? `Ask "${selectedBook.title}"`
                        : 'Ask Your Indexed Book Library'}
                    </h2>
                    <p className="mt-0.5 text-xs leading-relaxed text-[#435951] sm:text-sm">
                      Hybrid dense + full-text search with cross-passage reranking and strict citation grounding.
                    </p>
                  </div>
                </div>

                {books.length === 0 && !isLoadingBooks ? (
                  <div className="mt-5 rounded-xl border border-dashed border-[#B6C7C0] bg-[#FAFBFB] p-4 text-center sm:mt-6 sm:p-5">
                    <p className="text-sm font-medium text-[#111C18]">
                      Your library is empty. Upload a book PDF to get started.
                    </p>
                    <button
                      type="button"
                      onClick={() => setIsUploadOpen(true)}
                      className="mt-3 inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-[#146B4F] px-4 py-2 text-sm font-semibold text-white hover:bg-[#0F5740]"
                    >
                      <Upload className="h-4 w-4" />
                      Upload First PDF
                    </button>
                  </div>
                ) : (
                  <div className="mt-5 space-y-2.5 sm:mt-6">
                    <p className="text-xs font-semibold text-[#435951]">Try a natural question</p>
                    {starterQuestions.map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => void submitQuestion(q)}
                        className="flex min-h-[44px] w-full items-center justify-between gap-3 rounded-xl border border-[#DCE4E0] bg-[#FAFBFB] px-3.5 py-3 text-left text-[13.5px] leading-snug text-[#111C18] transition-colors hover:border-[#146B4F] hover:bg-[#E0F0E9]/45 sm:px-4 sm:text-sm"
                      >
                        <span>{q}</span>
                        <ArrowUp className="h-4 w-4 shrink-0 rotate-45 text-[#146B4F]" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              messages.map((msg) => {
                if (msg.role === 'user') {
                  return (
                    <div key={msg.id} className="flex flex-col items-end gap-1">
                      <span className="max-w-full truncate text-[11px] font-medium text-[#5C726A]">
                        Scope: {msg.bookScopeLabel}
                      </span>
                      <div className="max-w-[92%] break-words rounded-2xl rounded-br-sm bg-[#102620] px-3.5 py-2.5 text-[15px] leading-relaxed text-[#F2F7F4] sm:max-w-[85%] sm:px-4 sm:py-3">
                        {msg.content}
                      </div>
                    </div>
                  );
                }

                return (
                  <article
                    key={msg.id}
                    className="rounded-2xl border border-[#DCE4E0] bg-white p-4 shadow-[0_2px_10px_rgba(16,38,32,0.04)] sm:p-6"
                  >
                    {msg.error ? (
                      <div className="flex items-start gap-2.5 rounded-lg border border-[#F2BFC2] bg-[#FDF0F1] p-3.5 text-sm text-[#9E1F25]">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                        <div>
                          <p className="font-semibold">Unable to answer right now</p>
                          <p className="mt-0.5 text-xs">{msg.error}</p>
                        </div>
                      </div>
                    ) : msg.isStreaming && !msg.content ? (
                      <div className="flex items-center gap-2.5 text-sm text-[#435951]">
                        <span className="h-2 w-2 animate-pulse rounded-full bg-[#146B4F]" />
                        Searching passages, reranking evidence, and drafting grounded answer...
                      </div>
                    ) : (
                      <AnswerText
                        text={msg.content}
                        sources={msg.sources}
                        pinnedSourceId={pinnedSourceId}
                        onSelectCitation={(src) => handleSelectCitation(src, msg.sources)}
                      />
                    )}

                    {/* Answer Metadata Footer */}
                    {!msg.isStreaming && !msg.error && (
                      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[#EAEFEE] pt-3 text-xs text-[#435951]">
                        <div className="font-tabular flex flex-wrap items-center gap-3">
                          <span className="inline-flex items-center gap-1 font-medium text-[#146B4F]">
                            <BookOpen className="h-3.5 w-3.5" />
                            {msg.sources?.length || 0} cited passages
                          </span>
                          {msg.meta?.latencyMs ? <span>{msg.meta.latencyMs} ms</span> : null}
                          {msg.meta?.tokensUsed ? <span>{msg.meta.tokensUsed} tokens</span> : null}
                        </div>

                        {msg.sources && msg.sources.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setSourcesByScope((prev) => ({
                                ...prev,
                                [scopeKey]: msg.sources || [],
                              }));
                              setPinnedSourceId(msg.sources?.[0]?.chunkId || null);
                              setMobileInspectorOpen(true);
                            }}
                            className="font-medium text-[#146B4F] underline-offset-4 hover:underline"
                          >
                            Inspect sources
                          </button>
                        )}
                      </div>
                    )}
                  </article>
                );
              })
            )}
            <div ref={threadEndRef} />
          </div>
        </div>

        {/* Question Composer */}
        <footer className="shrink-0 border-t border-[#DCE4E0] bg-[#FAFBFB] px-3 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-3.5 md:px-8">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submitQuestion();
            }}
            className="mx-auto flex max-w-[68ch] items-end gap-2 rounded-xl border border-[#C5D2CC] bg-white px-2.5 py-1.5 shadow-[0_1px_4px_rgba(16,38,32,0.04)] transition-colors focus-within:border-[#146B4F] focus-within:ring-2 focus-within:ring-[#146B4F]/20 sm:gap-2.5 sm:px-3 sm:py-2"
          >
            <textarea
              ref={textareaRef}
              rows={1}
              value={questionInput}
              disabled={isQuerying || books.length === 0}
              onChange={(e) => {
                setQuestionInput(e.target.value);
                e.target.style.height = 'auto';
                e.target.style.height = `${Math.min(140, e.target.scrollHeight)}px`;
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void submitQuestion();
                }
              }}
              placeholder={
                selectedBook
                  ? `Ask a question about "${
                      selectedBook.title.length > 36
                        ? `${selectedBook.title.slice(0, 34).trim()}…`
                        : selectedBook.title
                    }"...`
                  : 'Ask a question across your indexed books...'
              }
              className="max-h-36 min-h-[40px] flex-1 resize-none border-0 bg-transparent px-1 py-2 text-base leading-6 text-[#111C18] placeholder-[#6E857C] outline-none focus:outline-none focus-visible:outline-none disabled:opacity-50 sm:text-[15px]"
            />

            {isQuerying ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg bg-[#9E1F25] px-3 text-xs font-semibold text-white hover:bg-[#B8292F] sm:px-3.5"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                Stop
              </button>
            ) : (
              <button
                type="submit"
                disabled={!questionInput.trim() || books.length === 0}
                className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg bg-[#146B4F] px-3 text-xs font-semibold text-white transition-colors hover:bg-[#0F5740] disabled:cursor-not-allowed disabled:opacity-45 sm:px-4"
              >
                <span>
                  Ask<span className="hidden sm:inline"> Book</span>
                </span>
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
            )}
          </form>
        </footer>
      </main>

      {/* Desktop Right Source Inspector */}
      <div className="hidden xl:block">
        <SourceInspector
          sources={activeSources}
          pinnedSourceId={pinnedSourceId}
          onPinSource={setPinnedSourceId}
        />
      </div>

      {/* Tablet / Mobile Source Inspector Drawer */}
      {mobileInspectorOpen && (
        <div
          className="fixed inset-0 z-40 flex justify-end bg-[#091814]/60 backdrop-blur-[1px] xl:hidden"
          onClick={() => setMobileInspectorOpen(false)}
        >
          <div onClick={(e) => e.stopPropagation()} className="flex h-full w-full max-w-[400px] justify-end">
            <SourceInspector
              sources={activeSources}
              pinnedSourceId={pinnedSourceId}
              onPinSource={setPinnedSourceId}
              onCloseMobile={() => setMobileInspectorOpen(false)}
            />
          </div>
        </div>
      )}

      {/* PDF Upload & Book Naming Modal Form */}
      <UploadBookModal
        isOpen={isUploadOpen}
        onClose={() => setIsUploadOpen(false)}
        onSuccess={handleUploadSuccess}
      />
    </div>
  );
}
