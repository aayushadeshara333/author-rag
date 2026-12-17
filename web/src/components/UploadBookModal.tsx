'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  FileText,
  Loader2,
  RefreshCw,
  Upload,
  X,
} from 'lucide-react';
import { ApiError, inspectPdfFile, uploadBookFile } from '@/lib/api';
import type { PdfInspection } from '@/types/rag';

interface UploadBookModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (result: {
    bookId: string;
    title: string;
    author: string;
    chunksCreated: number;
    totalPages: number | null;
  }) => void;
}

function formatTitleFromFilename(filename: string): string {
  return filename
    .replace(/\.(pdf|txt|md)$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function UploadBookModal({ isOpen, onClose, onSuccess }: UploadBookModalProps) {
  const headingId = useId();
  const titleInputId = useId();
  const authorInputId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const inspectAbortRef = useRef<AbortController | null>(null);

  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [replaceExisting, setReplaceExisting] = useState(false);

  const [isDragging, setIsDragging] = useState(false);
  const [isInspecting, setIsInspecting] = useState(false);
  const [inspection, setInspection] = useState<PdfInspection | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(null);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitStage, setSubmitStage] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<{
    chunksEmbedded: number;
    totalChunks: number;
  } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{
    file?: string;
    title?: string;
    author?: string;
  }>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [duplicateBook, setDuplicateBook] = useState<{
    id: string;
    title: string;
    author: string;
  } | null>(null);

  // Reset form when modal opens and abort stale inspections on close
  useEffect(() => {
    if (isOpen) {
      setFile(null);
      setTitle('');
      setAuthor('');
      setReplaceExisting(false);
      setInspection(null);
      setInspectError(null);
      setFieldErrors({});
      setServerError(null);
      setDuplicateBook(null);
      setSubmitStage(null);
      setUploadProgress(null);
    } else {
      inspectAbortRef.current?.abort();
    }
  }, [isOpen]);

  // Escape key handler
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSubmitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, isSubmitting, onClose]);

  if (!isOpen) return null;

  const handleSelectedFile = async (selected: File) => {
    const lower = selected.name.toLowerCase();
    const isPdf = selected.type === 'application/pdf' || lower.endsWith('.pdf');
    const isText =
      selected.type === 'text/plain' ||
      selected.type === 'text/markdown' ||
      lower.endsWith('.txt') ||
      lower.endsWith('.md');

    if (!isPdf && !isText) {
      setFieldErrors((prev) => ({
        ...prev,
        file: 'Unsupported format. Please select a .pdf, .txt, or .md file.',
      }));
      return;
    }

    setFile(selected);
    setFieldErrors((prev) => ({ ...prev, file: undefined }));
    setServerError(null);
    setDuplicateBook(null);
    setInspection(null);
    setInspectError(null);

    // Prefill book title from filename if blank
    if (!title.trim()) {
      setTitle(formatTitleFromFilename(selected.name));
    }

    if (isPdf) {
      inspectAbortRef.current?.abort();
      const controller = new AbortController();
      inspectAbortRef.current = controller;
      setIsInspecting(true);
      try {
        const info = await inspectPdfFile(selected, controller.signal);
        setInspection(info);
        if (info.suggestedTitle && (!title.trim() || title === formatTitleFromFilename(selected.name))) {
          setTitle(info.suggestedTitle);
        }
        if (info.suggestedAuthor && !author.trim()) {
          setAuthor(info.suggestedAuthor);
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        const message = err instanceof Error ? err.message : 'Could not inspect PDF.';
        setInspectError(message);
      } finally {
        if (inspectAbortRef.current === controller) {
          setIsInspecting(false);
        }
      }
    }

    // Move focus to Book Title input for effortless confirmation/editing
    setTimeout(() => titleInputRef.current?.focus(), 40);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const dropped = e.dataTransfer.files?.[0];
    if (dropped) void handleSelectedFile(dropped);
  };

  const validateForm = () => {
    const nextErrors: { file?: string; title?: string; author?: string } = {};
    if (!file) {
      nextErrors.file = 'Please choose a PDF or text book file to index.';
    }
    if (!title.trim()) {
      nextErrors.title = 'Please enter a title for this book.';
    }
    if (!author.trim()) {
      nextErrors.author = 'Please enter the author name.';
    }
    setFieldErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const runUpload = async (forceReplace = replaceExisting) => {
    if (!validateForm() || !file) return;

    setIsSubmitting(true);
    setServerError(null);
    setDuplicateBook(null);
    setUploadProgress(null);
    setSubmitStage('Uploading PDF and extracting chapters...');

    try {
      const result = await uploadBookFile({
        file,
        title,
        author,
        replaceExisting: forceReplace,
        onProgress: ({ chunksEmbedded, totalChunks, stage }) => {
          setSubmitStage(stage);
          setUploadProgress({ chunksEmbedded, totalChunks });
        },
      });

      setSubmitStage(`Indexed ${result.chunksCreated} precision chunks.`);
      onSuccess({
        bookId: result.bookId,
        title: result.title,
        author: result.author,
        chunksCreated: result.chunksCreated,
        totalPages: result.totalPages,
      });
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.existingBook) {
        setDuplicateBook(err.existingBook);
        setServerError(err.message);
      } else {
        setServerError(err instanceof Error ? err.message : 'Failed to upload and index book.');
      }
    } finally {
      setIsSubmitting(false);
      setSubmitStage(null);
      setUploadProgress(null);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runUpload(replaceExisting);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#091814]/65 p-0 sm:items-center sm:p-4"
      onClick={() => {
        if (!isSubmitting) onClose();
      }}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        className="flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl border border-[#C5D2CC] bg-white shadow-[0_24px_48px_rgba(16,38,32,0.28)] sm:max-h-[88dvh] sm:rounded-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-[#DCE4E0] px-4 py-3.5 sm:px-6 sm:py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#E0F0E9] text-[#146B4F]">
              <BookOpen className="h-4 w-4" strokeWidth={2} />
            </span>
            <div>
              <h2 id={headingId} className="text-base font-semibold text-[#111C18]">
                Upload & Name Book PDF
              </h2>
              <p className="text-xs text-[#435951]">
                Structure-aware chunking with page & chapter citations
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="Close upload modal"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#435951] transition-colors hover:bg-[#EAEFEE] hover:text-[#111C18] disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Modal Form */}
        <form
          onSubmit={handleSubmit}
          className="flex-1 space-y-4 overflow-y-auto px-4 py-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:space-y-5 sm:px-6 sm:py-5"
          noValidate
        >
          {/* File Dropzone */}
          <div>
            <label className="mb-1.5 block text-sm font-medium text-[#111C18]">
              Book File <span className="text-[#9E1F25]">*</span>
            </label>
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.txt,.md,application/pdf,text/plain,text/markdown"
              className="sr-only"
              onChange={(e) => {
                const chosen = e.target.files?.[0];
                if (chosen) void handleSelectedFile(chosen);
              }}
            />

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              onClick={() => !isSubmitting && fileInputRef.current?.click()}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && !isSubmitting) {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              role="button"
              tabIndex={0}
              aria-label="Select or drop a PDF book file"
              className={`cursor-pointer rounded-xl border border-dashed px-4 py-5 text-center transition-colors ${
                isDragging
                  ? 'border-[#146B4F] bg-[#E0F0E9]/60'
                  : fieldErrors.file
                    ? 'border-[#9E1F25] bg-[#FDF0F1]'
                    : file
                      ? 'border-[#146B4F] bg-[#F6F8F7]'
                      : 'border-[#B6C7C0] bg-[#FAFBFB] hover:border-[#146B4F] hover:bg-[#F2F7F4]'
              }`}
            >
              {!file ? (
                <div className="flex flex-col items-center gap-2">
                  <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[#E0F0E9] text-[#146B4F]">
                    <Upload className="h-5 w-5" strokeWidth={1.85} />
                  </span>
                  <p className="text-sm font-medium text-[#111C18]">
                    Drop a PDF here, or <span className="text-[#146B4F] underline underline-offset-4">browse files</span>
                  </p>
                  <p className="text-xs text-[#5C726A]">
                    Supports selectable-text PDF, TXT, or Markdown up to 50 MB
                  </p>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-3 text-left">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#E0F0E9] text-[#146B4F]">
                      <FileText className="h-5 w-5" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-[#111C18]">{file.name}</p>
                      <div className="font-tabular mt-0.5 flex flex-wrap items-center gap-2 text-xs text-[#435951]">
                        <span>{formatBytes(file.size)}</span>
                        {isInspecting && (
                          <span className="inline-flex items-center gap-1 text-[#146B4F]">
                            <Loader2 className="h-3 w-3 animate-spin" /> Inspecting PDF...
                          </span>
                        )}
                        {inspection && (
                          <span className="inline-flex items-center gap-1 text-[#0F543D]">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            {inspection.totalPages} pages ·{' '}
                            {inspection.extractedChars.toLocaleString()} chars
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={(e) => {
                      e.stopPropagation();
                      fileInputRef.current?.click();
                    }}
                    className="shrink-0 rounded-md border border-[#C5D2CC] bg-white px-2.5 py-1 text-xs font-medium text-[#111C18] hover:bg-[#EAEFEE]"
                  >
                    Change
                  </button>
                </div>
              )}
            </div>

            {fieldErrors.file && (
              <p className="mt-1.5 text-xs font-medium text-[#9E1F25]">{fieldErrors.file}</p>
            )}
            {inspectError && (
              <p className="mt-1.5 rounded-lg border border-[#F2BFC2] bg-[#FDF0F1] px-3 py-2 text-xs text-[#9E1F25]">
                {inspectError}
              </p>
            )}
          </div>

          {/* Book Title */}
          <div>
            <label htmlFor={titleInputId} className="mb-1.5 block text-sm font-medium text-[#111C18]">
              Book Title <span className="text-[#9E1F25]">*</span>
            </label>
            <input
              id={titleInputId}
              ref={titleInputRef}
              type="text"
              value={title}
              disabled={isSubmitting}
              onChange={(e) => {
                setTitle(e.target.value);
                if (fieldErrors.title) setFieldErrors((p) => ({ ...p, title: undefined }));
              }}
              placeholder="e.g., Designing Data-Intensive Applications"
              className={`w-full rounded-lg border bg-white px-3.5 py-2.5 text-base text-[#111C18] placeholder-[#6E857C] transition-colors sm:text-sm ${
                fieldErrors.title
                  ? 'border-[#9E1F25]'
                  : 'border-[#C5D2CC] focus:border-[#146B4F] focus:outline-none'
              }`}
            />
            {fieldErrors.title && (
              <p className="mt-1 text-xs font-medium text-[#9E1F25]">{fieldErrors.title}</p>
            )}
          </div>

          {/* Author Name */}
          <div>
            <label htmlFor={authorInputId} className="mb-1.5 block text-sm font-medium text-[#111C18]">
              Author Name <span className="text-[#9E1F25]">*</span>
            </label>
            <input
              id={authorInputId}
              type="text"
              value={author}
              disabled={isSubmitting}
              onChange={(e) => {
                setAuthor(e.target.value);
                if (fieldErrors.author) setFieldErrors((p) => ({ ...p, author: undefined }));
              }}
              placeholder="e.g., Martin Kleppmann"
              className={`w-full rounded-lg border bg-white px-3.5 py-2.5 text-base text-[#111C18] placeholder-[#6E857C] transition-colors sm:text-sm ${
                fieldErrors.author
                  ? 'border-[#9E1F25]'
                  : 'border-[#C5D2CC] focus:border-[#146B4F] focus:outline-none'
              }`}
            />
            {fieldErrors.author && (
              <p className="mt-1 text-xs font-medium text-[#9E1F25]">{fieldErrors.author}</p>
            )}
          </div>

          {/* Replace existing checkbox */}
          <label className="flex cursor-pointer items-center gap-2.5 text-xs text-[#435951]">
            <input
              type="checkbox"
              checked={replaceExisting}
              disabled={isSubmitting}
              onChange={(e) => setReplaceExisting(e.target.checked)}
              className="h-4 w-4 rounded border-[#C5D2CC] accent-[#146B4F]"
            />
            <span>Replace and re-index if an identical file already exists in the library</span>
          </label>

          {/* Progress or Server Error */}
          {submitStage && (
            <div className="space-y-2 rounded-lg border border-[#BCE0D2] bg-[#E0F0E9] px-3.5 py-2.5 text-xs font-medium text-[#0F543D]">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2">
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                  <span>{submitStage}</span>
                </span>
                {uploadProgress && uploadProgress.totalChunks > 0 && (
                  <span className="font-tabular font-semibold">
                    {Math.round(
                      (uploadProgress.chunksEmbedded / uploadProgress.totalChunks) * 100
                    )}
                    %
                  </span>
                )}
              </div>
              {uploadProgress && uploadProgress.totalChunks > 0 && (
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#BCE0D2]">
                  <div
                    className="h-full rounded-full bg-[#146B4F] transition-all duration-300"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round(
                          (uploadProgress.chunksEmbedded / uploadProgress.totalChunks) * 100
                        )
                      )}%`,
                    }}
                  />
                </div>
              )}
            </div>
          )}

          {serverError && (
            <div className="space-y-2 rounded-lg border border-[#F2BFC2] bg-[#FDF0F1] px-3.5 py-3 text-xs text-[#9E1F25]">
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{serverError}</span>
              </div>
              {duplicateBook && (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => void runUpload(true)}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#9E1F25] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#7E181D]"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Replace & Re-index &ldquo;{duplicateBook.title}&rdquo;
                </button>
              )}
            </div>
          )}

          {/* Actions */}
          <div className="flex flex-col-reverse gap-2.5 border-t border-[#DCE4E0] pt-4 sm:flex-row sm:items-center sm:justify-end">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onClose}
              className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg border border-[#C5D2CC] bg-white px-4 py-2 text-sm font-medium text-[#111C18] hover:bg-[#EAEFEE] disabled:opacity-50 sm:min-h-0 sm:w-auto"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting || isInspecting || Boolean(inspectError)}
              className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-[#146B4F] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#0F5740] disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-0 sm:w-auto"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Indexing Book...
                </>
              ) : (
                <>
                  <Upload className="h-4 w-4" />
                  Index Book
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
