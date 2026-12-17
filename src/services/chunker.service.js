import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';
import { isHeadingText } from './pdf.service.js';

const sentenceSegmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
const ABBREV_END_RE = /\b(?:Dr|Mr|Mrs|Ms|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|Fig|Ch|No|Vol|pp)\.\s*$/i;
const HEADING_LINE_RE = /^#{1,4}\s+/;

/**
 * Hierarchical Markdown-Aware Parent-Child Chunker:
 * 1. Builds coherent Parent Passages (~2,400 chars) respecting Markdown headings (#/##/###),
 *    preserving lists/tables and maintaining hierarchical breadcrumbs (e.g. "Chapter > Section").
 * 2. Splits each Parent into sentence-aligned Child Chunks (~550 chars, ~90-char overlap),
 *    guaranteeing headings NEVER emit as orphan chunks without body prose.
 */
export function chunkDocumentHierarchical({
  pages = null,
  rawText = '',
  title = '',
  author = '',
  parentSize = 2400,
  childSize = 550,
  childOverlap = 90,
}) {
  const parents = chunkDocument({
    pages,
    rawText,
    title,
    author,
    chunkSize: parentSize,
    chunkOverlap: 0,
  });

  const children = [];

  for (const parent of parents) {
    const childPieces = splitParentIntoChildren(parent.content, childSize, childOverlap);
    for (const piece of childPieces) {
      const built = buildChunk({
        content: piece,
        index: children.length,
        parentIndex: parent.index,
        pageStart: parent.pageStart,
        pageEnd: parent.pageEnd,
        chapter: parent.chapter,
        title,
        author,
        charStart: parent.metadata.charStart,
      });
      children.push(built);
    }
  }

  logger.info(
    {
      parentCount: parents.length,
      childCount: children.length,
      avgParentSize: parents.length
        ? Math.round(parents.reduce((s, p) => s + p.content.length, 0) / parents.length)
        : 0,
      avgChildSize: children.length
        ? Math.round(children.reduce((s, c) => s + c.content.length, 0) / children.length)
        : 0,
    },
    'Hierarchical parent-child chunking complete'
  );

  return { parents, children };
}

function isHeadingParagraph(para) {
  const trimmed = para.trim();
  if (!trimmed) return false;
  if (HEADING_LINE_RE.test(trimmed) && !trimmed.includes('\n')) return true;
  if (!trimmed.includes('\n') && isHeadingText(trimmed)) return true;
  return false;
}

function isMarkdownList(para) {
  const lines = para.split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.length > 0 && lines.every((l) => /^(?:[-*•]|\d{1,2}\.)\s+/.test(l));
}

function splitParentIntoChildren(parentText, childSize, childOverlap) {
  const cleaned = parentText.trim();
  if (!cleaned) return [];
  if (cleaned.length <= childSize) return [cleaned];

  const paragraphs = cleaned.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const pieces = [];
  let current = '';
  let currentHasBody = false;

  const flushCurrent = () => {
    if (!current.trim() || !currentHasBody) return;
    pieces.push(current.trim());
    // Carry sentence-aligned body overlap (never carrying standalone heading lines into overlap)
    const bodyOnly = current
      .split(/\n\s*\n/)
      .filter((p) => !isHeadingParagraph(p))
      .join('\n\n')
      .trim();
    const overlap = getSentenceOverlap(bodyOnly, childOverlap);
    current = overlap;
    currentHasBody = Boolean(overlap);
  };

  for (const para of paragraphs) {
    // Keep heading attached to the body that follows—never flush a heading-only chunk
    if (isHeadingParagraph(para)) {
      if (currentHasBody && current.length + 2 + para.length > childSize * 0.85) {
        flushCurrent();
        current = para;
        currentHasBody = false;
      } else {
        current = current ? `${current}\n\n${para}` : para;
      }
      continue;
    }

    // Keep Markdown lists intact across items when splitting oversized lists
    if (para.length > childSize && isMarkdownList(para)) {
      if (currentHasBody) flushCurrent();
      const listLines = para.split('\n').map((l) => l.trim()).filter(Boolean);
      for (const itemLine of listLines) {
        const sep = current ? (currentHasBody ? '\n' : '\n\n') : '';
        if (currentHasBody && current.length + sep.length + itemLine.length > childSize) {
          flushCurrent();
        }
        const nextSep = current ? (currentHasBody ? '\n' : '\n\n') : '';
        current = current ? `${current}${nextSep}${itemLine}` : itemLine;
        currentHasBody = true;
      }
      continue;
    }

    if (para.length > childSize) {
      if (currentHasBody) {
        flushCurrent();
      }
      const sentences = splitSentences(para);
      for (const sentence of sentences) {
        if (sentence.length > childSize) {
          const wordSlices = splitLongSentenceByWords(sentence, childSize);
          for (const slice of wordSlices) {
            if (currentHasBody && current.length + 1 + slice.length > childSize) {
              flushCurrent();
            }
            const sep = current ? (currentHasBody ? ' ' : '\n\n') : '';
            current = current ? `${current}${sep}${slice}`.trim() : slice;
            currentHasBody = true;
          }
          continue;
        }
        const sep = current ? (currentHasBody ? ' ' : '\n\n') : '';
        if (currentHasBody && current.length + sep.length + sentence.length > childSize) {
          flushCurrent();
        }
        const nextSep = current ? (currentHasBody ? ' ' : '\n\n') : '';
        current = current ? `${current}${nextSep}${sentence}`.trim() : sentence;
        currentHasBody = true;
      }
      continue;
    }

    const sep = current ? '\n\n' : '';
    if (currentHasBody && current.length + sep.length + para.length > childSize) {
      flushCurrent();
      current = current ? `${current}\n\n${para}` : para;
    } else {
      current = `${current}${sep}${para}`;
    }
    currentHasBody = true;
  }

  if (current.trim()) {
    const remaining = current.trim();
    if (!currentHasBody && pieces.length > 0) {
      // Do not leave a trailing orphan heading; attach or drop if redundant
      return pieces;
    }
    if (
      remaining.length < 110 &&
      pieces.length > 0 &&
      pieces[pieces.length - 1].length + remaining.length < childSize * 1.25
    ) {
      pieces[pieces.length - 1] = `${pieces[pieces.length - 1]}\n\n${remaining}`;
    } else {
      pieces.push(remaining);
    }
  }

  return pieces;
}

/**
 * Structure-aware Markdown document chunker.
 * Preserves heading hierarchy breadcrumbs, Markdown lists/tables, PDF page ranges,
 * and sentence-aligned overlap without ever emitting heading-only orphan chunks.
 */
export function chunkDocument({
  pages = null,
  rawText = '',
  title = '',
  author = '',
  chunkSize = config.CHUNK_SIZE,
  chunkOverlap = config.CHUNK_OVERLAP,
}) {
  if (chunkOverlap >= chunkSize) {
    throw new Error('Chunk overlap must be smaller than chunk size');
  }

  const units = pages ? flattenPagesToUnits(pages) : parseRawTextToUnits(rawText);

  if (!units.length) {
    return [];
  }

  const chunks = [];
  let bufferUnits = [];
  let bufferLen = 0;
  const headingStack = { 1: null, 2: null, 3: null };
  let charCursor = 0;

  const getBreadcrumb = () => {
    const parts = [headingStack[1], headingStack[2], headingStack[3]].filter(Boolean);
    if (!parts.length) return null;
    const joined = parts.join(' > ');
    return joined.length > 450 ? parts[parts.length - 1].slice(0, 450) : joined;
  };

  const hasNonHeadingBody = (unitsList) =>
    unitsList.some((u) => !u.isOverlap && !u.isHeading);

  const flushBuffer = () => {
    if (!bufferUnits.length || !hasNonHeadingBody(bufferUnits)) {
      bufferUnits = [];
      bufferLen = 0;
      return;
    }

    const content = bufferUnits
      .map((u) => u.markdown || u.text)
      .join('\n\n')
      .trim();

    if (!content) {
      bufferUnits = [];
      bufferLen = 0;
      return;
    }

    const pageNumbers = bufferUnits
      .map((u) => u.pageNumber)
      .filter((p) => typeof p === 'number' && p > 0);
    const pageStart = pageNumbers.length ? Math.min(...pageNumbers) : null;
    const pageEnd = pageNumbers.length ? Math.max(...pageNumbers) : null;
    const chunkChapter =
      bufferUnits.find((u) => u.isHeading && u.chapter)?.chapter ||
      bufferUnits.find((u) => !u.isOverlap && u.chapter)?.chapter ||
      getBreadcrumb() ||
      null;

    const built = buildChunk({
      content,
      index: chunks.length,
      pageStart,
      pageEnd,
      chapter: chunkChapter,
      title,
      author,
      charStart: charCursor,
    });

    chunks.push(built);
    charCursor += Math.max(1, content.length - chunkOverlap);

    const bodyTextForOverlap = bufferUnits
      .filter((u) => !u.isHeading)
      .map((u) => u.text)
      .join('\n\n')
      .trim();
    const overlapText = chunkOverlap > 0 ? getSentenceOverlap(bodyTextForOverlap, chunkOverlap) : '';
    if (overlapText) {
      const lastPage = pageEnd;
      bufferUnits = [
        {
          text: overlapText,
          markdown: overlapText,
          pageNumber: lastPage,
          chapter: chunkChapter,
          isOverlap: true,
        },
      ];
      bufferLen = overlapText.length;
    } else {
      bufferUnits = [];
      bufferLen = 0;
    }
  };

  for (const unit of units) {
    if (unit.isHeading) {
      const cleanHeading = unit.text.replace(/^#{1,4}\s+/, '').trim();
      const level = Math.min(3, Math.max(1, unit.headingLevel || 2));

      const nonOverlapBodyLen = bufferUnits
        .filter((u) => !u.isOverlap && !u.isHeading)
        .reduce((acc, u) => acc + u.text.length, 0);

      if (nonOverlapBodyLen >= Math.min(120, Math.floor(chunkSize * 0.25))) {
        flushBuffer();
        bufferUnits = [];
        bufferLen = 0;
      } else {
        bufferUnits = bufferUnits.filter((u) => !u.isOverlap);
        bufferLen = bufferUnits.reduce((acc, u) => acc + u.text.length, 0);
      }

      // Update hierarchical heading stack
      headingStack[level] = cleanHeading;
      if (level <= 1) {
        headingStack[2] = null;
        headingStack[3] = null;
      } else if (level === 2) {
        headingStack[3] = null;
      }

      const breadcrumb = getBreadcrumb();
      const mdHeading = `${'#'.repeat(level)} ${cleanHeading}`;

      bufferUnits.push({
        text: cleanHeading,
        markdown: mdHeading,
        pageNumber: unit.pageNumber,
        chapter: breadcrumb,
        isHeading: true,
        headingLevel: level,
      });
      bufferLen += mdHeading.length + 2;
      continue;
    }

    const text = unit.text.trim();
    const mdText = (unit.markdown || text).trim();
    if (!text) continue;

    const activeBreadcrumb = getBreadcrumb();

    if (mdText.length > chunkSize) {
      if (hasNonHeadingBody(bufferUnits)) {
        flushBuffer();
      }

      const sentences = splitSentences(text);
      let subUnits = [...bufferUnits];
      let subLen = bufferLen;

      for (const sentence of sentences) {
        const candidateLen = subLen + (subLen ? 1 : 0) + sentence.length;
        if (candidateLen > chunkSize && hasNonHeadingBody(subUnits)) {
          bufferUnits = subUnits;
          bufferLen = subLen;
          flushBuffer();
          subUnits = [...bufferUnits];
          subLen = bufferLen;
        }

        if (sentence.length > chunkSize) {
          const wordSlices = splitLongSentenceByWords(sentence, chunkSize);
          for (const slice of wordSlices) {
            if (subLen + slice.length > chunkSize && hasNonHeadingBody(subUnits)) {
              bufferUnits = subUnits;
              bufferLen = subLen;
              flushBuffer();
              subUnits = [...bufferUnits];
              subLen = bufferLen;
            }
            subUnits.push({
              text: slice,
              markdown: slice,
              pageNumber: unit.pageNumber,
              chapter: activeBreadcrumb,
            });
            subLen += slice.length + 1;
          }
        } else {
          const last = subUnits[subUnits.length - 1];
          if (last && !last.isOverlap && !last.isHeading && last.pageNumber === unit.pageNumber) {
            last.text = `${last.text} ${sentence}`.trim();
            last.markdown = last.text;
          } else {
            subUnits.push({
              text: sentence,
              markdown: sentence,
              pageNumber: unit.pageNumber,
              chapter: activeBreadcrumb,
            });
          }
          subLen += sentence.length + 1;
        }
      }

      bufferUnits = subUnits;
      bufferLen = subLen;
      continue;
    }

    const addedLen = (bufferLen > 0 ? 2 : 0) + mdText.length;
    if (bufferLen + addedLen > chunkSize && hasNonHeadingBody(bufferUnits)) {
      flushBuffer();
    }

    bufferUnits.push({
      text,
      markdown: mdText,
      pageNumber: unit.pageNumber,
      chapter: activeBreadcrumb,
    });
    bufferLen += (bufferLen > 0 ? 2 : 0) + mdText.length;
  }

  if (hasNonHeadingBody(bufferUnits)) {
    const remaining = bufferUnits
      .filter((u) => !u.isOverlap)
      .map((u) => u.markdown || u.text)
      .join('\n\n')
      .trim();

    if (remaining.length < 140 && chunks.length > 0) {
      const prev = chunks[chunks.length - 1];
      const mergedContent = `${prev.content}\n\n${remaining}`.trim();
      const lastPage = bufferUnits.map((u) => u.pageNumber).filter(Boolean).pop() ?? prev.pageEnd;
      chunks[chunks.length - 1] = buildChunk({
        content: mergedContent,
        index: prev.index,
        pageStart: prev.pageStart,
        pageEnd: lastPage && prev.pageEnd ? Math.max(prev.pageEnd, lastPage) : prev.pageEnd ?? lastPage,
        chapter: prev.chapter,
        title,
        author,
        charStart: prev.metadata.charStart,
      });
    } else {
      flushBuffer();
    }
  }

  logger.info(
    {
      totalChunks: chunks.length,
      avgChunkSize: chunks.length
        ? Math.round(chunks.reduce((sum, c) => sum + c.content.length, 0) / chunks.length)
        : 0,
      chunkSize,
      chunkOverlap,
    },
    'Precision Markdown chunking complete'
  );

  return chunks;
}

export function chunkText(text, options = {}) {
  return chunkDocument({
    rawText: text,
    title: options.title || '',
    author: options.author || '',
    chunkSize: options.chunkSize || config.CHUNK_SIZE,
    chunkOverlap: options.chunkOverlap || config.CHUNK_OVERLAP,
  });
}

function flattenPagesToUnits(pages) {
  const allBlocks = pages.flatMap((p) =>
    p.blocks.map((b) => ({ ...b, pageNumber: p.pageNumber }))
  );
  const hasNonBoilerplateBody = allBlocks.some((b) => !b.isBoilerplate && !b.isHeading);

  const units = [];
  for (const block of allBlocks) {
    if (hasNonBoilerplateBody && block.isBoilerplate) continue;

    if (block.type === 'list' || block.type === 'table') {
      const cleanBlock = (block.markdown || block.text || '').trim();
      if (!cleanBlock) continue;
      units.push({
        text: cleanBlock,
        markdown: cleanBlock,
        pageNumber: block.pageNumber,
        isHeading: false,
        headingLevel: 0,
      });
      continue;
    }

    const cleaned = cleanTextArtifacts(block.text);
    if (!cleaned) continue;
    const mdClean = block.isHeading
      ? `${'#'.repeat(Math.min(3, Math.max(1, block.headingLevel || 2)))} ${cleaned.replace(/^#{1,4}\s+/, '')}`
      : cleaned;

    units.push({
      text: cleaned.replace(/^#{1,4}\s+/, ''),
      markdown: mdClean,
      pageNumber: block.pageNumber,
      isHeading: Boolean(block.isHeading),
      headingLevel: block.headingLevel || (block.isHeading ? 2 : 0),
    });
  }
  return units;
}

function parseRawTextToUnits(rawText) {
  const normalized = rawText.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const hasFormFeeds = normalized.includes('\f');
  const rawPages = hasFormFeeds ? normalized.split('\f') : [normalized];
  const units = [];

  for (let i = 0; i < rawPages.length; i++) {
    const pageNumber = hasFormFeeds ? i + 1 : null;
    let pageText = rawPages[i];

    if (hasFormFeeds) {
      pageText = pageText
        .replace(/\n[A-Z0-9\s]{1,26}\s*$/, '')
        .replace(/^\s*\d{1,4}\s*\n/, '');
    }

    const rawBlocks = pageText
      .split(/\n\s*\n/)
      .map((b) => b.trim())
      .filter(Boolean);

    for (const block of rawBlocks) {
      const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
      if (!lines.length) continue;

      if (lines.length === 1 && /^[A-Z]$/.test(lines[0])) continue;

      let bodyStart = 0;
      while (bodyStart < lines.length && isHeadingText(lines[bodyStart])) {
        const rawLine = lines[bodyStart];
        const mdMatch = rawLine.match(/^(#{1,4})\s+(.+)$/);
        const headingLevel = mdMatch ? Math.min(3, mdMatch[1].length) : 2;
        const headingLine = cleanTextArtifacts(mdMatch ? mdMatch[2] : rawLine);

        if (headingLine && !/^[═─\-_*=~]{3,}$/.test(headingLine)) {
          units.push({
            text: headingLine,
            markdown: `${'#'.repeat(headingLevel)} ${headingLine}`,
            pageNumber,
            isHeading: true,
            headingLevel,
          });
        }
        bodyStart++;
      }

      if (bodyStart < lines.length) {
        const bodyLines = lines.slice(bodyStart);
        const isList = bodyLines.every((l) => /^(?:[-*•]|\d{1,2}\.)\s+/.test(l));
        if (isList) {
          const mdList = bodyLines.join('\n');
          units.push({
            text: mdList,
            markdown: mdList,
            pageNumber,
            isHeading: false,
            headingLevel: 0,
          });
        } else {
          const para = cleanTextArtifacts(bodyLines.join('\n'));
          if (para && !/^[═─\-_*=~]{3,}$/.test(para)) {
            units.push({
              text: para,
              markdown: para,
              pageNumber,
              isHeading: false,
              headingLevel: 0,
            });
          }
        }
      }
    }
  }

  return units;
}

function cleanTextArtifacts(text) {
  return text
    .replace(/([a-zA-Z])-\n([a-zA-Z])/g, '$1$2')
    .replace(/\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitSentences(text) {
  const raw = [...sentenceSegmenter.segment(text)]
    .map((s) => s.segment.trim())
    .filter(Boolean);

  const merged = [];
  for (const seg of raw) {
    if (merged.length > 0 && ABBREV_END_RE.test(merged[merged.length - 1])) {
      merged[merged.length - 1] = `${merged[merged.length - 1]} ${seg}`;
    } else {
      merged.push(seg);
    }
  }
  return merged.length ? merged : [text];
}

function splitLongSentenceByWords(sentence, maxLen) {
  const words = sentence.split(/\s+/);
  const slices = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length > maxLen && cur) {
      slices.push(cur);
      cur = w;
    } else {
      cur = next;
    }
  }
  if (cur) slices.push(cur);
  return slices;
}

function getSentenceOverlap(text, overlapSize) {
  if (!overlapSize || !text) return '';
  if (text.length <= overlapSize) return text;

  const sentences = splitSentences(text);
  const selected = [];
  let len = 0;

  for (let i = sentences.length - 1; i >= 0; i--) {
    const s = sentences[i];
    if (len + s.length + 1 > overlapSize && selected.length > 0) {
      break;
    }
    selected.unshift(s);
    len += s.length + 1;
    if (len >= overlapSize) break;
  }

  const joined = selected.join(' ').trim();
  if (joined.length > overlapSize * 1.4) {
    const tail = joined.slice(-overlapSize);
    const firstSpace = tail.indexOf(' ');
    return firstSpace > 0 ? tail.slice(firstSpace + 1).trim() : tail.trim();
  }
  return joined;
}

function buildChunk({
  content,
  index,
  parentIndex = null,
  pageStart,
  pageEnd,
  chapter,
  title,
  author,
  charStart,
}) {
  const pageLabel =
    pageStart && pageEnd
      ? pageStart === pageEnd
        ? `Page ${pageStart}`
        : `Pages ${pageStart}-${pageEnd}`
      : null;

  const headerParts = [];
  if (title) headerParts.push(`Book: "${title}"`);
  if (author) headerParts.push(`Author: ${author}`);
  if (chapter) headerParts.push(`Section: ${chapter}`);
  if (pageLabel) headerParts.push(pageLabel);

  const contextualContent = headerParts.length
    ? `[${headerParts.join(' | ')}]\n${content}`
    : content;

  const wordCount = content.split(/\s+/).filter(Boolean).length;
  const tokenCount = Math.ceil(wordCount * 1.33);

  return {
    content,
    contextualContent,
    index,
    parentIndex,
    pageStart,
    pageEnd,
    chapter,
    tokenCount,
    metadata: {
      charStart,
      charEnd: charStart + content.length,
      charCount: content.length,
      wordCount,
      pageStart,
      pageEnd,
      chapter,
      parentIndex,
    },
  };
}
