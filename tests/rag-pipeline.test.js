import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chunkDocument,
  chunkDocumentHierarchical,
  chunkText,
} from '../src/services/chunker.service.js';
import { extractPdfPages } from '../src/services/pdf.service.js';

/**
 * Build a minimal valid multi-page PDF buffer with running headers and footers
 * so we can test real pdfjs-dist extraction without needing external binary fixtures.
 */
function createSamplePdfBuffer(pageContents) {
  const objects = [];
  const addObj = (body) => {
    const id = objects.length + 1;
    objects.push({ id, body });
    return id;
  };

  const fontId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pagesChildren = [];
  const pageEntries = [];

  for (let i = 0; i < pageContents.length; i++) {
    const streamLines = pageContents[i];
    const streamBody = streamLines
      .map(
        ({ text, x, y, size }) =>
          `BT /F1 ${size} Tf ${x} ${y} Td (${text.replace(/[()\\]/g, '\\$&')}) Tj ET`
      )
      .join('\n');

    const contentId = addObj(`<< /Length ${Buffer.byteLength(streamBody, 'utf8')} >>\nstream\n${streamBody}\nendstream`);
    pageEntries.push({ contentId });
  }

  const pagesId = objects.length + 1 + pageEntries.length;
  for (const entry of pageEntries) {
    const pid = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${entry.contentId} 0 R >>`
    );
    pagesChildren.push(`${pid} 0 R`);
  }

  const actualPagesId = addObj(`<< /Type /Pages /Kids [${pagesChildren.join(' ')}] /Count ${pagesChildren.length} >>`);
  assert.equal(actualPagesId, pagesId);
  const catalogId = addObj(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += `${obj.id} 0 obj\n${obj.body}\nendobj\n`;
  }

  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(pdf, 'utf8');
}

test('chunkDocument preserves sentence-aligned overlap and never slices mid-word', () => {
  const prose = Array.from({ length: 14 }, (_, i) => {
    return `Paragraph ${i + 1}: Dr. Elena Vance measured a 3.5% improvement in memory recall during study ${i + 1}. The participants used spaced retrieval rather than passive rereading, which reinforced long-term retention across chapters.`;
  }).join('\n\n');

  const chunks = chunkDocument({
    rawText: prose,
    title: 'Memory Craft',
    author: 'Elena Vance',
    chunkSize: 550,
    chunkOverlap: 140,
  });

  assert.ok(chunks.length >= 4, `expected multiple chunks, got ${chunks.length}`);
  for (const chunk of chunks) {
    assert.ok(chunk.content.length <= 700, 'chunk size bounded');
    assert.ok(chunk.contextualContent.startsWith('[Book: "Memory Craft" | Author: Elena Vance]'));
    // First character of chunk should be uppercase or digit (sentence boundary), not mid-word lowercase fragment
    assert.match(chunk.content[0], /[A-Z0-9"“]/, `chunk started mid-word: ${chunk.content.slice(0, 40)}`);
  }
});

test('chunkDocument flushes cleanly at chapter boundaries and tracks headings', () => {
  const text = `
CHAPTER 1: FIRST PRINCIPLES
${'First chapter sentences explain foundational concepts clearly. '.repeat(12)}

CHAPTER 2: PRACTICAL SYSTEMS
${'Second chapter focuses on operational reliability and monitoring. '.repeat(12)}
  `.trim();

  const chunks = chunkText(text, {
    title: 'Systems Guide',
    author: 'Ada Lovelace',
    chunkSize: 600,
    chunkOverlap: 120,
  });

  const ch1 = chunks.filter((c) => c.chapter === 'CHAPTER 1: FIRST PRINCIPLES');
  const ch2 = chunks.filter((c) => c.chapter === 'CHAPTER 2: PRACTICAL SYSTEMS');
  assert.ok(ch1.length >= 1);
  assert.ok(ch2.length >= 1);
  // Chapter 2 chunk should not contain trailing text from Chapter 1
  assert.ok(!ch2[0].content.includes('foundational concepts'));
});

test('extractPdfPages extracts per-page blocks, detects headings, and strips running headers/footers', async () => {
  const pages = Array.from({ length: 6 }, (_, i) => {
    const p = i + 1;
    return [
      { text: 'THE ARCHITECTURAL HANDBOOK', x: 72, y: 750, size: 9 },
      ...(p === 1 ? [{ text: 'CHAPTER 1: FOUNDATIONS', x: 72, y: 680, size: 18 }] : []),
      {
        text: `Page ${p} discusses structural resilience and how load-bear-`,
        x: 72,
        y: 620,
        size: 11,
      },
      {
        text: `ing walls distribute weight across foundations cleanly.`,
        x: 72,
        y: 604,
        size: 11,
      },
      { text: `${p}`, x: 300, y: 36, size: 9 },
    ];
  });

  const pdfBuffer = createSamplePdfBuffer(pages);
  const extracted = await extractPdfPages(pdfBuffer);

  assert.equal(extracted.totalPages, 6);
  const page1Text = extracted.pages[0].blocks.map((b) => b.text).join('\n');
  assert.ok(!page1Text.includes('THE ARCHITECTURAL HANDBOOK'), 'running header should be stripped');
  assert.ok(page1Text.includes('load-bearing walls') || page1Text.includes('loadbearing walls'));
  assert.ok(extracted.pages[0].blocks.some((b) => b.isHeading && b.text.includes('CHAPTER 1')));

  const chunks = chunkDocument({
    pages: extracted.pages,
    title: 'Architectural Handbook',
    author: 'M. Vitruvius',
    chunkSize: 800,
    chunkOverlap: 120,
  });

  assert.ok(chunks.length >= 1);
  assert.equal(chunks[0].pageStart, 1);
  assert.ok(chunks[0].pageEnd >= 1);
  assert.equal(chunks[0].chapter, 'CHAPTER 1: FOUNDATIONS');
});

test('extractPdfPages rejects non-PDF buffers cleanly', async () => {
  await assert.rejects(
    () => extractPdfPages(Buffer.from('not a pdf file')),
    (err) => err.statusCode === 400 && /Invalid PDF/.test(err.message)
  );
});

test('extractPdfPages reads two-column PDF pages in true column order', async () => {
  // Left column at x=50..250, right column at x=330..530, clear center gutter
  const leftLines = Array.from({ length: 8 }, (_, idx) => ({
    text: `LEFT_COL_${idx + 1} discusses foundational theory.`,
    x: 50,
    y: 680 - idx * 24,
    size: 11,
  }));
  const rightLines = Array.from({ length: 8 }, (_, idx) => ({
    text: `RIGHT_COL_${idx + 1} covers empirical results.`,
    x: 330,
    y: 680 - idx * 24,
    size: 11,
  }));

  const pdfBuffer = createSamplePdfBuffer([[...leftLines, ...rightLines]]);
  const extracted = await extractPdfPages(pdfBuffer);
  const fullText = extracted.pages[0].blocks.map((b) => b.text).join(' ');

  const lastLeftPos = fullText.indexOf('LEFT_COL_8');
  const firstRightPos = fullText.indexOf('RIGHT_COL_1');
  assert.ok(lastLeftPos !== -1 && firstRightPos !== -1);
  assert.ok(lastLeftPos < firstRightPos, 'expected entire left column before right column');
});

test('chunkDocumentHierarchical links crisp child chunks to coherent parent passages', () => {
  const text = `
CHAPTER 1: MARGINAL GAINS
${'British Cycling improved by one percent across hundreds of tiny details. '.repeat(24)}

CHAPTER 2: IDENTITY CHANGE
${'True behavior change is identity change reinforced by daily evidence. '.repeat(24)}
  `.trim();

  const { parents, children } = chunkDocumentHierarchical({
    rawText: text,
    title: 'Atomic Habits',
    author: 'James Clear',
    parentSize: 1200,
    childSize: 350,
    childOverlap: 70,
  });

  assert.ok(parents.length >= 2);
  assert.ok(children.length >= parents.length * 2);
  for (const child of children) {
    assert.ok(typeof child.parentIndex === 'number');
    const parent = parents.find((p) => p.index === child.parentIndex);
    assert.ok(parent, 'every child must map to an existing parent');
    assert.equal(child.chapter, parent.chapter);
  }
});

test('PDF-to-Markdown merges multi-line titles, formats lists, skips copyright/TOC, and avoids orphan headings', async () => {
  const copyrightPage = [
    { text: 'PENGUIN BOOKS', x: 72, y: 700, size: 12 },
    { text: 'LIBRARY OF CONGRESS CATALOGING-IN-PUBLICATION DATA', x: 72, y: 670, size: 11 },
    { text: 'Copyright © 2017 by Sample Author. All rights reserved. ISBN 978-0-14-313072-7.', x: 72, y: 640, size: 10 },
  ];
  const tocPage = [
    { text: 'CONTENTS', x: 72, y: 700, size: 14 },
    { text: '1. First Principle 11', x: 72, y: 660, size: 11 },
    { text: '2. Second Principle 25', x: 72, y: 640, size: 11 },
    { text: '3. Third Principle 40', x: 72, y: 620, size: 11 },
    { text: '4. Fourth Principle 55', x: 72, y: 600, size: 11 },
    { text: '5. Fifth Principle 70', x: 72, y: 580, size: 11 },
  ];
  const contentPages = Array.from({ length: 4 }, (_, i) => [
    ...(i === 0
      ? [
          { text: 'I', x: 72, y: 700, size: 22 },
          { text: 'IKIGAI', x: 72, y: 676, size: 20 },
          { text: 'The art of staying young', x: 72, y: 656, size: 15 },
        ]
      : []),
    { text: `* Rule ${i + 1}: Stay active and curious every day without retiring from purpose.`, x: 72, y: 600, size: 11 },
    { text: `Page ${i + 3} explains how longevity emerges from daily movement, community ties, and calm focus.`, x: 72, y: 560, size: 11 },
  ]);

  const pdfBuffer = createSamplePdfBuffer([copyrightPage, tocPage, ...contentPages]);
  const extracted = await extractPdfPages(pdfBuffer);

  assert.ok(extracted.boilerplatePagesSkipped >= 2, 'expected copyright & TOC pages skipped');
  assert.ok(extracted.markdown.includes('# I. IKIGAI — The art of staying young'));
  assert.ok(extracted.markdown.includes('- Rule 1: Stay active'));

  const { parents, children } = chunkDocumentHierarchical({
    pages: extracted.pages,
    title: 'Ikigai Test',
    author: 'Test Author',
    parentSize: 1200,
    childSize: 320,
    childOverlap: 60,
  });

  assert.ok(parents.length >= 1);
  assert.ok(children.length >= 1);
  // Ensure copyright boilerplate wasn't indexed and no child chunk is an orphan heading
  for (const c of children) {
    assert.ok(!c.content.includes('LIBRARY OF CONGRESS'));
    assert.ok(c.content.length > 50, `chunk too small / orphan heading: ${c.content}`);
  }
  assert.ok(children[0].chapter.includes('I. IKIGAI'));
});
