/**
 * Book Reader — parses a book once, persists the parsed pages to disk on
 * native, and caches the inverted search index lazily per book.
 */

import type { Book, BookPage, Chapter } from '../types/books';
import { bookLibraryService } from './bookLibraryService';
import { parseEpub, parseTxt } from './bookParser';
import { buildInvertedWordIndex, type InvertedWordIndex } from './bookWordIndex';

interface ParsedBook {
  pages: BookPage[];
  chapters: Chapter[];
}

async function parseBook(book: Book): Promise<ParsedBook> {
  if (book.format === 'epub') {
    const bytes = await bookLibraryService.readBytes(book);
    return parseEpub(book.id, bytes);
  }
  const text = await bookLibraryService.readText(book);
  return parseTxt(book.id, text);
}

class BookReaderService {
  private cache = new Map<string, ParsedBook>();
  private searchIndexCache = new Map<string, InvertedWordIndex>();

  async load(book: Book): Promise<ParsedBook> {
    const cached = this.cache.get(book.id);
    if (cached) return cached;

    // Try persisted gzipped parsed-pages cache (optional so test mocks stay minimal).
    if (typeof bookLibraryService.readParsedCache === 'function') {
      const rawCache = await bookLibraryService.readParsedCache(book.id);
      if (rawCache) {
        try {
          const restored = JSON.parse(rawCache) as ParsedBook;
          if (Array.isArray(restored.pages) && Array.isArray(restored.chapters)) {
            this.cache.set(book.id, restored);
            return restored;
          }
        } catch {
          // corrupt cache — fall through to full parse
        }
      }
    }

    const parsed = await parseBook(book);
    this.cache.set(book.id, parsed);

    if (typeof bookLibraryService.writeParsedCache === 'function') {
      void bookLibraryService.writeParsedCache(book.id, JSON.stringify(parsed));
    }

    return parsed;
  }

  getSearchIndex(bookId: string, pages: BookPage[]): InvertedWordIndex {
    const cached = this.searchIndexCache.get(bookId);
    if (cached) return cached;
    const built = buildInvertedWordIndex(pages);
    this.searchIndexCache.set(bookId, built);
    return built;
  }

  async getPage(book: Book, pageIndex: number): Promise<BookPage | null> {
    const { pages } = await this.load(book);
    return pages[pageIndex] ?? null;
  }

  async chapterAt(book: Book, pageIndex: number): Promise<Chapter | null> {
    const { pages, chapters } = await this.load(book);
    const page = pages[pageIndex];
    if (!page) return null;
    return chapters.find((chapter) => chapter.index === page.chapterIndex) ?? null;
  }

  invalidate(bookId: string): void {
    this.cache.delete(bookId);
    this.searchIndexCache.delete(bookId);
    if (typeof bookLibraryService.deleteParsedCache === 'function') {
      void bookLibraryService.deleteParsedCache(bookId);
    }
  }
}

export const bookReaderService = new BookReaderService();
export { BookReaderService };
