/**
 * Books Screen — Type Foundry
 *
 * Route owner for the BOOKS tab:
 * - Shelf: physical/manual books + imported EPUB/TXT + Gutenberg catalogue,
 *   daily reading stats strip, status filters, quick +10p increment, and
 *   global search across both book metadata AND free-form entries.
 * - Detail: page progress tracking, daily reading log, and free-form journal.
 * - Reader: full-screen paginated reader for in-app EPUB/TXT books with
 *   debounced search, cached word index, tap-to-define, and note shortcut.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import ScreenShell from '../components/ScreenShell';
import WordDetailModal from '../components/WordDetailModal';
import { BookCover } from '../components/books/BookCover';
import { Reader } from '../components/books/Reader';
import { AddBookModal, type BookFormValues } from '../components/books/AddBookModal';
import { BookDetailView } from '../components/books/BookDetailView';
import { colors, fonts, spacing, typeScale } from '../theme';
import { localStorageApi } from '../api/client';
import { sqliteService } from '../services/sqliteService';
import { bookmarkService } from '../services/bookmarkService';
import { bookLibraryService, isRemoteCatalogueSupported } from '../services/bookLibraryService';
import { bookReaderService } from '../services/bookReaderService';
import { bookTrackerService } from '../services/bookTrackerService';
import { computeProgress } from '../services/bookTrackerCore';
import { popularGutendex, searchGutendex } from '../services/bookApi';
import type { BookResult } from '../services/bookApi';
import type {
  Book,
  BookEntry,
  BookPage,
  ReadingStats,
  ReadingStatus,
} from '../types/books';
import type { VocabItem as VocabItemType } from '../types';

interface OpenBook {
  book: Book;
  pages: BookPage[];
  startPage: number;
}

const POPULAR_LIMIT = 6;
const EMPTY_STATS: ReadingStats = {
  todayPages: 0,
  weekPages: 0,
  totalPages: 0,
  activeDaysLast7: 0,
  booksReading: 0,
  booksFinished: 0,
};

const STATUS_FILTERS: { key: ReadingStatus | 'all'; label: string }[] = [
  { key: 'all', label: 'ALL' },
  { key: 'reading', label: 'READING' },
  { key: 'want', label: 'WANT' },
  { key: 'paused', label: 'PAUSED' },
  { key: 'finished', label: 'FINISHED' },
];

function formatDownloads(count: number): string {
  return count >= 1000 ? `${Math.round(count / 1000)}K` : String(count);
}

function toVocabItem(word: string, row: Record<string, unknown> | null): VocabItemType {
  if (!row) {
    return {
      id: word.toLowerCase(),
      word,
      pos: 'word',
      difficulty: 'medium',
      definition: '',
      example_corpus: '',
      ai_example: '',
      synonyms: [],
      tags: [],
      created_at: '',
    };
  }
  const rawDifficulty = row.difficulty;
  const difficulty: VocabItemType['difficulty'] =
    rawDifficulty === 'easy' || rawDifficulty === 'hard' ? rawDifficulty : 'medium';
  return {
    id: String(row.word).toLowerCase(),
    word: String(row.word),
    pos: String(row.pos ?? 'word'),
    difficulty,
    definition: String(row.definition ?? ''),
    example_corpus: String(row.example_corpus ?? ''),
    ai_example: String(row.ai_example ?? ''),
    synonyms: Array.isArray(row.synonyms) ? (row.synonyms as string[]) : [],
    antonyms: Array.isArray(row.antonyms) ? (row.antonyms as string[]) : [],
    tags: Array.isArray(row.tags) ? (row.tags as string[]) : [],
    created_at: String(row.created_at ?? ''),
  };
}

export default function BooksScreen() {
  const [books, setBooks] = useState<Book[]>([]);
  const [entryCounts, setEntryCounts] = useState<Record<string, number>>({});
  const [stats, setStats] = useState<ReadingStats>(EMPTY_STATS);
  const [popular, setPopular] = useState<BookResult[]>([]);
  const [loadedShelf, setLoadedShelf] = useState(false);

  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<ReadingStatus | 'all'>('all');
  const [entryHits, setEntryHits] = useState<BookEntry[]>([]);

  const [discoverOpen, setDiscoverOpen] = useState(false);
  const [discoverQuery, setDiscoverQuery] = useState('');
  const [results, setResults] = useState<BookResult[]>([]);
  const [addModalOpen, setAddModalOpen] = useState(false);

  const [selectedBook, setSelectedBook] = useState<Book | null>(null);
  const [notePrefill, setNotePrefill] = useState<{ page?: number; chapter?: string } | null>(null);
  const [openBook, setOpenBook] = useState<OpenBook | null>(null);

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detailWord, setDetailWord] = useState<VocabItemType | null>(null);
  const [activeWord, setActiveWord] = useState<string | null>(null);
  const popularFetchedRef = useRef(false);

  const catalogueSupported = isRemoteCatalogueSupported();

  const refresh = useCallback(async () => {
    const libraryBooks = await bookLibraryService.list();
    const merged = await bookTrackerService.getShelf(libraryBooks);
    const [counts, nextStats] = await Promise.all([
      bookTrackerService.countEntriesByBook(),
      bookTrackerService.getStats(merged),
    ]);
    setBooks(merged);
    setEntryCounts(counts);
    setStats(nextStats);
    setLoadedShelf(true);
    setSelectedBook((prev) =>
      prev ? (merged.find((b) => b.id === prev.id) ?? null) : null,
    );
  }, []);

  useEffect(() => {
    let cancelled = false;
    const seed = async () => {
      try {
        const book = await bookLibraryService.ensureStarterBook();
        if (book && book.pageCount === 0) {
          const parsed = await bookReaderService.load(book);
          await bookLibraryService.setPageCount(book.id, parsed.pages.length);
        }
      } catch (err: unknown) {
        console.warn('[books] Starter book unavailable:', err);
      }
      if (!cancelled) await refresh();
    };
    void seed();
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  // Only fetch Gutenberg popular titles when the user opens Catalogue or has an empty shelf.
  useEffect(() => {
    if (!catalogueSupported || popularFetchedRef.current) return;
    if (!discoverOpen && (!loadedShelf || books.length > 0)) return;
    popularFetchedRef.current = true;
    let cancelled = false;
    popularGutendex(1)
      .then((list) => {
        if (!cancelled) setPopular(list.slice(0, POPULAR_LIMIT));
      })
      .catch(() => {
        if (!cancelled) setPopular([]);
      });
    return () => {
      cancelled = true;
    };
  }, [catalogueSupported, discoverOpen, loadedShelf, books.length]);

  // Debounced global search across all free-form entries.
  useEffect(() => {
    const needle = query.trim();
    if (needle.length < 2) {
      setEntryHits([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      bookTrackerService
        .searchEntries(needle, 20)
        .then((hits) => {
          if (!cancelled) setEntryHits(hits);
        })
        .catch(() => {
          if (!cancelled) setEntryHits([]);
        });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  const bookById = useMemo(() => {
    const map = new Map<string, Book>();
    for (const b of books) map.set(b.id, b);
    return map;
  }, [books]);

  const shelf = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return books.filter((book) => {
      const status = book.status ?? ((book.currentPage ?? 0) > 0 ? 'reading' : 'want');
      if (statusFilter !== 'all' && status !== statusFilter) return false;
      if (!needle) return true;
      return (
        book.title.toLowerCase().includes(needle) ||
        book.author.toLowerCase().includes(needle)
      );
    });
  }, [books, query, statusFilter]);

  const runBusy = useCallback(async (label: string, work: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'SOMETHING WENT WRONG');
    } finally {
      setBusy(null);
    }
  }, []);

  const openReader = useCallback(
    async (book: Book, overrideStartPage?: number) => {
      if (!book.fileUri) {
        setSelectedBook(book);
        return;
      }
      await runBusy('OPENING…', async () => {
        const parsed = await bookReaderService.load(book);
        if (book.pageCount !== parsed.pages.length) {
          await bookLibraryService.setPageCount(book.id, parsed.pages.length);
        }
        const startPage =
          overrideStartPage !== undefined
            ? overrideStartPage
            : (bookmarkService.getPosition(book.id)?.pageIndex ??
              Math.max(0, (book.currentPage ?? 1) - 1));
        setOpenBook({ book: { ...book, pageCount: parsed.pages.length }, pages: parsed.pages, startPage });
      });
    },
    [runBusy],
  );

  const handleAddManualBook = useCallback(
    async (values: BookFormValues) => {
      const created = await bookTrackerService.addManualBook({
        title: values.title,
        author: values.author,
        pageCount: values.pageCount,
        currentPage: values.currentPage,
        status: values.status,
        initialNote: values.initialNote,
      });
      await refresh();
      setSelectedBook(created);
    },
    [refresh],
  );

  const handleQuickIncrement = useCallback(
    async (book: Book, delta: number) => {
      const current = book.currentPage ?? 0;
      const result = await bookTrackerService.updatePageProgress(book, current + delta, {
        recordStreak: true,
      });
      if (book.fileUri && result.book.pageCount > 0 && (result.book.currentPage ?? 0) > 0) {
        bookmarkService.setPosition(
          book.id,
          Math.min(result.book.pageCount - 1, (result.book.currentPage ?? 1) - 1),
          result.book.pageCount,
        );
      }
      await refresh();
    },
    [refresh],
  );

  const handleImport = useCallback(() => {
    runBusy('IMPORTING…', async () => {
      const book = await bookLibraryService.importFromPicker();
      if (!book) return;
      const parsed = await bookReaderService.load(book);
      const chapterTitle = parsed.chapters[0]?.title?.trim();
      const titled: Book =
        /[A-Za-z]/.test(book.title) || !chapterTitle ? book : { ...book, title: chapterTitle };
      if (titled !== book) await bookLibraryService.upsert(titled);
      await bookLibraryService.setPageCount(titled.id, parsed.pages.length);
      await refresh();
    });
  }, [refresh, runBusy]);

  const handleDiscover = useCallback(() => {
    const needle = discoverQuery.trim();
    if (!needle) return;
    runBusy('SEARCHING…', async () => {
      setResults(await searchGutendex(needle));
    });
  }, [discoverQuery, runBusy]);

  const handleDownload = useCallback(
    (result: BookResult) => {
      runBusy('DOWNLOADING…', async () => {
        const book = await bookLibraryService.download(result);
        const parsed = await bookReaderService.load(book);
        await bookLibraryService.setPageCount(book.id, parsed.pages.length);
        await refresh();
      });
    },
    [refresh, runBusy],
  );

  const handleRemove = useCallback(
    (book: Book) => {
      Alert.alert(
        'REMOVE BOOK',
        `Delete “${book.title}” and its reading logs/notes from this device?`,
        [
          { text: 'CANCEL', style: 'cancel' },
          {
            text: 'REMOVE',
            style: 'destructive',
            onPress: () =>
              runBusy('REMOVING…', async () => {
                bookReaderService.invalidate(book.id);
                if (book.source !== 'manual') {
                  await bookLibraryService.remove(book.id);
                }
                await bookTrackerService.removeBookData(book.id);
                if (selectedBook?.id === book.id) setSelectedBook(null);
                await refresh();
              }),
          },
        ],
      );
    },
    [refresh, runBusy, selectedBook?.id],
  );

  const handleWordPress = useCallback(async (word: string) => {
    setActiveWord(word);
    const row = await sqliteService.getWord(word);
    setDetailWord(toVocabItem(word, row as Record<string, unknown> | null));
  }, []);

  const handleSaveWord = useCallback(
    (id: string, item?: VocabItemType) => {
      const target = item ?? detailWord;
      if (!target) return;
      const existing = localStorageApi
        .getUserVocab()
        .find((entry) => entry.vocab_item.word.toLowerCase() === target.word.toLowerCase());
      if (existing) {
        localStorageApi.removeVocab(existing.id);
      } else {
        localStorageApi.saveVocab(id, target, 'saved');
      }
    },
    [detailWord],
  );

  if (openBook) {
    return (
      <Reader
        book={openBook.book}
        pages={openBook.pages}
        startPage={openBook.startPage}
        activeWord={activeWord}
        onWordPress={handleWordPress}
        onAddNote={(pageNumber, chapterTitle) => {
          const targetBook = openBook.book;
          void bookTrackerService
            .updatePageProgress(targetBook, pageNumber, {
              totalPages: openBook.pages.length,
              recordStreak: pageNumber > openBook.startPage + 1,
            })
            .then(() => refresh());
          setOpenBook(null);
          setActiveWord(null);
          setDetailWord(null);
          setNotePrefill({ page: pageNumber, chapter: chapterTitle });
          setSelectedBook(targetBook);
        }}
        onClose={(lastPageIndex) => {
          const targetBook = openBook.book;
          const total = openBook.pages.length;
          const nextPage = lastPageIndex !== undefined ? lastPageIndex + 1 : undefined;
          setOpenBook(null);
          setActiveWord(null);
          setDetailWord(null);
          if (nextPage !== undefined && nextPage > 0) {
            void bookTrackerService
              .updatePageProgress(targetBook, nextPage, {
                totalPages: total,
                recordStreak: nextPage > (targetBook.currentPage ?? 0),
              })
              .finally(() => refresh());
          } else {
            void refresh();
          }
        }}
        overlay={
          detailWord ? (
            <WordDetailModal
              overlay
              item={detailWord}
              isSaved={localStorageApi
                .getUserVocab()
                .some(
                  (entry) => entry.vocab_item.word.toLowerCase() === detailWord.word.toLowerCase(),
                )}
              onClose={() => {
                setDetailWord(null);
                setActiveWord(null);
              }}
              onSave={handleSaveWord}
              onPractice={() => setDetailWord(null)}
              onUseInDocument={() => setDetailWord(null)}
            />
          ) : null
        }
      />
    );
  }

  if (selectedBook) {
    return (
      <ScreenShell>
        <BookDetailView
          book={selectedBook}
          initialEntryPage={notePrefill?.page}
          initialChapterTitle={notePrefill?.chapter}
          onBack={() => {
            setSelectedBook(null);
            setNotePrefill(null);
            void refresh();
          }}
          onBookChanged={(updated) => {
            if (updated.fileUri && updated.pageCount > 0 && (updated.currentPage ?? 0) > 0) {
              bookmarkService.setPosition(
                updated.id,
                Math.min(updated.pageCount - 1, (updated.currentPage ?? 1) - 1),
                updated.pageCount,
              );
            }
            setSelectedBook(updated);
            void refresh();
          }}
          onDelete={handleRemove}
          onOpenReader={
            selectedBook.fileUri
              ? (target, pageIdx) => void openReader(target, pageIdx)
              : undefined
          }
        />
      </ScreenShell>
    );
  }

  return (
    <ScreenShell>
      <View style={styles.topBar}>
        <Text style={styles.topBarLabel}>[BOOKS]</Text>
        <Text style={styles.topBarTitle}>READING ROOM</Text>
        <Text style={styles.topBarCount}>{String(books.length).padStart(3, '0')}</Text>
      </View>

      {/* Daily reading telemetry strip */}
      <View style={styles.statsStrip}>
        <View style={styles.statCell}>
          <Text style={styles.statLabel}>TODAY</Text>
          <Text style={[styles.statValue, styles.statValueAccent]}>{stats.todayPages}p</Text>
        </View>
        <View style={styles.statCell}>
          <Text style={styles.statLabel}>7 DAYS</Text>
          <Text style={styles.statValue}>{stats.weekPages}p</Text>
        </View>
        <View style={styles.statCell}>
          <Text style={styles.statLabel}>READING</Text>
          <Text style={styles.statValue}>{String(stats.booksReading).padStart(2, '0')}</Text>
        </View>
        <View style={[styles.statCell, styles.statCellLast]}>
          <Text style={styles.statLabel}>DONE</Text>
          <Text style={styles.statValue}>{String(stats.booksFinished).padStart(2, '0')}</Text>
        </View>
      </View>

      <View style={styles.actionRow}>
        <TouchableOpacity
          onPress={() => setAddModalOpen(true)}
          disabled={busy !== null}
          style={[styles.primaryBtn, busy !== null && styles.btnDisabled]}
          accessibilityLabel="Add a physical book"
          activeOpacity={0.8}
        >
          <Text style={styles.primaryBtnText}>＋ ADD BOOK</Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={handleImport}
          disabled={busy !== null}
          style={[styles.outlineBtn, busy !== null && styles.btnDisabled]}
          accessibilityLabel="Import a book file"
          activeOpacity={0.8}
        >
          <Text style={styles.outlineBtnText}>↑ IMPORT</Text>
        </TouchableOpacity>
        {catalogueSupported && (
          <TouchableOpacity
            onPress={() => setDiscoverOpen((open) => !open)}
            style={[styles.outlineBtn, discoverOpen && styles.outlineBtnActive]}
            accessibilityLabel="Browse the catalogue"
            activeOpacity={0.8}
          >
            <Text style={[styles.outlineBtnText, discoverOpen && styles.outlineBtnTextActive]}>
              ⌕ FIND
            </Text>
          </TouchableOpacity>
        )}
      </View>

      {busy && (
        <View style={styles.statusRow}>
          <ActivityIndicator size="small" color={colors.secondary} />
          <Text style={styles.statusText}>{busy}</Text>
        </View>
      )}
      {error && <Text style={styles.errorText}>⚠ {error}</Text>}

      {discoverOpen && (
        <View style={styles.discover}>
          <View style={styles.searchRowInline}>
            <TextInput
              value={discoverQuery}
              onChangeText={setDiscoverQuery}
              onSubmitEditing={handleDiscover}
              placeholder="SEARCH PROJECT GUTENBERG"
              placeholderTextColor={colors.onSurfaceVariant}
              style={styles.search}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              accessibilityLabel="Search the catalogue"
            />
            <TouchableOpacity
              onPress={handleDiscover}
              style={styles.searchBtn}
              accessibilityLabel="Run catalogue search"
              activeOpacity={0.8}
            >
              <Text style={styles.searchBtnText}>GO</Text>
            </TouchableOpacity>
          </View>
          <ScrollView style={styles.resultScroll} keyboardShouldPersistTaps="handled">
            {(results.length > 0 ? results : popular).map((result) => (
              <View key={result.id} style={styles.resultRow}>
                <BookCover uri={result.coverUrl} format={result.format} />
                <View style={styles.resultInfo}>
                  <Text style={styles.resultTitle} numberOfLines={2}>
                    {result.title}
                  </Text>
                  <Text style={styles.resultMeta}>
                    {result.author.toUpperCase()} · {result.format.toUpperCase()} ·{' '}
                    {formatDownloads(result.downloadCount)} DL
                  </Text>
                </View>
                <TouchableOpacity
                  onPress={() => handleDownload(result)}
                  disabled={busy !== null}
                  style={[styles.smallBtn, busy !== null && styles.btnDisabled]}
                  accessibilityLabel={`Download ${result.title}`}
                  activeOpacity={0.8}
                >
                  <Text style={styles.smallBtnText}>↓ GET</Text>
                </TouchableOpacity>
              </View>
            ))}
          </ScrollView>
        </View>
      )}

      <View style={styles.searchRow}>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="FILTER BOOKS OR SEARCH ALL NOTES"
          placeholderTextColor={colors.onSurfaceVariant}
          style={styles.search}
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel="Filter books or search notes"
        />
        {query.length > 0 && (
          <TouchableOpacity onPress={() => setQuery('')} hitSlop={8}>
            <Text style={styles.clearBtn}>×</Text>
          </TouchableOpacity>
        )}
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.filterStrip}
        contentContainerStyle={styles.filterStripContent}
      >
        {STATUS_FILTERS.map((f) => {
          const active = statusFilter === f.key;
          return (
            <TouchableOpacity
              key={f.key}
              onPress={() => setStatusFilter(f.key)}
              style={[styles.filterChip, active && styles.filterChipActive]}
              activeOpacity={0.8}
            >
              <Text style={[styles.filterChipText, active && styles.filterChipTextActive]}>
                {f.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      <ScrollView
        style={styles.shelf}
        contentContainerStyle={styles.shelfContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {shelf.length === 0 ? (
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>
              {books.length === 0 ? 'NO BOOKS YET' : 'NO MATCHING BOOKS'}
            </Text>
            <Text style={styles.emptyText}>
              {books.length === 0
                ? 'Tap ADD BOOK to track a physical book by pages and notes, or IMPORT an EPUB/TXT to read inside Lextro.'
                : 'No books match that filter.'}
            </Text>
            {books.length === 0 && popular.length > 0 && (
              <View style={styles.suggestions}>
                <Text style={styles.suggestTitle}>POPULAR ON GUTENBERG</Text>
                {popular.map((result) => (
                  <View key={result.id} style={styles.resultRow}>
                    <BookCover uri={result.coverUrl} format={result.format} />
                    <View style={styles.resultInfo}>
                      <Text style={styles.resultTitle} numberOfLines={2}>
                        {result.title}
                      </Text>
                      <Text style={styles.resultMeta}>
                        {result.author.toUpperCase()} · {result.format.toUpperCase()} ·{' '}
                        {formatDownloads(result.downloadCount)} DL
                      </Text>
                    </View>
                    <TouchableOpacity
                      onPress={() => handleDownload(result)}
                      disabled={busy !== null}
                      style={[styles.smallBtn, busy !== null && styles.btnDisabled]}
                      accessibilityLabel={`Download ${result.title}`}
                      activeOpacity={0.8}
                    >
                      <Text style={styles.smallBtnText}>↓ GET</Text>
                    </TouchableOpacity>
                  </View>
                ))}
              </View>
            )}
          </View>
        ) : (
          shelf.map((book) => {
            const currentPage = book.currentPage ?? 0;
            const trackedProgress = computeProgress(currentPage, book.pageCount);
            const fallbackProgress = book.fileUri ? bookmarkService.progressFor(book.id) : 0;
            const progress = Math.round(Math.max(trackedProgress, fallbackProgress) * 100);
            const status = book.status ?? (progress > 0 ? 'reading' : 'want');
            const notesCount = entryCounts[book.id] ?? 0;

            return (
              <TouchableOpacity
                key={book.id}
                onPress={() => setSelectedBook(book)}
                onLongPress={() => handleRemove(book)}
                style={styles.bookRow}
                accessibilityLabel={`Open ${book.title}`}
                activeOpacity={0.85}
              >
                <BookCover
                  uri={book.coverUrl}
                  format={book.format === 'physical' ? 'BOOK' : book.format}
                />
                <View style={styles.bookInfo}>
                  <Text style={styles.bookTitle} numberOfLines={2}>
                    {book.title}
                  </Text>
                  <Text style={styles.bookMeta}>
                    {book.author.toUpperCase()} · {status.toUpperCase()}
                    {notesCount > 0 ? ` · ${notesCount} NOTES` : ''}
                  </Text>
                  <Text style={styles.bookPages}>
                    {book.pageCount > 0
                      ? `PAGE ${String(currentPage).padStart(3, '0')} / ${String(book.pageCount).padStart(3, '0')}`
                      : `PAGE ${String(currentPage).padStart(3, '0')}`}
                  </Text>
                  {book.pageCount > 0 && (
                    <View style={styles.bookProgressTrack}>
                      <View style={[styles.bookProgressFill, { width: `${progress}%` }]} />
                    </View>
                  )}
                </View>
                <View style={styles.bookRight}>
                  <Text style={styles.bookProgressLabel}>
                    {book.pageCount > 0 ? `${progress}%` : `P.${currentPage}`}
                  </Text>
                  <TouchableOpacity
                    onPress={() => void handleQuickIncrement(book, 10)}
                    style={styles.quickBtn}
                    hitSlop={6}
                    activeOpacity={0.8}
                  >
                    <Text style={styles.quickBtnText}>+10p</Text>
                  </TouchableOpacity>
                  {Boolean(book.fileUri) && (
                    <TouchableOpacity
                      onPress={() => void openReader(book)}
                      hitSlop={6}
                      activeOpacity={0.8}
                    >
                      <Text style={styles.continueTag}>▶ READ</Text>
                    </TouchableOpacity>
                  )}
                </View>
              </TouchableOpacity>
            );
          })
        )}

        {/* Global matching notes/entries across all books */}
        {entryHits.length > 0 && (
          <View style={styles.hitsSection}>
            <Text style={styles.hitsTitle}>MATCHING NOTES ({entryHits.length})</Text>
            {entryHits.map((entry) => {
              const parent = bookById.get(entry.bookId);
              return (
                <TouchableOpacity
                  key={entry.id}
                  onPress={() => {
                    if (parent) setSelectedBook(parent);
                  }}
                  style={styles.hitRow}
                  activeOpacity={0.8}
                >
                  <Text style={styles.hitMeta}>
                    {(parent?.title ?? 'BOOK').toUpperCase()}
                    {entry.pageNumber ? ` · P.${entry.pageNumber}` : ''} · {entry.kind.toUpperCase()}
                  </Text>
                  <Text style={styles.hitBody} numberOfLines={2}>
                    {entry.title ? `${entry.title}: ${entry.body}` : entry.body}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        )}
      </ScrollView>

      <AddBookModal
        visible={addModalOpen}
        onClose={() => setAddModalOpen(false)}
        onSubmit={handleAddManualBook}
      />
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.gutter,
    paddingVertical: 12,
    borderBottomWidth: spacing.hairline,
    borderBottomColor: colors.outline,
  },
  topBarLabel: { ...typeScale.specimenIndex, color: colors.onSurfaceVariant },
  topBarTitle: { ...typeScale.labelMono, color: colors.onSurface, letterSpacing: 2 },
  topBarCount: { ...typeScale.specimenIndex, color: colors.secondary },

  statsStrip: {
    flexDirection: 'row',
    borderBottomWidth: spacing.hairline,
    borderBottomColor: colors.outline,
    backgroundColor: colors.surfaceLowest,
  },
  statCell: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 10,
    borderRightWidth: spacing.hairline,
    borderRightColor: colors.outlineVariant,
  },
  statCellLast: { borderRightWidth: 0 },
  statLabel: { ...typeScale.specimenIndex, color: colors.outline, marginBottom: 2 },
  statValue: { ...typeScale.labelMono, color: colors.onSurface },
  statValueAccent: { color: colors.secondary },

  actionRow: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: spacing.gutter,
    paddingTop: 12,
  },
  primaryBtn: {
    borderWidth: spacing.hairline,
    borderColor: colors.primary,
    backgroundColor: colors.primary,
    borderRadius: spacing.radius,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  primaryBtnText: { ...typeScale.labelMono, color: colors.onPrimary },
  outlineBtn: {
    borderWidth: spacing.hairline,
    borderColor: colors.outline,
    borderRadius: spacing.radius,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  outlineBtnActive: { borderColor: colors.secondary, backgroundColor: colors.selectedContainer },
  outlineBtnText: { ...typeScale.labelMono, color: colors.onSurface },
  outlineBtnTextActive: { color: colors.secondary },
  btnDisabled: { opacity: 0.4 },

  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: spacing.gutter,
    paddingTop: 10,
  },
  statusText: { ...typeScale.specimenIndex, color: colors.onSurfaceVariant },
  errorText: {
    ...typeScale.specimenIndex,
    color: colors.error,
    paddingHorizontal: spacing.gutter,
    paddingTop: 10,
  },

  discover: {
    paddingHorizontal: spacing.gutter,
    paddingTop: 12,
  },
  searchRowInline: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: spacing.gutter,
    paddingTop: 12,
  },
  search: {
    flex: 1,
    borderWidth: spacing.hairline,
    borderColor: colors.outline,
    borderRadius: spacing.radius,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontFamily: fonts.mono,
    fontSize: 12,
    letterSpacing: 0.6,
    color: colors.onSurface,
    backgroundColor: colors.surfaceLowest,
  },
  clearBtn: {
    fontFamily: fonts.mono,
    fontSize: 18,
    color: colors.outline,
    paddingHorizontal: 4,
  },
  searchBtn: {
    borderWidth: spacing.hairline,
    borderColor: colors.primary,
    backgroundColor: colors.primary,
    borderRadius: spacing.radius,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  searchBtnText: { ...typeScale.labelMono, color: colors.onPrimary },
  resultScroll: { maxHeight: 220, marginTop: 8 },
  resultRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    borderBottomWidth: spacing.hairline,
    borderBottomColor: colors.outlineFaint,
  },
  resultInfo: { flex: 1 },
  resultTitle: { fontFamily: fonts.bodyMedium, fontSize: 15, color: colors.onSurface },
  resultMeta: { ...typeScale.specimenIndex, color: colors.onSurfaceVariant, marginTop: 2 },
  smallBtn: {
    borderWidth: spacing.hairline,
    borderColor: colors.secondary,
    borderRadius: spacing.radius,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  smallBtnText: { ...typeScale.labelMono, color: colors.secondary },

  filterStrip: { maxHeight: 40, marginTop: 10 },
  filterStripContent: { paddingHorizontal: spacing.gutter, gap: 6, alignItems: 'center' },
  filterChip: {
    borderWidth: spacing.hairline,
    borderColor: colors.outlineVariant,
    borderRadius: spacing.radius,
    paddingHorizontal: 10,
    paddingVertical: 5,
    backgroundColor: colors.surfaceLowest,
  },
  filterChipActive: {
    borderColor: colors.secondary,
    backgroundColor: colors.selectedContainer,
  },
  filterChipText: { ...typeScale.specimenIndex, color: colors.onSurfaceVariant },
  filterChipTextActive: { color: colors.secondary, fontFamily: fonts.monoBold },

  shelf: { flex: 1, marginTop: 6 },
  shelfContent: { paddingHorizontal: spacing.gutter, paddingBottom: 32 },
  bookRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 14,
    borderBottomWidth: spacing.hairline,
    borderBottomColor: colors.outlineVariant,
  },
  bookInfo: { flex: 1, gap: 4 },
  bookTitle: { ...typeScale.titleMd, color: colors.onSurface },
  bookMeta: { ...typeScale.specimenIndex, color: colors.onSurfaceVariant },
  bookPages: { ...typeScale.specimenIndex, color: colors.onSurface },
  bookProgressTrack: {
    height: 2,
    backgroundColor: colors.outlineFaint,
    marginTop: 2,
  },
  bookProgressFill: { height: 2, backgroundColor: colors.secondary },
  bookRight: { alignItems: 'flex-end', gap: 6, minWidth: 58 },
  bookProgressLabel: { ...typeScale.labelMono, color: colors.secondary, textAlign: 'right' },
  quickBtn: {
    borderWidth: spacing.hairline,
    borderColor: colors.outline,
    borderRadius: spacing.radius,
    paddingHorizontal: 8,
    paddingVertical: 4,
    backgroundColor: colors.surfaceLowest,
  },
  quickBtnText: { ...typeScale.specimenIndex, color: colors.onSurface },
  continueTag: { ...typeScale.specimenIndex, color: colors.secondary },

  hitsSection: { marginTop: 20, gap: 8 },
  hitsTitle: { ...typeScale.labelMono, color: colors.secondary, letterSpacing: 1.5 },
  hitRow: {
    borderWidth: spacing.hairline,
    borderColor: colors.outlineVariant,
    borderRadius: spacing.radius,
    backgroundColor: colors.surfaceLowest,
    padding: 12,
    gap: 4,
  },
  hitMeta: { ...typeScale.specimenIndex, color: colors.outline },
  hitBody: { ...typeScale.bodySm, color: colors.onSurface },

  empty: { paddingTop: 36 },
  emptyTitle: { ...typeScale.labelMono, color: colors.onSurface, letterSpacing: 2, marginBottom: 8 },
  emptyText: { ...typeScale.bodySm, color: colors.onSurfaceVariant, maxWidth: 340 },
  suggestions: { marginTop: 28 },
  suggestTitle: {
    ...typeScale.labelMono,
    color: colors.onSurface,
    letterSpacing: 2,
    marginBottom: 4,
  },
});
