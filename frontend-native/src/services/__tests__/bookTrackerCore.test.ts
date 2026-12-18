import {
  buildEntryFtsQuery,
  computeProgress,
  computeReadingStats,
  createManualBookId,
  mergeShelfBooks,
  parseTags,
  resolveStatusForPage,
  toLocalDateKey,
} from '../bookTrackerCore';
import type { Book, ReadingLogEntry } from '../../types/books';

const makeBook = (overrides: Partial<Book> = {}): Book => ({
  id: 'manual:1',
  title: 'Meditations',
  author: 'Marcus Aurelius',
  source: 'manual',
  format: 'physical',
  fileUri: '',
  sizeBytes: 0,
  pageCount: 200,
  currentPage: 0,
  status: 'want',
  addedAt: '2026-12-10T00:00:00.000Z',
  updatedAt: '2026-12-10T00:00:00.000Z',
  ...overrides,
});

const makeLog = (overrides: Partial<ReadingLogEntry> = {}): ReadingLogEntry => ({
  id: 'log:1',
  bookId: 'manual:1',
  date: '2026-12-18',
  fromPage: 0,
  toPage: 20,
  pagesRead: 20,
  createdAt: '2026-12-18T10:00:00.000Z',
  ...overrides,
});

describe('bookTrackerCore', () => {
  it('formats local date keys as YYYY-MM-DD', () => {
    expect(toLocalDateKey(new Date(2026, 11, 5))).toBe('2026-12-05');
  });

  it('parses, lowercases, strips #, and deduplicates tags', () => {
    expect(parseTags(' #Stoicism, Craft; stoicism , , QUOTE ')).toEqual([
      'stoicism',
      'craft',
      'quote',
    ]);
  });

  it('computes clamped reading progress safely', () => {
    expect(computeProgress(50, 200)).toBeCloseTo(0.25);
    expect(computeProgress(250, 200)).toBe(1);
    expect(computeProgress(40, 0)).toBe(0);
  });

  it('transitions book status automatically when page updates', () => {
    expect(resolveStatusForPage('want', 10, 200)).toBe('reading');
    expect(resolveStatusForPage('paused', 12, 200)).toBe('reading');
    expect(resolveStatusForPage('reading', 200, 200)).toBe('finished');
    expect(resolveStatusForPage('finished', 150, 200)).toBe('reading');
    expect(resolveStatusForPage('want', 0, 200)).toBe('want');
  });

  it('generates manual book ids with the manual: prefix', () => {
    const id = createManualBookId('Dune', 123456);
    expect(id.startsWith('manual:')).toBe(true);
    expect(createManualBookId('Dune', 123456)).toBe(id);
    expect(createManualBookId('Dune', 123457)).not.toBe(id);
  });

  it('aggregates daily, 7-day, lifetime, and status stats', () => {
    const books = [
      makeBook({ id: 'm1', status: 'reading' }),
      makeBook({ id: 'm2', status: 'finished' }),
      makeBook({ id: 'm3', status: 'want' }),
    ];
    const logs = [
      makeLog({ id: 'l1', date: '2026-12-18', pagesRead: 25 }),
      makeLog({ id: 'l2', date: '2026-12-16', pagesRead: 15 }),
      makeLog({ id: 'l3', date: '2026-12-12', pagesRead: 10 }), // boundary: 7th day
      makeLog({ id: 'l4', date: '2026-12-11', pagesRead: 40 }), // outside 7 days
    ];
    expect(computeReadingStats(books, logs, '2026-12-18')).toEqual({
      todayPages: 25,
      weekPages: 50,
      totalPages: 90,
      activeDaysLast7: 3,
      booksReading: 1,
      booksFinished: 1,
    });
  });

  it('merges library ebooks with tracked metadata and manual books', () => {
    const libBook = makeBook({
      id: 'gutenberg:43',
      title: 'Jekyll',
      source: 'gutenberg',
      format: 'txt',
      fileUri: 'file:///jekyll.txt',
      pageCount: 120,
      currentPage: 0,
      status: 'want',
      updatedAt: '2026-12-10T00:00:00.000Z',
    });
    const trackedMeta = makeBook({
      id: 'gutenberg:43',
      title: 'Jekyll',
      source: 'gutenberg',
      format: 'txt',
      pageCount: 120,
      currentPage: 34,
      status: 'reading',
      updatedAt: '2026-12-17T00:00:00.000Z',
    });
    const physical = makeBook({
      id: 'manual:9',
      title: 'Dune',
      source: 'manual',
      format: 'physical',
      updatedAt: '2026-12-18T00:00:00.000Z',
    });

    const shelf = mergeShelfBooks([libBook], [trackedMeta, physical]);
    expect(shelf.map((b) => b.id)).toEqual(['manual:9', 'gutenberg:43']);
    expect(shelf[1]).toMatchObject({
      fileUri: 'file:///jekyll.txt',
      currentPage: 34,
      status: 'reading',
    });
  });

  it('sanitizes FTS entry queries into safe prefix AND expressions', () => {
    expect(buildEntryFtsQuery('  Stoic "mind": calm-ness ')).toBe('stoic* AND mind* AND calmness*');
    expect(buildEntryFtsQuery('   *** ')).toBe('');
  });
});
