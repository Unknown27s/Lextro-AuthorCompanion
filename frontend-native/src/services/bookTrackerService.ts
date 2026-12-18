/**
 * Book Tracker Service — offline-first physical book tracking, page logs, and
 * free-form entries ("anything you like") stored in a dedicated `lextro_user.db`
 * SQLite database so rebuilding the bundled dictionary `lextro.db` never wipes
 * user data.
 *
 * Falls back transparently to the localStorage polyfill if SQLite cannot open
 * (e.g., restricted browser or test environments without expo-sqlite mocks).
 */

import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';
import { localStorage } from '../utils/storage';
import { streakService } from './streakService';
import { syncStreakWidget } from './widgetSyncService';
import {
  buildEntryFtsQuery,
  computeReadingStats,
  createManualBookId,
  mergeShelfBooks,
  resolveStatusForPage,
  toLocalDateKey,
} from './bookTrackerCore';
import type {
  Book,
  BookEntry,
  BookEntryKind,
  ReadingLogEntry,
  ReadingStats,
  ReadingStatus,
} from '../types/books';

const USER_DB_NAME = 'lextro_user.db';
const FALLBACK_KEY = 'lextro_user_tracker_v1';

const BASE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS tracked_books (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    author TEXT NOT NULL DEFAULT 'UNKNOWN',
    source TEXT NOT NULL DEFAULT 'manual',
    format TEXT NOT NULL DEFAULT 'physical',
    language TEXT,
    cover_url TEXT,
    file_uri TEXT NOT NULL DEFAULT '',
    size_bytes INTEGER NOT NULL DEFAULT 0,
    page_count INTEGER NOT NULL DEFAULT 0,
    current_page INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'want',
    added_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS book_entries (
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL,
    page_number INTEGER,
    chapter_title TEXT,
    kind TEXT NOT NULL DEFAULT 'note',
    title TEXT,
    body TEXT NOT NULL,
    tags TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_entries_book_created
    ON book_entries (book_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS reading_logs (
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL,
    date TEXT NOT NULL,
    from_page INTEGER NOT NULL,
    to_page INTEGER NOT NULL,
    pages_read INTEGER NOT NULL,
    note TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_logs_book_date
    ON reading_logs (book_id, date DESC, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_logs_date
    ON reading_logs (date DESC);
`;

const FTS_SCHEMA = `
  CREATE VIRTUAL TABLE IF NOT EXISTS book_entries_fts USING fts5(
    title,
    body,
    tags,
    content='book_entries',
    content_rowid='rowid',
    tokenize='unicode61'
  );

  CREATE TRIGGER IF NOT EXISTS book_entries_ai AFTER INSERT ON book_entries BEGIN
    INSERT INTO book_entries_fts(rowid, title, body, tags)
    VALUES (new.rowid, COALESCE(new.title, ''), new.body, new.tags);
  END;

  CREATE TRIGGER IF NOT EXISTS book_entries_ad AFTER DELETE ON book_entries BEGIN
    INSERT INTO book_entries_fts(book_entries_fts, rowid, title, body, tags)
    VALUES ('delete', old.rowid, COALESCE(old.title, ''), old.body, old.tags);
  END;

  CREATE TRIGGER IF NOT EXISTS book_entries_au AFTER UPDATE ON book_entries BEGIN
    INSERT INTO book_entries_fts(book_entries_fts, rowid, title, body, tags)
    VALUES ('delete', old.rowid, COALESCE(old.title, ''), old.body, old.tags);
    INSERT INTO book_entries_fts(rowid, title, body, tags)
    VALUES (new.rowid, COALESCE(new.title, ''), new.body, new.tags);
  END;
`;

interface FallbackState {
  books: Book[];
  entries: BookEntry[];
  logs: ReadingLogEntry[];
}

interface BookRow {
  id: string;
  title: string;
  author: string;
  source: string;
  format: string;
  language: string | null;
  cover_url: string | null;
  file_uri: string;
  size_bytes: number;
  page_count: number;
  current_page: number;
  status: string;
  added_at: string;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
}

interface EntryRow {
  id: string;
  book_id: string;
  page_number: number | null;
  chapter_title: string | null;
  kind: string;
  title: string | null;
  body: string;
  tags: string;
  created_at: string;
  updated_at: string;
}

interface LogRow {
  id: string;
  book_id: string;
  date: string;
  from_page: number;
  to_page: number;
  pages_read: number;
  note: string | null;
  created_at: string;
}

function parseTagsJson(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((t) => typeof t === 'string') : [];
  } catch {
    return [];
  }
}

function mapBookRow(r: BookRow): Book {
  return {
    id: r.id,
    title: r.title,
    author: r.author,
    source: (r.source as Book['source']) || 'manual',
    format: (r.format as Book['format']) || 'physical',
    language: r.language ?? undefined,
    coverUrl: r.cover_url ?? undefined,
    fileUri: r.file_uri ?? '',
    sizeBytes: r.size_bytes ?? 0,
    pageCount: r.page_count ?? 0,
    currentPage: r.current_page ?? 0,
    status: (r.status as ReadingStatus) || 'want',
    addedAt: r.added_at,
    startedAt: r.started_at ?? undefined,
    finishedAt: r.finished_at ?? undefined,
    updatedAt: r.updated_at,
  };
}

function mapEntryRow(r: EntryRow): BookEntry {
  return {
    id: r.id,
    bookId: r.book_id,
    pageNumber: r.page_number ?? undefined,
    chapterTitle: r.chapter_title ?? undefined,
    kind: (r.kind as BookEntryKind) || 'note',
    title: r.title ?? undefined,
    body: r.body,
    tags: parseTagsJson(r.tags),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapLogRow(r: LogRow): ReadingLogEntry {
  return {
    id: r.id,
    bookId: r.book_id,
    date: r.date,
    fromPage: r.from_page,
    toPage: r.to_page,
    pagesRead: r.pages_read,
    note: r.note ?? undefined,
    createdAt: r.created_at,
  };
}

let seq = 0;
function nextId(prefix: string): string {
  seq += 1;
  return `${prefix}:${Date.now().toString(36)}-${seq.toString(36)}`;
}

function readFallback(): FallbackState {
  const raw = localStorage.getItem(FALLBACK_KEY);
  if (!raw) return { books: [], entries: [], logs: [] };
  try {
    const parsed = JSON.parse(raw) as Partial<FallbackState>;
    return {
      books: Array.isArray(parsed.books) ? parsed.books : [],
      entries: Array.isArray(parsed.entries) ? parsed.entries : [],
      logs: Array.isArray(parsed.logs) ? parsed.logs : [],
    };
  } catch {
    return { books: [], entries: [], logs: [] };
  }
}

function writeFallback(state: FallbackState): void {
  localStorage.setItem(FALLBACK_KEY, JSON.stringify(state));
}

export interface AddManualBookInput {
  title: string;
  author?: string;
  pageCount?: number;
  currentPage?: number;
  status?: ReadingStatus;
  initialNote?: string;
}

export interface UpdateBookInput {
  title?: string;
  author?: string;
  pageCount?: number;
  status?: ReadingStatus;
}

export interface AddBookEntryInput {
  bookId: string;
  kind: BookEntryKind;
  body: string;
  title?: string;
  pageNumber?: number;
  chapterTitle?: string;
  tags?: string[];
}

export interface UpdateBookEntryInput {
  kind?: BookEntryKind;
  title?: string;
  body?: string;
  pageNumber?: number;
  tags?: string[];
}

export interface UpdatePageProgressResult {
  book: Book;
  log: ReadingLogEntry | null;
}

class BookTrackerService {
  private db: SQLiteDatabase | null = null;
  private dbPromise: Promise<SQLiteDatabase | null> | null = null;
  private useFallback = false;
  private ftsAvailable = true;

  private getDb(): Promise<SQLiteDatabase | null> {
    if (this.useFallback) return Promise.resolve(null);
    if (this.db) return Promise.resolve(this.db);
    if (this.dbPromise) return this.dbPromise;

    this.dbPromise = (async () => {
      try {
        const db = await openDatabaseAsync(USER_DB_NAME);
        await db.execAsync(BASE_SCHEMA);
        try {
          await db.execAsync(FTS_SCHEMA);
        } catch {
          this.ftsAvailable = false;
        }
        this.db = db;
        return db;
      } catch (error) {
        console.warn('[tracker] User SQLite unavailable, using AsyncStorage fallback:', error);
        this.useFallback = true;
        return null;
      } finally {
        this.dbPromise = null;
      }
    })();

    return this.dbPromise;
  }

  private async upsertBookRow(book: Book): Promise<void> {
    const db = await this.getDb();
    if (!db) {
      const state = readFallback();
      const idx = state.books.findIndex((b) => b.id === book.id);
      if (idx >= 0) state.books[idx] = book;
      else state.books.push(book);
      writeFallback(state);
      return;
    }

    await db.runAsync(
      `INSERT OR REPLACE INTO tracked_books (
        id, title, author, source, format, language, cover_url,
        file_uri, size_bytes, page_count, current_page, status,
        added_at, started_at, finished_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      book.id,
      book.title,
      book.author,
      book.source,
      book.format,
      book.language ?? null,
      book.coverUrl ?? null,
      book.fileUri,
      book.sizeBytes,
      book.pageCount,
      book.currentPage ?? 0,
      book.status ?? 'want',
      book.addedAt,
      book.startedAt ?? null,
      book.finishedAt ?? null,
      book.updatedAt ?? book.addedAt,
    );
  }

  async listTrackedBooks(): Promise<Book[]> {
    const db = await this.getDb();
    if (!db) {
      return [...readFallback().books].sort((a, b) =>
        (b.updatedAt ?? b.addedAt).localeCompare(a.updatedAt ?? a.addedAt),
      );
    }
    const rows = await db.getAllAsync<BookRow>(
      'SELECT * FROM tracked_books ORDER BY updated_at DESC',
    );
    return rows.map(mapBookRow);
  }

  async getTrackedBook(bookId: string): Promise<Book | null> {
    const db = await this.getDb();
    if (!db) {
      return readFallback().books.find((b) => b.id === bookId) ?? null;
    }
    const row = await db.getFirstAsync<BookRow>(
      'SELECT * FROM tracked_books WHERE id = ?',
      bookId,
    );
    return row ? mapBookRow(row) : null;
  }

  /** Merge file-backed library books with physical books and tracker metadata. */
  async getShelf(libraryBooks: Book[]): Promise<Book[]> {
    const tracked = await this.listTrackedBooks();
    return mergeShelfBooks(libraryBooks, tracked);
  }

  async addManualBook(input: AddManualBookInput): Promise<Book> {
    const title = input.title.trim();
    if (!title) throw new Error('Book title is required');

    const now = new Date().toISOString();
    const totalPages = Math.max(0, Math.floor(input.pageCount ?? 0));
    const currentPage = Math.max(
      0,
      totalPages > 0 ? Math.min(totalPages, Math.floor(input.currentPage ?? 0)) : Math.floor(input.currentPage ?? 0),
    );
    const status = input.status ?? resolveStatusForPage('want', currentPage, totalPages);

    const book: Book = {
      id: createManualBookId(title),
      title,
      author: input.author?.trim() || 'UNKNOWN',
      source: 'manual',
      format: 'physical',
      fileUri: '',
      sizeBytes: 0,
      pageCount: totalPages,
      currentPage,
      status,
      addedAt: now,
      startedAt: status === 'reading' || status === 'finished' ? now : undefined,
      finishedAt: status === 'finished' ? now : undefined,
      updatedAt: now,
    };

    await this.upsertBookRow(book);

    const initialNote = input.initialNote?.trim();
    if (initialNote) {
      await this.addEntry({
        bookId: book.id,
        kind: 'note',
        body: initialNote,
        pageNumber: currentPage > 0 ? currentPage : undefined,
        tags: [],
      });
    }

    return book;
  }

  /** Ensure a library ebook has a tracker row before updating status/pages. */
  async ensureTracked(book: Book): Promise<Book> {
    const existing = await this.getTrackedBook(book.id);
    if (existing) {
      if (book.pageCount > 0 && existing.pageCount !== book.pageCount) {
        const updated: Book = {
          ...existing,
          title: book.title,
          author: book.author,
          pageCount: book.pageCount,
          coverUrl: book.coverUrl ?? existing.coverUrl,
          fileUri: book.fileUri || existing.fileUri,
          sizeBytes: book.sizeBytes || existing.sizeBytes,
        };
        await this.upsertBookRow(updated);
        return updated;
      }
      return existing;
    }
    const now = new Date().toISOString();
    const record: Book = {
      ...book,
      status: book.status ?? ((book.currentPage ?? 0) > 0 ? 'reading' : 'want'),
      currentPage: book.currentPage ?? 0,
      updatedAt: book.updatedAt ?? now,
    };
    await this.upsertBookRow(record);
    return record;
  }

  async updateBook(bookId: string, patch: UpdateBookInput, fallbackBook?: Book): Promise<Book | null> {
    const base =
      (await this.getTrackedBook(bookId)) ??
      (fallbackBook ? await this.ensureTracked(fallbackBook) : null);
    if (!base) return null;

    const now = new Date().toISOString();
    const nextPageCount =
      patch.pageCount !== undefined ? Math.max(0, Math.floor(patch.pageCount)) : base.pageCount;
    const nextStatus = patch.status ?? base.status ?? 'want';
    const nextCurrentPage =
      nextPageCount > 0
        ? Math.min(nextPageCount, base.currentPage ?? 0)
        : (base.currentPage ?? 0);

    const updated: Book = {
      ...base,
      title: patch.title !== undefined ? patch.title.trim() || base.title : base.title,
      author: patch.author !== undefined ? patch.author.trim() || 'UNKNOWN' : base.author,
      pageCount: nextPageCount,
      currentPage: nextCurrentPage,
      status: nextStatus,
      startedAt:
        base.startedAt ?? (nextStatus === 'reading' || nextStatus === 'finished' ? now : undefined),
      finishedAt: nextStatus === 'finished' ? (base.finishedAt ?? now) : undefined,
      updatedAt: now,
    };

    await this.upsertBookRow(updated);
    return updated;
  }

  async updatePageProgress(
    book: Book,
    targetPage: number,
    options: { totalPages?: number; note?: string; recordStreak?: boolean } = {},
  ): Promise<UpdatePageProgressResult> {
    const base = await this.ensureTracked(book);
    const totalPages =
      options.totalPages !== undefined ? Math.max(0, Math.floor(options.totalPages)) : base.pageCount;
    const rawNext = Math.max(0, Math.floor(targetPage));
    const nextPage = totalPages > 0 ? Math.min(totalPages, rawNext) : rawNext;
    const prevPage = Math.max(0, base.currentPage ?? 0);
    const delta = nextPage - prevPage;
    const now = new Date().toISOString();
    const nextStatus = resolveStatusForPage(base.status, nextPage, totalPages);

    const updated: Book = {
      ...base,
      pageCount: totalPages,
      currentPage: nextPage,
      status: nextStatus,
      startedAt: base.startedAt ?? (nextPage > 0 ? now : undefined),
      finishedAt: nextStatus === 'finished' ? (base.finishedAt ?? now) : undefined,
      updatedAt: now,
    };

    await this.upsertBookRow(updated);

    let log: ReadingLogEntry | null = null;
    const cleanNote = options.note?.trim() || undefined;
    if (delta > 0 || cleanNote) {
      log = {
        id: nextId('log'),
        bookId: updated.id,
        date: toLocalDateKey(),
        fromPage: prevPage,
        toPage: nextPage,
        pagesRead: Math.max(0, delta),
        note: cleanNote,
        createdAt: now,
      };
      await this.insertLogRow(log);

      if (delta > 0 && options.recordStreak !== false) {
        streakService.recordSessionComplete();
        void syncStreakWidget();
      }
    }

    return { book: updated, log };
  }

  private async insertLogRow(log: ReadingLogEntry): Promise<void> {
    const db = await this.getDb();
    if (!db) {
      const state = readFallback();
      state.logs.push(log);
      writeFallback(state);
      return;
    }
    await db.runAsync(
      `INSERT INTO reading_logs (
        id, book_id, date, from_page, to_page, pages_read, note, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      log.id,
      log.bookId,
      log.date,
      log.fromPage,
      log.toPage,
      log.pagesRead,
      log.note ?? null,
      log.createdAt,
    );
  }

  async listLogs(bookId?: string): Promise<ReadingLogEntry[]> {
    const db = await this.getDb();
    if (!db) {
      const logs = readFallback().logs;
      const filtered = bookId ? logs.filter((l) => l.bookId === bookId) : logs;
      return [...filtered].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }
    const rows = bookId
      ? await db.getAllAsync<LogRow>(
          'SELECT * FROM reading_logs WHERE book_id = ? ORDER BY date DESC, created_at DESC',
          bookId,
        )
      : await db.getAllAsync<LogRow>(
          'SELECT * FROM reading_logs ORDER BY date DESC, created_at DESC',
        );
    return rows.map(mapLogRow);
  }

  async removeLog(logId: string): Promise<void> {
    const db = await this.getDb();
    if (!db) {
      const state = readFallback();
      state.logs = state.logs.filter((l) => l.id !== logId);
      writeFallback(state);
      return;
    }
    await db.runAsync('DELETE FROM reading_logs WHERE id = ?', logId);
  }

  async addEntry(input: AddBookEntryInput): Promise<BookEntry> {
    const body = input.body.trim();
    if (!body) throw new Error('Entry text cannot be empty');

    const now = new Date().toISOString();
    const entry: BookEntry = {
      id: nextId('entry'),
      bookId: input.bookId,
      pageNumber:
        input.pageNumber !== undefined && input.pageNumber > 0
          ? Math.floor(input.pageNumber)
          : undefined,
      chapterTitle: input.chapterTitle?.trim() || undefined,
      kind: input.kind,
      title: input.title?.trim() || undefined,
      body,
      tags: input.tags ?? [],
      createdAt: now,
      updatedAt: now,
    };

    const db = await this.getDb();
    if (!db) {
      const state = readFallback();
      state.entries.push(entry);
      writeFallback(state);
      return entry;
    }

    await db.runAsync(
      `INSERT INTO book_entries (
        id, book_id, page_number, chapter_title, kind, title, body, tags, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      entry.id,
      entry.bookId,
      entry.pageNumber ?? null,
      entry.chapterTitle ?? null,
      entry.kind,
      entry.title ?? null,
      entry.body,
      JSON.stringify(entry.tags),
      entry.createdAt,
      entry.updatedAt,
    );

    return entry;
  }

  async updateEntry(entryId: string, patch: UpdateBookEntryInput): Promise<BookEntry | null> {
    const now = new Date().toISOString();
    const db = await this.getDb();
    if (!db) {
      const state = readFallback();
      const idx = state.entries.findIndex((e) => e.id === entryId);
      if (idx < 0) return null;
      const prev = state.entries[idx];
      const next: BookEntry = {
        ...prev,
        kind: patch.kind ?? prev.kind,
        title: patch.title !== undefined ? patch.title.trim() || undefined : prev.title,
        body: patch.body !== undefined ? patch.body.trim() || prev.body : prev.body,
        pageNumber: patch.pageNumber !== undefined ? (patch.pageNumber > 0 ? Math.floor(patch.pageNumber) : undefined) : prev.pageNumber,
        tags: patch.tags ?? prev.tags,
        updatedAt: now,
      };
      state.entries[idx] = next;
      writeFallback(state);
      return next;
    }

    const row = await db.getFirstAsync<EntryRow>(
      'SELECT * FROM book_entries WHERE id = ?',
      entryId,
    );
    if (!row) return null;
    const prev = mapEntryRow(row);
    const next: BookEntry = {
      ...prev,
      kind: patch.kind ?? prev.kind,
      title: patch.title !== undefined ? patch.title.trim() || undefined : prev.title,
      body: patch.body !== undefined ? patch.body.trim() || prev.body : prev.body,
      pageNumber:
        patch.pageNumber !== undefined
          ? patch.pageNumber > 0
            ? Math.floor(patch.pageNumber)
            : undefined
          : prev.pageNumber,
      tags: patch.tags ?? prev.tags,
      updatedAt: now,
    };

    await db.runAsync(
      `UPDATE book_entries
          SET kind = ?, title = ?, body = ?, page_number = ?, tags = ?, updated_at = ?
        WHERE id = ?`,
      next.kind,
      next.title ?? null,
      next.body,
      next.pageNumber ?? null,
      JSON.stringify(next.tags),
      next.updatedAt,
      next.id,
    );
    return next;
  }

  async removeEntry(entryId: string): Promise<void> {
    const db = await this.getDb();
    if (!db) {
      const state = readFallback();
      state.entries = state.entries.filter((e) => e.id !== entryId);
      writeFallback(state);
      return;
    }
    await db.runAsync('DELETE FROM book_entries WHERE id = ?', entryId);
  }

  async listEntries(bookId: string): Promise<BookEntry[]> {
    const db = await this.getDb();
    if (!db) {
      return readFallback()
        .entries.filter((e) => e.bookId === bookId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }
    const rows = await db.getAllAsync<EntryRow>(
      'SELECT * FROM book_entries WHERE book_id = ? ORDER BY created_at DESC',
      bookId,
    );
    return rows.map(mapEntryRow);
  }

  async countEntriesByBook(): Promise<Record<string, number>> {
    const db = await this.getDb();
    const counts: Record<string, number> = {};
    if (!db) {
      for (const entry of readFallback().entries) {
        counts[entry.bookId] = (counts[entry.bookId] ?? 0) + 1;
      }
      return counts;
    }
    const rows = await db.getAllAsync<{ book_id: string; n: number }>(
      'SELECT book_id, COUNT(*) AS n FROM book_entries GROUP BY book_id',
    );
    for (const row of rows) {
      counts[row.book_id] = row.n;
    }
    return counts;
  }

  async searchEntries(query: string, limit: number = 30): Promise<BookEntry[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const lower = trimmed.toLowerCase();

    const db = await this.getDb();
    if (!db) {
      return readFallback()
        .entries.filter(
          (e) =>
            e.body.toLowerCase().includes(lower) ||
            (e.title?.toLowerCase().includes(lower) ?? false) ||
            e.tags.some((t) => t.toLowerCase().includes(lower)),
        )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, limit);
    }

    if (this.ftsAvailable) {
      try {
        const match = buildEntryFtsQuery(trimmed);
        if (match) {
          const rows = await db.getAllAsync<EntryRow>(
            `SELECT e.*
               FROM book_entries_fts f
               JOIN book_entries e ON e.rowid = f.rowid
              WHERE book_entries_fts MATCH ?
              ORDER BY bm25(book_entries_fts), e.created_at DESC
              LIMIT ?`,
            match,
            limit,
          );
          if (rows.length > 0) {
            return rows.map(mapEntryRow);
          }
        }
      } catch {
        // fall through to LIKE scan
      }
    }

    const pattern = `%${trimmed}%`;
    const rows = await db.getAllAsync<EntryRow>(
      `SELECT * FROM book_entries
        WHERE body LIKE ? OR COALESCE(title, '') LIKE ? OR tags LIKE ?
        ORDER BY created_at DESC
        LIMIT ?`,
      pattern,
      pattern,
      pattern,
      limit,
    );
    return rows.map(mapEntryRow);
  }

  async getStats(shelfBooks: Book[]): Promise<ReadingStats> {
    const logs = await this.listLogs();
    return computeReadingStats(shelfBooks, logs);
  }

  async removeBookData(bookId: string): Promise<void> {
    const db = await this.getDb();
    if (!db) {
      const state = readFallback();
      state.books = state.books.filter((b) => b.id !== bookId);
      state.entries = state.entries.filter((e) => e.bookId !== bookId);
      state.logs = state.logs.filter((l) => l.bookId !== bookId);
      writeFallback(state);
      return;
    }
    await db.withTransactionAsync(async () => {
      await db.runAsync('DELETE FROM book_entries WHERE book_id = ?', bookId);
      await db.runAsync('DELETE FROM reading_logs WHERE book_id = ?', bookId);
      await db.runAsync('DELETE FROM tracked_books WHERE id = ?', bookId);
    });
  }
}

export const bookTrackerService = new BookTrackerService();
export { BookTrackerService };
