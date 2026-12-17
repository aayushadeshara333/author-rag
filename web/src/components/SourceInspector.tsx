'use client';

import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, ChevronDown, ChevronUp, Loader2, Sparkles, X } from 'lucide-react';
import { fetchChunkContext } from '@/lib/api';
import type { ChunkContextItem, SourceExcerpt } from '@/types/rag';

interface SourceInspectorProps {
  sources: SourceExcerpt[];
  pinnedSourceId: string | null;
  onPinSource: (chunkId: string | null) => void;
  onCloseMobile?: () => void;
}

export function SourceInspector({
  sources,
  pinnedSourceId,
  onPinSource,
  onCloseMobile,
}: SourceInspectorProps) {
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [expandedMap, setExpandedMap] = useState<
    Record<string, { targetChunkIndex: number; chunks: ChunkContextItem[] }>
  >({});
  const [loadingId, setLoadingId] = useState<string | null>(null);

  // Scroll smoothly to pinned excerpt when user clicks an inline [Excerpt N] pill
  useEffect(() => {
    if (!pinnedSourceId) return;
    const el = cardRefs.current[pinnedSourceId];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [pinnedSourceId]);

  const toggleExpandContext = async (source: SourceExcerpt) => {
    if (expandedMap[source.chunkId]) {
      setExpandedMap((prev) => {
        const next = { ...prev };
        delete next[source.chunkId];
        return next;
      });
      return;
    }

    setLoadingId(source.chunkId);
    try {
      const res = await fetchChunkContext(source.bookId, source.chunkIndex, 1);
      setExpandedMap((prev) => ({
        ...prev,
        [source.chunkId]: {
          targetChunkIndex: res.targetChunkIndex,
          chunks: res.chunks,
        },
      }));
    } catch {
      // Keep non-expanded silently if chunk context unavailable
    } finally {
      setLoadingId(null);
    }
  };

  return (
    <aside className="flex h-full w-full max-w-[400px] shrink-0 flex-col border-l border-[#D4DFDA] bg-[#EAEFEE] xl:w-[380px]">
      <div className="flex items-center justify-between border-b border-[#D4DFDA] px-4 py-3.5 sm:px-5 sm:py-4">
        <div>
          <h2 className="text-sm font-bold text-[#111C18]">Grounded Sources</h2>
          <p className="font-tabular mt-0.5 text-xs text-[#435951]">
            {sources.length > 0
              ? `${sources.length} verified ${sources.length === 1 ? 'passage' : 'passages'}`
              : 'Citations appear here after a query'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {pinnedSourceId && (
            <button
              type="button"
              onClick={() => onPinSource(null)}
              className="rounded-md bg-white px-2.5 py-1.5 text-xs font-medium text-[#146B4F] hover:bg-[#E0F0E9]"
            >
              Show all
            </button>
          )}
          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close source inspector"
              className="inline-flex h-9 w-9 items-center justify-center rounded-md text-[#435951] hover:bg-white xl:hidden"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-3.5 pb-[max(1rem,env(safe-area-inset-bottom))] sm:p-4">
        {sources.length === 0 ? (
          <div className="rounded-xl border border-[#D4DFDA] bg-white/70 p-5 text-sm leading-relaxed text-[#435951]">
            <div className="mb-2 flex items-center gap-2 font-semibold text-[#111C18]">
              <BookOpen className="h-4 w-4 text-[#146B4F]" />
              Source Verification
            </div>
            Ask any natural-language question about an uploaded book. Every inline{' '}
            <span className="font-tabular rounded bg-[#E0F0E9] px-1.5 py-0.5 text-xs font-medium text-[#0F543D]">
              Excerpt
            </span>{' '}
            tag links directly to its exact passage, page number, and surrounding context.
          </div>
        ) : (
          sources.map((src, idx) => {
            const isPinned = pinnedSourceId === src.chunkId;
            const isDimmed = Boolean(pinnedSourceId && !isPinned);
            const expandedEntry = expandedMap[src.chunkId];
            const isExpanded = Boolean(expandedEntry);

            const pageLabel =
              src.pageStart && src.pageEnd && src.pageEnd !== src.pageStart
                ? `pp. ${src.pageStart}-${src.pageEnd}`
                : src.pageStart
                  ? `p. ${src.pageStart}`
                  : `Chunk #${src.chunkIndex}`;

            const beforeChunks = expandedEntry
              ? expandedEntry.chunks.filter((c) => c.chunkIndex < expandedEntry.targetChunkIndex)
              : [];
            const afterChunks = expandedEntry
              ? expandedEntry.chunks.filter((c) => c.chunkIndex > expandedEntry.targetChunkIndex)
              : [];

            return (
              <div
                key={src.chunkId}
                ref={(el) => {
                  cardRefs.current[src.chunkId] = el;
                }}
                onClick={() => onPinSource(isPinned ? null : src.chunkId)}
                className={`cursor-pointer rounded-xl border bg-white p-4 transition-all ${
                  isPinned
                    ? 'border-[#146B4F] ring-1 ring-[#146B4F] shadow-[0_6px_18px_rgba(16,38,32,0.08)]'
                    : 'border-[#D1DDD7] hover:border-[#9DB5AB]'
                } ${isDimmed ? 'opacity-60 hover:opacity-100' : 'opacity-100'}`}
              >
                {/* Top metadata row */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="font-tabular rounded bg-[#E0F0E9] px-1.5 py-0.5 text-xs font-semibold text-[#0F543D]">
                      Excerpt {idx + 1}
                    </span>
                    <span className="font-tabular text-xs font-medium text-[#435951]">
                      {pageLabel}
                    </span>
                  </div>
                  <div className="font-tabular flex items-center gap-1.5 text-[11px] text-[#435951]">
                    <span className="rounded bg-[#F2F6F4] px-1.5 py-0.5 capitalize">
                      {src.matchType}
                    </span>
                    {src.rerankScore !== null && src.rerankScore !== undefined ? (
                      <span
                        className="inline-flex items-center gap-0.5 font-semibold text-[#146B4F]"
                        title="Cross-passage rerank score (0-10)"
                      >
                        <Sparkles className="h-3 w-3" />
                        {src.rerankScore.toFixed(1)}/10
                      </span>
                    ) : (
                      <span>{src.similarityScore.toFixed(2)}</span>
                    )}
                  </div>
                </div>

                {/* Book & Chapter breadcrumb */}
                <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#435951]">
                  <span className="font-semibold text-[#111C18]">{src.bookTitle}</span>
                  {src.chapter && (
                    <span className="truncate text-[#5C726A]">· {src.chapter}</span>
                  )}
                </div>

                {/* Preceding context if expanded */}
                {beforeChunks.map((b) => (
                  <div
                    key={b.id}
                    onClick={(e) => e.stopPropagation()}
                    className="mt-3 rounded-lg border border-[#DCE4E0] bg-[#F6F8F7] p-2.5 text-xs leading-relaxed text-[#435951]"
                  >
                    <div className="font-tabular mb-1 text-[10px] font-semibold text-[#5C726A]">
                      Preceding (Chunk #{b.chunkIndex}
                      {b.pageStart ? ` · p.${b.pageStart}` : ''})
                    </div>
                    <p className="font-book">{b.content}</p>
                  </div>
                ))}

                {/* Main cited book passage (renders Markdown headings and lists cleanly) */}
                <div className="font-book mt-2.5 space-y-2 break-words text-[14px] leading-[1.65] text-[#1A2622]">
                  {src.content
                    .split(/\n{2,}/)
                    .filter((b) => b.trim())
                    .map((block, bIdx) => {
                      const trimmed = block.trim();
                      if (/^#{1,4}\s+/.test(trimmed) && !trimmed.includes('\n')) {
                        return (
                          <p key={bIdx} className="font-sans text-xs font-bold text-[#0F543D]">
                            {trimmed.replace(/^#{1,4}\s+/, '')}
                          </p>
                        );
                      }
                      const lines = trimmed.split('\n').map((l) => l.trim());
                      if (lines.every((l) => /^[-*•]\s+/.test(l))) {
                        return (
                          <ul key={bIdx} className="list-disc space-y-1 pl-4">
                            {lines.map((l, lIdx) => (
                              <li key={lIdx}>{l.replace(/^[-*•]\s+/, '')}</li>
                            ))}
                          </ul>
                        );
                      }
                      if (lines.every((l) => /^\d{1,2}\.\s+/.test(l))) {
                        return (
                          <ol key={bIdx} className="list-decimal space-y-1 pl-4">
                            {lines.map((l, lIdx) => (
                              <li key={lIdx}>{l.replace(/^\d{1,2}\.\s+/, '')}</li>
                            ))}
                          </ol>
                        );
                      }
                      return <p key={bIdx}>{trimmed}</p>;
                    })}
                </div>

                {/* Following context if expanded */}
                {afterChunks.map((a) => (
                  <div
                    key={a.id}
                    onClick={(e) => e.stopPropagation()}
                    className="mt-2.5 rounded-lg border border-[#DCE4E0] bg-[#F6F8F7] p-2.5 text-xs leading-relaxed text-[#435951]"
                  >
                    <div className="font-tabular mb-1 text-[10px] font-semibold text-[#5C726A]">
                      Following (Chunk #{a.chunkIndex}
                      {a.pageStart ? ` · p.${a.pageStart}` : ''})
                    </div>
                    <p className="font-book">{a.content}</p>
                  </div>
                ))}

                {/* Footer metrics + Expand Context signature action */}
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#EBF0ED] pt-2.5 text-xs">
                  <span className="font-tabular text-[11px] text-[#5C726A]">
                    Vec {src.similarityScore.toFixed(2)} · FTS {src.ftsScore.toFixed(2)}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void toggleExpandContext(src);
                    }}
                    disabled={loadingId === src.chunkId}
                    className="inline-flex items-center gap-1 font-medium text-[#146B4F] hover:text-[#0F5740] disabled:opacity-50"
                  >
                    {loadingId === src.chunkId ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        Loading...
                      </>
                    ) : isExpanded ? (
                      <>
                        <ChevronUp className="h-3.5 w-3.5" />
                        Hide context
                      </>
                    ) : (
                      <>
                        <ChevronDown className="h-3.5 w-3.5" />
                        + Expand context
                      </>
                    )}
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
