/**
 * Pure domain helpers for the physical/ebook reading tracker.
 * Kept free of React Native / SQLite imports so they can be unit tested directly.
 */

import type { Book, ReadingLogEntry, ReadingStats, ReadingStatus } from '../types/books';

/** Local calendar date key (`YYYY-MM-DD`), matching streakService. */
export function toLocalDateKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDays(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  date.setDate(date.getDate() + days);
  return toLocalDateKey(date);
}

/** Parse comma/semicolon-separated tags into clean lowercase unique tokens. */
export function parseTags(raw: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of raw.split(/[,;]/)) {
    const cleaned = part.trim().replace(/^#+/, '').toLowerCase();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    tags.push(cleaned);
  }
  return tags;
}

/** Compute clamped reading progress (0..1). Returns 0 when totalPages <= 0. */
export function computeProgress(currentPage: number, totalPages: number): number {
  if (totalPages <= 0) return 0;
  return Math.min(1, Math.max(0, currentPage / totalPages));
}

/** Automatically move status forward when reading progress changes. */
export function resolveStatusForPage(
  currentStatus: ReadingStatus | undefined,
  nextPage: number,
  totalPages: number,
): ReadingStatus {
  if (totalPages > 0 && nextPage >= totalPages) {
    return 'finished';
  }
  if (nextPage > 0 && (!currentStatus || currentStatus === 'want' || currentStatus === 'paused')) {
    return 'reading';
  }
  if (currentStatus === 'finished' && totalPages > 0 && nextPage < totalPages) {
    return 'reading';
  }
  return currentStatus ?? 'want';
}

/** Deterministic prefix + timestamp id for manually added physical books. */
export function createManualBookId(title: string, now: number = Date.now()): string {
  let hash = 5381;
  const seed = `${title.trim().toLowerCase()}:${now}`;
  for (let i = 0; i < seed.length; i += 1) {
    hash = ((hash << 5) + hash + seed.charCodeAt(i)) >>> 0;
  }
  return `manual:${hash.toString(16)}`;
}

/** Aggregate daily, 7-day, and lifetime reading stats across books and logs. */
export function computeReadingStats(
  books: Book[],
  logs: ReadingLogEntry[],
  todayKey: string = toLocalDateKey(),
): ReadingStats {
  const weekCutoff = addDays(todayKey, -6);
  let todayPages = 0;
  let weekPages = 0;
  let totalPages = 0;
  const activeDays = new Set<string>();

  for (const log of logs) {
    const pages = Math.max(0, log.pagesRead);
    totalPages += pages;
    if (log.date === todayKey) {
      todayPages += pages;
    }
    if (log.date >= weekCutoff && log.date <= todayKey && pages > 0) {
      weekPages += pages;
      activeDays.add(log.date);
    }
  }

  let booksReading = 0;
  let booksFinished = 0;
  for (const book of books) {
    const status = book.status ?? ((book.currentPage ?? 0) > 0 ? 'reading' : 'want');
    if (status === 'reading') booksReading += 1;
    else if (status === 'finished') booksFinished += 1;
  }

  return {
    todayPages,
    weekPages,
    totalPages,
    activeDaysLast7: activeDays.size,
    booksReading,
    booksFinished,
  };
}

/** Merge ebook file records with persisted tracker metadata (status/pages). */
export function mergeShelfBooks(
  libraryBooks: Book[],
  trackedBooks: Book[],
): Book[] {
  const trackedById = new Map<string, Book>();
  for (const tracked of trackedBooks) {
    trackedById.set(tracked.id, tracked);
  }

  const seen = new Set<string>();
  const merged: Book[] = [];

  for (const lib of libraryBooks) {
    seen.add(lib.id);
    const meta = trackedById.get(lib.id);
    if (meta) {
      merged.push({
        ...lib,
        pageCount: lib.pageCount || meta.pageCount,
        status: meta.status ?? lib.status ?? 'want',
        currentPage: meta.currentPage ?? lib.currentPage ?? 0,
        startedAt: meta.startedAt ?? lib.startedAt,
        finishedAt: meta.finishedAt ?? lib.finishedAt,
        updatedAt: meta.updatedAt ?? lib.updatedAt ?? lib.addedAt,
      });
    } else {
      merged.push({
        ...lib,
        status: lib.status ?? 'want',
        currentPage: lib.currentPage ?? 0,
        updatedAt: lib.updatedAt ?? lib.addedAt,
      });
    }
  }

  for (const tracked of trackedBooks) {
    if (seen.has(tracked.id)) continue;
    // Physical/manual books live solely in tracked_books.
    if (tracked.source === 'manual') {
      merged.push({
        ...tracked,
        status: tracked.status ?? 'want',
        currentPage: tracked.currentPage ?? 0,
        updatedAt: tracked.updatedAt ?? tracked.addedAt,
      });
    }
  }

  merged.sort((a, b) =>
    (b.updatedAt ?? b.addedAt).localeCompare(a.updatedAt ?? a.addedAt),
  );
  return merged;
}

/** Sanitize a free-form query into a safe FTS5 prefix MATCH expression. */
export function buildEntryFtsQuery(rawQuery: string): string {
  const tokens = rawQuery
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.replace(/["*:^(){}~-]/g, '').trim())
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `${t}*`).join(' AND ');
}
