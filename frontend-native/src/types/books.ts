/**
 * Shared BOOKS types. Single source of truth for the reading subsystem.
 */

export type BookSource = 'gutenberg' | 'local' | 'manual';
export type BookFormat = 'epub' | 'txt' | 'physical';
export type ReadingStatus = 'want' | 'reading' | 'paused' | 'finished';
export type BookEntryKind = 'note' | 'quote' | 'thought' | 'word' | 'custom';

export interface Book {
  id: string; // 'gutenberg:1342' | 'local:<hash>' | 'manual:<id>'
  title: string;
  author: string;
  source: BookSource;
  format: BookFormat;
  language?: string;
  coverUrl?: string;
  fileUri: string; // empty string for physical/manual books
  sizeBytes: number;
  pageCount: number; // total pages (0 when unknown)
  addedAt: string;
  status?: ReadingStatus;
  currentPage?: number; // 0..pageCount (1-based display for pages read)
  startedAt?: string;
  finishedAt?: string;
  updatedAt?: string;
}

export interface BookEntry {
  id: string;
  bookId: string;
  pageNumber?: number; // optional 1-based page number
  chapterTitle?: string;
  kind: BookEntryKind;
  title?: string;
  body: string; // free-form text ("anything you like")
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ReadingLogEntry {
  id: string;
  bookId: string;
  date: string; // YYYY-MM-DD local date
  fromPage: number;
  toPage: number;
  pagesRead: number;
  note?: string;
  createdAt: string;
}

export interface ReadingStats {
  todayPages: number;
  weekPages: number;
  totalPages: number;
  activeDaysLast7: number;
  booksReading: number;
  booksFinished: number;
}

export interface Chapter {
  index: number;
  title: string;
  startPage: number;
  pageCount: number;
}

export interface BookPage {
  bookId: string;
  index: number;
  chapterIndex: number;
  chapterTitle?: string;
  text: string;
  wordCount: number;
}

export interface ReadingPosition {
  bookId: string;
  pageIndex: number;
  progress: number; // 0..1
  updatedAt: string;
}

export interface Bookmark {
  id: string;
  bookId: string;
  pageIndex: number;
  chapterTitle?: string;
  excerpt: string;
  note?: string;
  createdAt: string;
}

export interface PageWord {
  word: string;
  pageIndex: number;
  chapterIndex: number;
  count: number;
}

export interface WordHit {
  word: string;
  pageIndexes: number[];
}
