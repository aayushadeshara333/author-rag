'use client';

import React, { useState } from 'react';
import { BookMarked, Layers, Plus, Trash2, X } from 'lucide-react';
import type { Book } from '@/types/rag';

interface LibraryRailProps {
  books: Book[];
  selectedBookId: string | null;
  isLoading: boolean;
  onSelectBook: (bookId: string | null) => void;
  onOpenUpload: () => void;
  onDeleteBook: (bookId: string) => Promise<void>;
  onCloseMobile?: () => void;
}

export function LibraryRail({
  books,
  selectedBookId,
  isLoading,
  onSelectBook,
  onOpenUpload,
  onDeleteBook,
  onCloseMobile,
}: LibraryRailProps) {
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const handleConfirmDelete = async (bookId: string) => {
    setDeletingId(bookId);
    try {
      await onDeleteBook(bookId);
      setConfirmDeleteId(null);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <aside className="flex h-full w-[min(86vw,300px)] shrink-0 flex-col border-r border-[#21493E] bg-[#102620] text-[#F2F7F4] lg:w-[272px]">
      {/* Brand Header */}
      <div className="flex items-center justify-between px-4 pt-4 pb-3 sm:px-5 sm:pt-5 sm:pb-4">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#1D4339] text-[#7BE0B8]">
            <BookMarked className="h-4 w-4" strokeWidth={2} />
          </span>
          <span className="text-lg font-bold tracking-[-0.02em] text-[#F2F7F4]">AuthorGPT</span>
        </div>
        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close library sidebar"
            className="inline-flex h-9 w-9 items-center justify-center rounded-md text-[#A4C0B5] hover:bg-[#1D4339] hover:text-white lg:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Primary CTA: Upload PDF Modal */}
      <div className="px-4 pb-4">
        <button
          type="button"
          onClick={onOpenUpload}
          className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-[#18805E] px-4 py-2.5 text-sm font-semibold text-white shadow-[0_2px_8px_rgba(0,0,0,0.2)] transition-colors hover:bg-[#1C946D]"
        >
          <Plus className="h-4 w-4" strokeWidth={2.2} />
          Upload Book PDF
        </button>
      </div>

      {/* Library Scope Selector */}
      <div className="flex items-center justify-between px-5 pb-2">
        <span className="text-xs font-semibold text-[#A4C0B5]">Indexed Library</span>
        <span className="font-tabular text-xs text-[#A4C0B5]">{books.length}</span>
      </div>

      <div className="flex-1 space-y-1.5 overflow-y-auto px-3 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
        <button
          type="button"
          onClick={() => {
            onSelectBook(null);
            onCloseMobile?.();
          }}
          className={`flex w-full items-center justify-between rounded-lg border px-3 py-2.5 text-left transition-colors ${
            selectedBookId === null
              ? 'border-[#33745E] bg-[#1D4339] text-white'
              : 'border-transparent bg-transparent text-[#D6E6DF] hover:bg-[#17352D]'
          }`}
        >
          <span className="flex items-center gap-2 text-sm font-medium">
            <Layers className="h-4 w-4 text-[#8AD9B8]" />
            All Indexed Books
          </span>
          <span className="font-tabular text-xs text-[#A4C0B5]">
            {books.reduce((sum, b) => sum + (b.totalChunks || 0), 0)}
          </span>
        </button>

        {isLoading ? (
          <div className="space-y-2 pt-2">
            {[1, 2].map((n) => (
              <div
                key={n}
                className="h-16 animate-pulse rounded-lg bg-[#17352D]"
                aria-hidden="true"
              />
            ))}
          </div>
        ) : books.length === 0 ? (
          <div className="mt-4 rounded-lg border border-[#21493E] bg-[#142F28] p-3.5 text-xs leading-relaxed text-[#B3CEC4]">
            No books indexed yet. Upload a PDF to start asking grounded questions.
          </div>
        ) : (
          <div className="space-y-1.5 pt-1">
            {books.map((book) => {
              const isSelected = selectedBookId === book.id;
              const isConfirming = confirmDeleteId === book.id;

              return (
                <div
                  key={book.id}
                  className={`group rounded-lg border transition-colors ${
                    isSelected
                      ? 'border-[#33745E] bg-[#1D4339]'
                      : 'border-transparent bg-[#153129]/60 hover:bg-[#17352D]'
                  }`}
                >
                  <div className="flex items-start gap-2 p-3">
                    <button
                      type="button"
                      onClick={() => {
                        onSelectBook(book.id);
                        onCloseMobile?.();
                      }}
                      className="min-w-0 flex-1 text-left"
                    >
                      <p className="font-book truncate text-[15px] font-semibold leading-snug text-[#F2F7F4]">
                        {book.title}
                      </p>
                      <p className="mt-0.5 truncate text-xs text-[#B3CEC4]">{book.author}</p>
                      <div className="font-tabular mt-2 flex items-center gap-2 text-[11px] text-[#A4C0B5]">
                        <span className="rounded bg-[#102620] px-1.5 py-0.5 uppercase">
                          {book.sourceType || 'txt'}
                        </span>
                        {book.totalPages ? <span>{book.totalPages}p</span> : null}
                        <span>{book.totalChunks} chunks</span>
                        {book.status === 'processing' && (
                          <span className="rounded bg-[#18805E]/30 px-1.5 py-0.5 text-[#7BE0B8]">
                            Indexing
                          </span>
                        )}
                        {book.status === 'failed' && (
                          <span className="rounded bg-[#9E1F25]/40 px-1.5 py-0.5 text-[#F4C4C6]">
                            Failed
                          </span>
                        )}
                      </div>
                    </button>

                    {!isConfirming && (
                      <button
                        type="button"
                        aria-label={`Delete ${book.title}`}
                        onClick={() => setConfirmDeleteId(book.id)}
                        className="rounded p-2 text-[#89A99D] opacity-75 transition-opacity hover:bg-[#102620] hover:text-[#F49A9E] focus:opacity-100 lg:p-1 lg:opacity-0 lg:group-hover:opacity-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  {isConfirming && (
                    <div className="flex items-center justify-between border-t border-[#265245] px-3 py-2 text-xs">
                      <span className="text-[#F4C4C6]">Remove book?</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={deletingId === book.id}
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded px-2 py-0.5 text-[#B3CEC4] hover:bg-[#102620]"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={deletingId === book.id}
                          onClick={() => void handleConfirmDelete(book.id)}
                          className="rounded bg-[#9E1F25] px-2 py-0.5 font-medium text-white hover:bg-[#B8292F] disabled:opacity-50"
                        >
                          {deletingId === book.id ? 'Removing...' : 'Delete'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
