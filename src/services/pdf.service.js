import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { logger } from '../utils/logger.js';

const PDF_MAGIC_BYTES = '%PDF-';

/**
 * Extract structured Markdown blocks and full document Markdown from a PDF buffer.
 * - Preserves exact page numbers and multi-column reading order
 * - Detects font-size + bold heading hierarchy (#, ##, ###) and merges multi-line chapter titles
 * - Preserves bullet lists, numbered lists, and simple multi-column tables in Markdown
 * - Strips repeating running headers/footers, standalone page numbers, and front-matter boilerplate (TOC / CIP)
 */
export async function extractPdfPages(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) {
    const err = new Error('Uploaded file is empty or invalid.');
    err.statusCode = 400;
    throw err;
  }

  const header = buffer.subarray(0, 5).toString('ascii');
  if (header !== PDF_MAGIC_BYTES) {
    const err = new Error('Invalid PDF file: missing %PDF- header.');
    err.statusCode = 400;
    throw err;
  }

  let pdfDoc;
  try {
    const uint8 = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    const loadingTask = pdfjsLib.getDocument({
      data: uint8,
      useSystemFont: true,
      verbosity: 0,
    });
    pdfDoc = await loadingTask.promise;
  } catch (error) {
    logger.warn({ err: error }, 'Failed to parse PDF document');
    const err = new Error(
      error?.name === 'PasswordException'
        ? 'This PDF is password-protected. Please upload an unlocked PDF.'
        : `Unable to read PDF: ${error.message}`
    );
    err.statusCode = 422;
    throw err;
  }

  let totalPages;
  let pdfMetadata = {};
  const rawPages = [];
  const fontSizes = [];

  try {
    totalPages = pdfDoc.numPages;
    if (totalPages === 0) {
      const err = new Error('PDF contains zero pages.');
      err.statusCode = 422;
      throw err;
    }

    try {
      const meta = await pdfDoc.getMetadata();
      const info = meta?.info || {};
      pdfMetadata = {
        title: typeof info.Title === 'string' && info.Title.trim() ? info.Title.trim() : undefined,
        author: typeof info.Author === 'string' && info.Author.trim() ? info.Author.trim() : undefined,
      };
    } catch {
      // Metadata is optional
    }

    for (let pageNumber = 1; pageNumber <= totalPages; pageNumber++) {
      const page = await pdfDoc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1.0 });
      const textContent = await page.getTextContent({ includeMarkedContent: false });

      const lines = groupItemsIntoLines(
        textContent.items,
        textContent.styles || {},
        viewport.height,
        viewport.width
      );
      for (const line of lines) {
        if (line.fontSize > 0) fontSizes.push(line.fontSize);
      }
      rawPages.push({ pageNumber, pageHeight: viewport.height, lines });
      page.cleanup?.();
    }
  } finally {
    await pdfDoc.destroy().catch(() => {});
  }

  const bodyFontSize = computeMedian(fontSizes) || 11;
  const { topHeaders, bottomFooters } = detectRunningMarginLines(rawPages);

  const pages = [];
  const markdownParts = [];
  let rawTextLength = 0;
  let boilerplatePagesSkipped = 0;

  for (const rawPage of rawPages) {
    const filteredLines = rawPage.lines.filter((line) => {
      const normalized = normalizeMarginCandidate(line.text);
      if (!normalized) return false;
      if (
        isStandalonePageNumber(
          line.text,
          rawPage.pageNumber,
          rawPage.pageHeight,
          line.y,
          line.fontSize,
          bodyFontSize
        )
      ) {
        return false;
      }
      if (line.y < rawPage.pageHeight * 0.14 && topHeaders.has(normalized)) return false;
      if (line.y > rawPage.pageHeight * 0.86 && bottomFooters.has(normalized)) return false;
      return true;
    });

    const isBoilerplate = isFrontMatterOrTocPage(filteredLines, rawPage.pageNumber, totalPages);
    if (isBoilerplate) boilerplatePagesSkipped++;

    const blocks = linesToMarkdownBlocks(filteredLines, bodyFontSize, isBoilerplate);
    for (const b of blocks) rawTextLength += b.text.length;

    const nonBoilerBlocks = blocks.filter((b) => !b.isBoilerplate);
    if (nonBoilerBlocks.length) {
      markdownParts.push(
        `<!-- page:${rawPage.pageNumber} -->\n\n${nonBoilerBlocks
          .map((b) => b.markdown || b.text)
          .join('\n\n')}`
      );
    }

    pages.push({ pageNumber: rawPage.pageNumber, isBoilerplate, blocks });
  }

  if (rawTextLength < 40) {
    const err = new Error(
      'No selectable text could be extracted from this PDF. It appears to be a scanned/image-only PDF; please run OCR first.'
    );
    err.statusCode = 422;
    throw err;
  }

  const markdown = markdownParts.join('\n\n');

  logger.info(
    {
      totalPages,
      rawTextLength,
      markdownLength: markdown.length,
      boilerplatePagesSkipped,
      bodyFontSize: Number(bodyFontSize.toFixed(1)),
    },
    'PDF-to-Markdown extraction complete'
  );

  return { pages, markdown, totalPages, rawTextLength, boilerplatePagesSkipped, pdfMetadata };
}

/**
 * Group pdf.js text items into visual lines in true reading order,
 * automatically detecting two-column layouts.
 */
function groupItemsIntoLines(items, styles, pageHeight, pageWidth = 612) {
  const tokens = [];

  for (const item of items) {
    if (!item || typeof item.str !== 'string') continue;
    const str = item.str;
    if (!str.trim() && !item.hasEOL) continue;

    const tx = item.transform || [1, 0, 0, 1, 0, 0];
    const fontSize = Math.hypot(tx[0], tx[1]) || Math.abs(tx[3]) || 11;
    const x = tx[4] ?? 0;
    const y = pageHeight - (tx[5] ?? 0);
    const width = item.width || Math.max(2, str.length * fontSize * 0.45);
    const style = item.fontName ? styles[item.fontName] : null;
    const fontDesc = `${item.fontName || ''} ${style?.fontFamily || ''}`.toLowerCase();
    const isBold = /bold|black|heavy|demi|semibold/.test(fontDesc);

    tokens.push({ str, x, y, width, fontSize, isBold, hasEOL: Boolean(item.hasEOL) });
  }

  if (!tokens.length) return [];

  const gutter = detectTwoColumnGutter(tokens, pageWidth);
  if (!gutter) {
    return buildLinesFromTokens(tokens);
  }

  const spanning = [];
  const leftTokens = [];
  const rightTokens = [];

  for (const tok of tokens) {
    const startX = tok.x;
    const endX = tok.x + tok.width;
    if (startX < gutter.leftEdge && endX > gutter.rightEdge) {
      spanning.push(tok);
    } else if (endX <= gutter.center) {
      leftTokens.push(tok);
    } else {
      rightTokens.push(tok);
    }
  }

  const colMinY = Math.min(
    leftTokens.length ? Math.min(...leftTokens.map((t) => t.y)) : Infinity,
    rightTokens.length ? Math.min(...rightTokens.map((t) => t.y)) : Infinity
  );
  const colMaxY = Math.max(
    leftTokens.length ? Math.max(...leftTokens.map((t) => t.y)) : -Infinity,
    rightTokens.length ? Math.max(...rightTokens.map((t) => t.y)) : -Infinity
  );

  const topSpan = spanning.filter((t) => t.y < colMinY);
  const bottomSpan = spanning.filter((t) => t.y > colMaxY);
  const midSpan = spanning.filter((t) => t.y >= colMinY && t.y <= colMaxY);

  return [
    ...buildLinesFromTokens(topSpan),
    ...buildLinesFromTokens([...leftTokens, ...midSpan]),
    ...buildLinesFromTokens(rightTokens),
    ...buildLinesFromTokens(bottomSpan),
  ];
}

function detectTwoColumnGutter(tokens, pageWidth) {
  if (tokens.length < 10 || !pageWidth) return null;

  const minScan = pageWidth * 0.36;
  const maxScan = pageWidth * 0.64;
  let bestGutterStart = null;
  let bestGutterEnd = null;
  let runStart = null;

  for (let x = minScan; x <= maxScan; x += 3) {
    const crossing = tokens.some((t) => t.str.trim() && t.x < x && t.x + t.width > x);
    if (!crossing) {
      if (runStart === null) runStart = x;
    } else {
      if (runStart !== null) {
        const width = x - runStart;
        if (width >= 14 && (!bestGutterStart || width > bestGutterEnd - bestGutterStart)) {
          bestGutterStart = runStart;
          bestGutterEnd = x;
        }
        runStart = null;
      }
    }
  }
  if (runStart !== null) {
    const width = maxScan - runStart;
    if (width >= 14 && (!bestGutterStart || width > bestGutterEnd - bestGutterStart)) {
      bestGutterStart = runStart;
      bestGutterEnd = maxScan;
    }
  }

  if (bestGutterStart === null) return null;

  const center = (bestGutterStart + bestGutterEnd) / 2;
  const leftDistinctY = new Set(
    tokens.filter((t) => t.x + t.width <= center && t.str.trim()).map((t) => Math.round(t.y / 6))
  );
  const rightDistinctY = new Set(
    tokens.filter((t) => t.x >= center && t.str.trim()).map((t) => Math.round(t.y / 6))
  );

  if (leftDistinctY.size < 5 || rightDistinctY.size < 5) return null;

  return { leftEdge: bestGutterStart, rightEdge: bestGutterEnd, center };
}

function buildLinesFromTokens(tokens) {
  if (!tokens.length) return [];

  const sorted = [...tokens].sort((a, b) => {
    const yTol = Math.max(2, Math.min(a.fontSize, b.fontSize) * 0.4);
    if (Math.abs(a.y - b.y) <= yTol) {
      return a.x - b.x;
    }
    return a.y - b.y;
  });

  const lines = [];
  let current = null;

  for (const tok of sorted) {
    const yTol = Math.max(2.5, tok.fontSize * 0.45);

    if (!current || Math.abs(tok.y - current.y) > yTol) {
      if (current) lines.push(finalizeLine(current));
      current = {
        y: tok.y,
        items: [tok],
        fontSizeSum: tok.fontSize * Math.max(1, tok.str.trim().length),
        boldWeightSum: (tok.isBold ? 1 : 0) * Math.max(1, tok.str.trim().length),
        weightSum: Math.max(1, tok.str.trim().length),
      };
    } else {
      current.items.push(tok);
      const w = Math.max(1, tok.str.trim().length);
      current.fontSizeSum += tok.fontSize * w;
      current.boldWeightSum += (tok.isBold ? 1 : 0) * w;
      current.weightSum += w;
    }
  }

  if (current) lines.push(finalizeLine(current));

  return lines.filter((l) => l.text.trim().length > 0);
}

function finalizeLine(lineGroup) {
  lineGroup.items.sort((a, b) => a.x - b.x);
  let text = '';
  const cells = [];
  let currentCell = '';
  let prevEnd = null;
  const avgFontSize = lineGroup.fontSizeSum / lineGroup.weightSum;

  for (const item of lineGroup.items) {
    const chunk = item.str;
    if (!chunk) continue;
    if (prevEnd !== null) {
      const gap = item.x - prevEnd;
      const spaceThreshold = Math.max(1.5, item.fontSize * 0.18);
      const cellThreshold = Math.max(22, item.fontSize * 2.4);

      if (gap > cellThreshold) {
        if (currentCell.trim()) cells.push(currentCell.replace(/\s+/g, ' ').trim());
        currentCell = chunk;
        if (!text.endsWith(' ') && !chunk.startsWith(' ')) text += ' ';
      } else if (gap > spaceThreshold && !text.endsWith(' ') && !chunk.startsWith(' ')) {
        text += ' ';
        currentCell += ' ';
      }
    }
    text += chunk;
    currentCell += chunk;
    prevEnd = item.x + (item.width || chunk.length * item.fontSize * 0.45);
  }

  if (currentCell.trim()) {
    cells.push(currentCell.replace(/\s+/g, ' ').trim());
  }

  return {
    y: lineGroup.y,
    xStart: lineGroup.items[0]?.x ?? 0,
    fontSize: avgFontSize,
    isBold: lineGroup.boldWeightSum / lineGroup.weightSum >= 0.7,
    cells,
    text: text.replace(/\s+/g, ' ').trim(),
  };
}

function detectRunningMarginLines(rawPages) {
  const topCounts = new Map();
  const bottomCounts = new Map();
  const minRepeat = rawPages.length >= 5 ? Math.max(3, Math.floor(rawPages.length * 0.3)) : 999;

  for (const page of rawPages) {
    const seenTop = new Set();
    const seenBottom = new Set();

    for (const line of page.lines) {
      const norm = normalizeMarginCandidate(line.text);
      if (!norm || norm.length > 90) continue;

      if (line.y < page.pageHeight * 0.14 && !seenTop.has(norm)) {
        seenTop.add(norm);
        topCounts.set(norm, (topCounts.get(norm) || 0) + 1);
      }
      if (line.y > page.pageHeight * 0.86 && !seenBottom.has(norm)) {
        seenBottom.add(norm);
        bottomCounts.set(norm, (bottomCounts.get(norm) || 0) + 1);
      }
    }
  }

  const topHeaders = new Set();
  const bottomFooters = new Set();

  for (const [k, count] of topCounts.entries()) {
    if (count >= minRepeat) topHeaders.add(k);
  }
  for (const [k, count] of bottomCounts.entries()) {
    if (count >= minRepeat) bottomFooters.add(k);
  }

  return { topHeaders, bottomFooters };
}

function normalizeMarginCandidate(text) {
  return text.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().toLowerCase();
}

function isStandalonePageNumber(text, pageNumber, pageHeight, y, fontSize = 11, bodyFontSize = 11) {
  const trimmed = text.trim();
  const inMargin = y < pageHeight * 0.14 || y > pageHeight * 0.88;
  if (!inMargin) return false;
  // Never strip enlarged chapter numbers (e.g., uppercase Roman numeral "I" near top of chapter page)
  if (fontSize >= bodyFontSize * 1.18) return false;
  if (/^(?:page\s*)?\d{1,4}(?:\s*of\s*\d{1,4})?$/i.test(trimmed)) return true;
  // Front-matter page numbers are lowercase Roman numerals (i, ii, iv, xii), not uppercase chapter "I"
  if (/^[ivxlcdm]{1,7}$/.test(trimmed) && pageNumber < 25) return true;
  return false;
}

/**
 * Identify copyright/CIP front-matter and Table of Contents pages so they don't pollute
 * chunk embeddings or hijack active chapter headings.
 */
function isFrontMatterOrTocPage(lines, pageNumber, totalPages) {
  if (!lines.length || totalPages <= 4 || pageNumber > Math.min(18, Math.ceil(totalPages * 0.18))) {
    return false;
  }

  const joined = lines.map((l) => l.text).join('\n');

  // Cataloging-in-Publication / Copyright page signals
  const copyrightHits = [
    /library of congress cataloging/i,
    /\bisbn\s+[\d-]{10,}/i,
    /\bcopyright\s*©/i,
    /\ball rights reserved\b/i,
    /\ban imprint of\b/i,
    /\blccn\s+\d+/i,
  ].filter((re) => re.test(joined)).length;
  if (copyrightHits >= 2) return true;

  // Table of Contents page signals (must not trigger if page contains a real narrative PROLOGUE/CHAPTER body)
  const hasTocHeader = lines.slice(0, 4).some((l) => /^(?:table of )?contents$/i.test(l.text.trim()));
  const hasNarrativeBody = lines.some((l) => l.text.length > 150 && /[.!?]$/.test(l.text));
  if (hasTocHeader && !hasNarrativeBody) return true;

  const tocLikeLines = lines.filter((l) =>
    /^(?:[IVXLC]+\.|chapter\s+\d+|\d+\.)\s+.{3,70}(?:\s+\d{1,4})?$/i.test(l.text.trim())
  ).length;
  if (tocLikeLines >= 5 && !hasNarrativeBody) return true;

  return false;
}

function detectHeadingLevel(line, bodyFontSize) {
  const t = line.text.trim();
  if (!t || t.length > 140) return 0;

  // Never classify bullet or numbered list items as headings
  if (/^[•▪◦‣●○■*-]\s+/.test(t) || /^\d{1,2}[.)]\s+/.test(t)) {
    return 0;
  }

  // Standalone Roman numeral chapter number (e.g. "I", "II", "IV") with larger font
  if (/^[IVXLCDM]{1,6}$/.test(t) && line.fontSize >= bodyFontSize * 1.15) {
    return 1;
  }

  const ratio = bodyFontSize > 0 ? line.fontSize / bodyFontSize : 1;

  if (
    /^(?:PART|CHAPTER|BOOK)\s+(?:\d+|[IVXLCDM]+|ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE|TEN)\b/i.test(
      t
    ) ||
    /^(?:PROLOGUE|EPILOGUE|INTRODUCTION|PREFACE|CONCLUSION|AFTERWORD|APPENDIX)\b/i.test(t)
  ) {
    return ratio >= 1.3 ? 1 : 2;
  }

  if (ratio >= 1.55 && !/[.,;]$/.test(t)) return 1;
  if (ratio >= 1.25 && !/[.,;]$/.test(t)) return 2;
  if (ratio >= 1.14 && t.length <= 100 && !/[.,;]$/.test(t)) return 3;

  if (line.isBold && t.length <= 85 && !/[.!,;]$/.test(t) && t.split(/\s+/).length <= 12) {
    return 3;
  }

  if (isHeadingText(t)) return 2;

  return 0;
}

function linesToMarkdownBlocks(lines, bodyFontSize, isBoilerplate = false) {
  if (!lines.length) return [];

  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 1. Heading block (merge up to 3 consecutive heading lines into one clean heading)
    const level = detectHeadingLevel(line, bodyFontSize);
    if (level > 0) {
      let bestLevel = level;
      const parts = [line.text.replace(/^#{1,4}\s+/, '').trim()];
      let j = i + 1;

      while (j < lines.length && parts.length < 3) {
        const nextLine = lines[j];
        const nextLevel = detectHeadingLevel(nextLine, bodyFontSize);
        const gap = nextLine.y - lines[j - 1].y;
        // Merge subtitle/title lines sitting directly under a heading with tight vertical spacing
        if (nextLevel > 0 && gap <= Math.max(line.fontSize, nextLine.fontSize) * 2.4) {
          bestLevel = Math.min(bestLevel, nextLevel);
          parts.push(nextLine.text.replace(/^#{1,4}\s+/, '').trim());
          j++;
        } else {
          break;
        }
      }

      // Format cleanly: e.g. ["I", "IKIGAI", "The art of staying young"] -> "I. IKIGAI — The art of staying young"
      let mergedTitle;
      if (parts.length >= 2 && /^[IVXLCDM]{1,6}$/.test(parts[0])) {
        mergedTitle = `${parts[0]}. ${parts.slice(1).join(' — ')}`;
      } else {
        mergedTitle = parts.join(' — ');
      }

      const hashes = '#'.repeat(Math.min(3, Math.max(1, bestLevel)));
      blocks.push({
        text: mergedTitle,
        markdown: `${hashes} ${mergedTitle}`,
        type: 'heading',
        isHeading: true,
        headingLevel: bestLevel,
        isBoilerplate,
      });
      i = j;
      continue;
    }

    // 2. Table block (2+ consecutive lines with >= 2 aligned columns)
    if (line.cells.length >= 2 && i + 1 < lines.length && lines[i + 1].cells.length >= 2) {
      const colCount = line.cells.length;
      const rows = [line.cells];
      let j = i + 1;
      while (j < lines.length && lines[j].cells.length === colCount) {
        rows.push(lines[j].cells);
        j++;
      }
      if (rows.length >= 2) {
        const headerRow = `| ${rows[0].join(' | ')} |`;
        const sepRow = `| ${rows[0].map(() => '---').join(' | ')} |`;
        const bodyRows = rows.slice(1).map((r) => `| ${r.join(' | ')} |`);
        const mdTable = [headerRow, sepRow, ...bodyRows].join('\n');
        blocks.push({
          text: mdTable,
          markdown: mdTable,
          type: 'table',
          isHeading: false,
          headingLevel: 0,
          isBoilerplate,
        });
        i = j;
        continue;
      }
    }

    // 3. Bullet or numbered list block
    const listMatch = matchListStart(line.text);
    if (listMatch) {
      const listItems = [];
      let currentItem = listMatch;
      let j = i + 1;

      while (j < lines.length) {
        const nextLine = lines[j];
        if (detectHeadingLevel(nextLine, bodyFontSize) > 0) break;
        const gap = nextLine.y - lines[j - 1].y;
        const nextMatch = matchListStart(nextLine.text);

        if (nextMatch) {
          listItems.push(currentItem);
          currentItem = nextMatch;
          j++;
        } else if (gap <= Math.max(bodyFontSize, nextLine.fontSize) * 1.65) {
          currentItem = {
            ...currentItem,
            body: joinWrappedLine(currentItem.body, nextLine.text),
          };
          j++;
        } else {
          break;
        }
      }
      listItems.push(currentItem);

      const mdList = listItems
        .map((item) => `${item.marker} ${item.body.replace(/\s+/g, ' ').trim()}`)
        .join('\n');

      blocks.push({
        text: mdList,
        markdown: mdList,
        type: 'list',
        isHeading: false,
        headingLevel: 0,
        isBoilerplate,
      });
      i = j;
      continue;
    }

    // 4. Standard paragraph block
    let paraText = line.text;
    let j = i + 1;
    while (j < lines.length) {
      const nextLine = lines[j];
      if (detectHeadingLevel(nextLine, bodyFontSize) > 0) break;
      if (matchListStart(nextLine.text)) break;
      if (nextLine.cells.length >= 2 && j + 1 < lines.length && lines[j + 1].cells.length >= 2) {
        break;
      }
      const gap = nextLine.y - lines[j - 1].y;
      const expectedStep = Math.max(bodyFontSize, lines[j - 1].fontSize) * 1.65;
      if (gap > expectedStep) break;

      paraText = joinWrappedLine(paraText, nextLine.text);
      j++;
    }

    const cleanPara = paraText.replace(/\s+/g, ' ').trim();
    if (cleanPara) {
      blocks.push({
        text: cleanPara,
        markdown: cleanPara,
        type: 'paragraph',
        isHeading: false,
        headingLevel: 0,
        isBoilerplate,
      });
    }
    i = j;
  }

  return blocks;
}

function matchListStart(text) {
  const t = text.trim();
  const bullet = t.match(/^[•▪◦‣●○■*-]\s+(.+)$/);
  if (bullet) {
    return { marker: '-', body: bullet[1].trim() };
  }
  const numbered = t.match(/^(\d{1,2})[.)]\s+(.+)$/);
  if (numbered) {
    return { marker: `${numbered[1]}.`, body: numbered[2].trim() };
  }
  return null;
}

function joinWrappedLine(prev, next) {
  const a = prev.trim();
  const b = next.trim();
  if (!a) return b;
  if (/[a-zA-Z]-$/.test(a) && /^[a-z]/.test(b)) {
    return a.slice(0, -1) + b;
  }
  return `${a} ${b}`;
}

export function isHeadingText(text) {
  const t = text.trim();
  if (!t || t.length > 110) return false;
  if (/^[•▪◦‣●○■*-]\s+/.test(t) || /^\d{1,2}[.)]\s+/.test(t)) return false;
  if (
    /^(?:CHAPTER|PART|BOOK|SECTION|APPENDIX)\s+(?:\d+|[IVXLCDM]+|ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE|TEN)\b/i.test(
      t
    )
  ) {
    return true;
  }
  if (/^(?:Introduction|Preface|Prologue|Epilogue|Conclusion|Afterword|Acknowledgments)$/i.test(t)) {
    return true;
  }
  if (/^#{1,4}\s+\S+/.test(t)) return true;
  if (/^\d{1,2}(?:\.\d{1,2})?\s+[A-Z][A-Za-z0-9\s:,'"-]{3,70}$/.test(t) && !/[.!?]$/.test(t)) {
    return true;
  }
  if (
    t.length >= 8 &&
    t.length <= 85 &&
    /^[A-Z0-9][A-Z0-9\s:,'"&—–-]+$/.test(t) &&
    t.split(/\s+/).length >= 2 &&
    !/^[A-Z]{1,2}\s+/.test(t) &&
    !/[.!?,;]$/.test(t)
  ) {
    return true;
  }
  return false;
}

function computeMedian(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}
