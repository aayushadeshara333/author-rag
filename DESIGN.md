---
name: AuthorGPT — Emerald Reference Desk
description: Grounded book research workbench pairing a deep emerald library rail with a mineral-white reading canvas and interactive citation verification.
colors:
  primary: "#146B4F"
  primary-hover: "#0F5740"
  primary-soft: "#E0F0E9"
  primary-ink: "#0F543D"
  rail-bg: "#102620"
  rail-surface: "#17352D"
  rail-active: "#1D4339"
  rail-border: "#21493E"
  rail-ink: "#F2F7F4"
  rail-ink-muted: "#A4C0B5"
  canvas-bg: "#F6F8F7"
  surface-bg: "#FFFFFF"
  surface-subtle: "#FAFBFB"
  inspector-bg: "#EAEFEE"
  ink-primary: "#111C18"
  ink-secondary: "#435951"
  ink-muted: "#5C726A"
  border-subtle: "#DCE4E0"
  border-strong: "#C5D2CC"
  state-error-bg: "#FDF0F1"
  state-error-ink: "#9E1F25"
typography:
  headline:
    fontFamily: "Hanken Grotesk, system-ui, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 700
    lineHeight: 1.35
    letterSpacing: "-0.02em"
  body:
    fontFamily: "Hanken Grotesk, system-ui, sans-serif"
    fontSize: "0.96875rem"
    fontWeight: 400
    lineHeight: 1.7
    letterSpacing: "normal"
  excerpt:
    fontFamily: "Literata, Georgia, serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.65
    letterSpacing: "normal"
  tabular:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: "normal"
rounded:
  sm: "6px"
  md: "8px"
  lg: "12px"
  xl: "16px"
spacing:
  sm: "8px"
  md: "16px"
  lg: "24px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.surface-bg}"
    rounded: "{rounded.md}"
    padding: "8px 16px"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
  citation-pill:
    backgroundColor: "{colors.primary-soft}"
    textColor: "{colors.primary-ink}"
    rounded: "{rounded.sm}"
    padding: "2px 6px"
---

# Design System: AuthorGPT — Emerald Reference Desk

## Overview

**Creative North Star: "The Emerald Reference Desk"**

AuthorGPT is designed for long-form reading comprehension and strict citation verification. Rather than wrapping answers in a generic neutral chat stream, the workspace separates three cognitive jobs into distinct tonal zones: a committed deep emerald library rail (`#102620`) that anchors book selection and PDF ingestion, a mineral-white central Q&A canvas (`#F6F8F7`) constrained to a comfortable reading measure, and a muted sage-tint Source Inspector (`#EAEFEE`) dedicated to proving every claim against book excerpts.

**Key Characteristics:**
- High-contrast tonal separation between library navigation, active Q&A, and source proof.
- Optical book serif (`Literata`) reserved strictly for book titles and quoted excerpts.
- Tabular monospaced figures (`JetBrains Mono`) reserved strictly for page numbers, chunk indices, and retrieval scores.

## Colors

The palette pairs deep archival emerald surfaces with cool mineral reading whites so extended study stays crisp and low-glare.

### Primary
- **Bankers Emerald** (`#146B4F`): Primary actions (`Ask Book`, `Index Book`), active citation pin highlights, and focus rings.
- **Deep Emerald Hover** (`#0F5740`): Hover/pressed state for primary buttons and active context-expansion links.
- **Mint Proof Wash** (`#E0F0E9`): Inline citation pill fills, active upload dropzone tint, and text selection highlight.

### Neutral
- **Reading Room Emerald** (`#102620`): Full-height left library rail background and user question bubbles.
- **Mineral Paper** (`#F6F8F7`): Central workspace canvas.
- **Sage Inspector** (`#EAEFEE`): Right-hand Source Inspector surface.
- **Pure Sheet** (`#FFFFFF`): Answer cards, source excerpt cards, modal surface, and composer field.
- **Ink Slate** (`#111C18`) / **Muted Sage Ink** (`#435951`): Primary and secondary body text.

**The Scoped Voice Rule.** Tinted neutrals replace raw gray (`#102620`, `#EAEFEE`, `#DCE4E0`) so borders, scrollbars, and secondary labels stay harmonious with emerald actions.

## Typography

**Display & UI Font:** Hanken Grotesk (with `system-ui, sans-serif` fallback)
**Book & Excerpt Font:** Literata (with `Georgia, serif` fallback)
**Tabular Data Font:** JetBrains Mono (with `ui-monospace, monospace` fallback)

**Character:** Workhorse grotesque clarity for UI controls and synthesized answers, paired with a book-native optical serif exclusively for source titles and verbatim excerpts.

### Hierarchy
- **Title** (`600`, `16px–18px`, `1.35`): Workspace header and modal heading.
- **Body** (`400`, `15.5px`, `1.7`, max `68ch`): Grounded LLM answer paragraphs.
- **Excerpt Quote** (`400`, `14px`, `1.65`): Quoted passages inside the Source Inspector and expanded context blocks.
- **Tabular Meta** (`500`, `11px–12px`): Page badges (`p. 38`), chunk counts, rerank scores (`9.4/10`), and latency timings.

## Layout

Desktop (`1440×900` and `xl` breakpoints) renders a fixed-viewport three-pane workbench: `272px` emerald library rail, flexible center Q&A thread capped at `68ch` reading measure, and `380px` right Source Inspector. Below `xl`, the Source Inspector collapses into a slide-over drawer; below `lg`, the Library Rail collapses into a left slide-over drawer with topbar toggles.

## Elevation & Depth

Surfaces rely primarily on hairline borders (`1px solid #DCE4E0`) and background tonal steps rather than heavy drop shadows. Soft ambient shadows appear only on floating overlays (`0 24px 48px rgba(16, 38, 32, 0.28)` on the Upload PDF Modal and `0 14px 32px rgba(16, 38, 32, 0.14)` on the Retrieval popover).

## Shapes

Controls use crisp `8px` (`rounded-lg`) corners for buttons and inputs, `12px–16px` (`rounded-xl`/`rounded-2xl`) for cards and dialogs, and compact `4px–6px` badges for inline citation pills.

## Components

### Buttons
- **Shape:** Gently rounded (`8px`).
- **Primary:** Bankers Emerald (`#146B4F`) with white text (`8px 16px` padding); rail CTA uses `#18805E` against the `#102620` rail for crisp contrast.
- **Hover / Focus:** Shifts to `#0F5740` with a `2px` `#146B4F` focus-visible ring.

### Cards / Containers
- **Corner Style:** `12px` (`rounded-xl`) for excerpt cards and modal dialogs; `16px` (`rounded-2xl`) for answer cards.
- **Border:** `1px solid #DCE4E0` on answers, `#D1DDD7` on excerpts (`#146B4F` ring when pinned).

### Inputs / Fields
- **Style:** White surface (`#FFFFFF`), `1px solid #C5D2CC`, `8px` radius, `#6E857C` placeholders.
- **Focus:** Emerald border shift (`#146B4F`) and emerald caret.

### Signature Component: Citation Pinning & Context Expansion
Clicking any inline `[Excerpt N · p. X]` pill highlights and scrolls to that card in the Source Inspector, dims unselected cards (`opacity: 0.6`), and exposes `+ Expand context` to fetch and render adjacent preceding/following book chunks inline.

## Do's and Don'ts

### Do:
- **Do** preserve `Literata` strictly for book titles, quoted passages, and expanded context chunks.
- **Do** use `JetBrains Mono` with `tabular-nums` for page ranges, chunk indices, and retrieval scores.
- **Do** validate PDF selection, Book Title, and Author Name inline inside the Upload Book Modal before indexing.

### Don't:
- **Don't** add eyebrow/kicker labels above section or modal headings.
- **Don't** replace Lucide SVG icons with emoji or raw Unicode glyphs.
- **Don't** introduce neutral gray surfaces that fight the emerald-tinted neutral scale.
