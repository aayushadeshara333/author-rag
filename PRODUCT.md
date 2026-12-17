# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Next.js frontend (in `web/` or `frontend/`) connected to the Express + PostgreSQL/pgvector + Mistral AI RAG backend.

## Users

Personal researcher, reader, or learner working with a private library of books and long-form PDFs — uploading documents, naming/organizing books, and asking natural-language questions that require exact, citation-backed answers from the book text.

## Product Purpose

AuthorGPT indexes uploaded PDFs and text books into a high-precision retrieval pipeline and answers natural questions strictly from the source book context — surfacing exact page/chapter citations and grounded excerpts without hallucination.

## Positioning

Strict source-grounded book Q&A powered by precision structure-aware chunking, hybrid dense + lexical retrieval with reranking and neighbor context expansion, and verifiable excerpt/page citations — built so natural questions never miss relevant passages or fabricate outside knowledge.

## Operating Context

- Local-first workspace running an Express API server (`PORT=3000`) backed by PostgreSQL 17 with `pgvector` and Mistral AI (`mistral-embed`, `mistral-large-latest`), paired with a Next.js web application.
- Primary workflows:
  1. Upload a PDF via a dedicated modal form (file drop/picker, book title, author name, optional metadata) with clear ingestion progress and validation.
  2. Browse and manage the indexed book library (including existing seeded books such as *Atomic Habits* and *The Principles of Thoughtful Engineering*, plus newly uploaded PDFs).
  3. Ask natural questions scoped to a specific book or across the library, inspect grounded answers, and verify cited excerpts with page numbers, chapter/section breadcrumbs, and relevance scores.

## Capabilities and Constraints

- Existing seeded books in PostgreSQL (`books` and `chunks` tables) must remain accessible after schema/pipeline upgrades (and existing `.txt` source books can also be re-indexed/backfilled with full-text search vectors if needed).
- PDF ingestion must handle multi-page books cleanly (stripping headers/footers, fixing hyphenated line breaks, preserving page numbers and chapter/section structure).
- Retrieval and answer generation must prioritize precision and faithfulness over ungrounded helpfulness, with clear refusal when the book context does not cover a question.

## Evidence on Hand

- Existing backend codebase (`src/`) with Express, Drizzle ORM, `pgvector` HNSW index, Mistral embeddings/chat, and two seeded books in Postgres (`sample-book.txt`, `atomic-habits.txt`).
- No existing frontend UI prior to this build.

## Product Principles

- Grounded precision over guesswork: every claim in an answer traces back to retrieved book excerpts with page/section attribution.
- Structure-respecting ingestion: chunking preserves sentences, paragraphs, chapters, and page boundaries rather than arbitrary character slices.
- Calm, focused study workspace: uploading, switching books, asking questions, and inspecting source excerpts should stay effortless and legible during deep reading sessions.
