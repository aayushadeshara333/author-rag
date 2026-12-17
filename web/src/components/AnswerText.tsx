'use client';

import React from 'react';
import type { SourceExcerpt } from '@/types/rag';

interface AnswerTextProps {
  text: string;
  sources?: SourceExcerpt[];
  pinnedSourceId: string | null;
  onSelectCitation: (source: SourceExcerpt) => void;
}

const CITATION_GROUP_RE = /(\[Excerpt\s+\d+(?:\s*,\s*(?:Excerpt\s+)?\d+)*\])/gi;
const INLINE_STYLE_RE = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;

/**
 * Renders grounded answer blocks (paragraphs and lists), lightweight inline formatting
 * (**bold**, *italic*, `code`), and clickable [Excerpt N] citation pills.
 */
export function AnswerText({
  text,
  sources = [],
  pinnedSourceId,
  onSelectCitation,
}: AnswerTextProps) {
  const blocks = text.split(/\n{2,}/).filter((p) => p.trim().length > 0);

  const renderInlineFormatting = (segment: string, keyPrefix: string) => {
    const tokens = segment.split(INLINE_STYLE_RE);
    return tokens.map((tok, i) => {
      if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
        return (
          <strong key={`${keyPrefix}-${i}`} className="font-semibold text-[#111C18]">
            {tok.slice(2, -2)}
          </strong>
        );
      }
      if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
        return (
          <code
            key={`${keyPrefix}-${i}`}
            className="font-tabular break-words rounded bg-[#EAEFEE] px-1.5 py-0.5 text-[13px] text-[#0F543D]"
          >
            {tok.slice(1, -1)}
          </code>
        );
      }
      if (tok.startsWith('*') && tok.endsWith('*') && tok.length > 2) {
        return (
          <em key={`${keyPrefix}-${i}`} className="italic">
            {tok.slice(1, -1)}
          </em>
        );
      }
      return <React.Fragment key={`${keyPrefix}-${i}`}>{tok}</React.Fragment>;
    });
  };

  const renderWithCitations = (lineText: string, keyPrefix: string) => {
    const parts = lineText.split(CITATION_GROUP_RE);
    return parts.map((part, idx) => {
      if (!part.match(/^\[Excerpt\s+/i)) {
        return (
          <React.Fragment key={`${keyPrefix}-${idx}`}>
            {renderInlineFormatting(part, `${keyPrefix}-${idx}`)}
          </React.Fragment>
        );
      }

      const nums = [...part.matchAll(/\d+/g)].map((m) => Number.parseInt(m[0], 10));
      if (!nums.length) return <React.Fragment key={`${keyPrefix}-${idx}`}>{part}</React.Fragment>;

      return (
        <span
          key={`${keyPrefix}-${idx}`}
          className="mx-0.5 inline-flex flex-wrap items-center gap-1 align-baseline"
        >
          {nums.map((num) => {
            const src = sources[num - 1];
            if (!src) {
              return (
                <span
                  key={num}
                  className="font-tabular rounded bg-[#EAEFEE] px-1.5 py-0.5 text-xs font-medium text-[#435951]"
                >
                  Excerpt {num}
                </span>
              );
            }

            const isPinned = pinnedSourceId === src.chunkId;
            const pageLabel = src.pageStart ? ` · p.${src.pageStart}` : '';

            return (
              <button
                key={num}
                type="button"
                onClick={() => onSelectCitation(src)}
                className={`font-tabular inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium transition-colors ${
                  isPinned
                    ? 'bg-[#146B4F] text-white'
                    : 'bg-[#E0F0E9] text-[#0F543D] hover:bg-[#CBE6DA]'
                }`}
                title={`Inspect Excerpt ${num}${src.chapter ? ` (${src.chapter})` : ''}`}
              >
                Excerpt {num}
                {pageLabel}
              </button>
            );
          })}
        </span>
      );
    });
  };

  return (
    <div className="min-w-0 space-y-3.5 break-words text-[15px] leading-[1.7] text-[#111C18] sm:text-[15.5px]">
      {blocks.map((block, bIdx) => {
        const lines = block.split('\n').map((l) => l.trimEnd());
        const isBulletList = lines.length > 0 && lines.every((l) => /^[-*•]\s+/.test(l.trim()));
        const isOrderedList = lines.length > 0 && lines.every((l) => /^\d+\.\s+/.test(l.trim()));

        if (isBulletList) {
          return (
            <ul key={bIdx} className="list-disc space-y-1.5 pl-5">
              {lines.map((line, lIdx) => (
                <li key={lIdx}>{renderWithCitations(line.trim().replace(/^[-*•]\s+/, ''), `b-${bIdx}-${lIdx}`)}</li>
              ))}
            </ul>
          );
        }

        if (isOrderedList) {
          return (
            <ol key={bIdx} className="list-decimal space-y-1.5 pl-5">
              {lines.map((line, lIdx) => (
                <li key={lIdx}>{renderWithCitations(line.trim().replace(/^\d+\.\s+/, ''), `o-${bIdx}-${lIdx}`)}</li>
              ))}
            </ol>
          );
        }

        return (
          <p key={bIdx} className="whitespace-pre-wrap">
            {renderWithCitations(block, `p-${bIdx}`)}
          </p>
        );
      })}
    </div>
  );
}
