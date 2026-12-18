/**
 * BookDetailView — full page-tracking, reading-log, and free-form journal view
 * for any book on the shelf (physical books as well as imported/Gutenberg ebooks).
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { buttons, colors, fonts, frame, spacing, typeScale } from '../../theme';
import { bookTrackerService } from '../../services/bookTrackerService';
import { computeProgress, parseTags } from '../../services/bookTrackerCore';
import { BookCover } from './BookCover';
import { AddBookModal, type BookFormValues } from './AddBookModal';
import type {
  Book,
  BookEntry,
  BookEntryKind,
  ReadingLogEntry,
  ReadingStatus,
} from '../../types/books';

interface BookDetailViewProps {
  book: Book;
  initialEntryPage?: number;
  initialChapterTitle?: string;
  onBack: () => void;
  onBookChanged: (updated: Book) => void;
  onDelete: (book: Book) => void;
  onOpenReader?: (book: Book, startPage?: number) => void;
}

const STATUS_OPTIONS: { key: ReadingStatus; label: string }[] = [
  { key: 'want', label: 'WANT' },
  { key: 'reading', label: 'READING' },
  { key: 'paused', label: 'PAUSED' },
  { key: 'finished', label: 'FINISHED' },
];

const ENTRY_KINDS: { key: BookEntryKind; label: string }[] = [
  { key: 'note', label: 'NOTE' },
  { key: 'quote', label: 'QUOTE' },
  { key: 'thought', label: 'THOUGHT' },
  { key: 'word', label: 'WORD' },
  { key: 'custom', label: 'CUSTOM' },
];

const QUICK_INCREMENTS = [5, 10, 25, 50];

function formatDate(isoOrDate: string): string {
  try {
    const d = isoOrDate.length === 10
      ? new Date(`${isoOrDate}T12:00:00`)
      : new Date(isoOrDate);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }).toUpperCase();
  } catch {
    return isoOrDate;
  }
}

export function BookDetailView({
  book: initialBook,
  initialEntryPage,
  initialChapterTitle,
  onBack,
  onBookChanged,
  onDelete,
  onOpenReader,
}: BookDetailViewProps) {
  const [book, setBook] = useState<Book>(initialBook);
  const [entries, setEntries] = useState<BookEntry[]>([]);
  const [logs, setLogs] = useState<ReadingLogEntry[]>([]);
  const [tab, setTab] = useState<'entries' | 'log'>('entries');

  // Page update state
  const [pageInput, setPageInput] = useState(String(initialBook.currentPage ?? 0));
  const [sessionNote, setSessionNote] = useState('');
  const [updatingPage, setUpdatingPage] = useState(false);

  // Free-form entry composer state
  const [editingEntry, setEditingEntry] = useState<BookEntry | null>(null);
  const [entryKind, setEntryKind] = useState<BookEntryKind>('note');
  const [entryTitle, setEntryTitle] = useState('');
  const [entryPage, setEntryPage] = useState(
    initialEntryPage ? String(initialEntryPage) : ((initialBook.currentPage ?? 0) > 0 ? String(initialBook.currentPage) : ''),
  );
  const [entryTags, setEntryTags] = useState('');
  const [entryBody, setEntryBody] = useState('');
  const [savingEntry, setSavingEntry] = useState(false);

  // Filters
  const [kindFilter, setKindFilter] = useState<BookEntryKind | 'all'>('all');
  const [entryQuery, setEntryQuery] = useState('');
  const [editModalOpen, setEditModalOpen] = useState(false);

  const loadDetails = useCallback(async () => {
    const [latestEntries, latestLogs] = await Promise.all([
      bookTrackerService.listEntries(initialBook.id),
      bookTrackerService.listLogs(initialBook.id),
    ]);
    setEntries(latestEntries);
    setLogs(latestLogs);
  }, [initialBook.id]);

  useEffect(() => {
    setBook(initialBook);
    setPageInput(String(initialBook.currentPage ?? 0));
    void loadDetails();
  }, [initialBook, loadDetails]);

  useEffect(() => {
    if (initialEntryPage) {
      setEntryPage(String(initialEntryPage));
      setTab('entries');
    }
  }, [initialEntryPage]);

  const currentPage = book.currentPage ?? 0;
  const totalPages = book.pageCount;
  const progressPct = Math.round(computeProgress(currentPage, totalPages) * 100);
  const status: ReadingStatus = book.status ?? (currentPage > 0 ? 'reading' : 'want');

  const bookStats = useMemo(() => {
    const loggedPages = logs.reduce((sum, l) => sum + Math.max(0, l.pagesRead), 0);
    const sessions = logs.filter((l) => l.pagesRead > 0).length;
    const avg = sessions > 0 ? Math.round(loggedPages / sessions) : 0;
    return { loggedPages, sessions, avg };
  }, [logs]);

  const filteredEntries = useMemo(() => {
    const needle = entryQuery.trim().toLowerCase();
    return entries.filter((entry) => {
      if (kindFilter !== 'all' && entry.kind !== kindFilter) return false;
      if (!needle) return true;
      return (
        entry.body.toLowerCase().includes(needle) ||
        (entry.title?.toLowerCase().includes(needle) ?? false) ||
        entry.tags.some((t) => t.toLowerCase().includes(needle)) ||
        (entry.pageNumber !== undefined && String(entry.pageNumber).includes(needle))
      );
    });
  }, [entries, kindFilter, entryQuery]);

  const applyPageUpdate = useCallback(
    async (targetPage: number, note?: string) => {
      if (updatingPage) return;
      setUpdatingPage(true);
      try {
        const result = await bookTrackerService.updatePageProgress(book, targetPage, {
          note,
          recordStreak: true,
        });
        setBook(result.book);
        setPageInput(String(result.book.currentPage ?? 0));
        setEntryPage((result.book.currentPage ?? 0) > 0 ? String(result.book.currentPage) : '');
        setSessionNote('');
        onBookChanged(result.book);
        if (result.log) {
          setLogs((prev) => [result.log!, ...prev]);
        }
      } finally {
        setUpdatingPage(false);
      }
    },
    [book, onBookChanged, updatingPage],
  );

  const handleSetPage = () => {
    const parsed = parseInt(pageInput.replace(/[^0-9]/g, ''), 10);
    const next = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    void applyPageUpdate(next, sessionNote);
  };

  const handleStatusChange = async (nextStatus: ReadingStatus) => {
    const updated = await bookTrackerService.updateBook(book.id, { status: nextStatus }, book);
    if (updated) {
      setBook(updated);
      onBookChanged(updated);
    }
  };

  const handleEditBook = async (values: BookFormValues) => {
    const updated = await bookTrackerService.updateBook(
      book.id,
      {
        title: values.title,
        author: values.author,
        pageCount: values.pageCount,
        status: values.status,
      },
      book,
    );
    if (updated) {
      setBook(updated);
      setPageInput(String(updated.currentPage ?? 0));
      onBookChanged(updated);
    }
  };

  const resetComposer = () => {
    setEditingEntry(null);
    setEntryKind('note');
    setEntryTitle('');
    setEntryTags('');
    setEntryBody('');
    setEntryPage(currentPage > 0 ? String(currentPage) : '');
  };

  const handleSaveEntry = async () => {
    const body = entryBody.trim();
    if (!body || savingEntry) return;
    setSavingEntry(true);
    try {
      const parsedPage = parseInt(entryPage.replace(/[^0-9]/g, ''), 10);
      const pageNumber = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : undefined;
      const tags = parseTags(entryTags);

      if (editingEntry) {
        const updated = await bookTrackerService.updateEntry(editingEntry.id, {
          kind: entryKind,
          title: entryTitle,
          body,
          pageNumber,
          tags,
        });
        if (updated) {
          setEntries((prev) => prev.map((e) => (e.id === updated.id ? updated : e)));
        }
      } else {
        const created = await bookTrackerService.addEntry({
          bookId: book.id,
          kind: entryKind,
          title: entryTitle,
          body,
          pageNumber,
          chapterTitle:
            initialChapterTitle && pageNumber === initialEntryPage
              ? initialChapterTitle
              : undefined,
          tags,
        });
        setEntries((prev) => [created, ...prev]);
      }
      resetComposer();
    } finally {
      setSavingEntry(false);
    }
  };

  const startEditEntry = (entry: BookEntry) => {
    setEditingEntry(entry);
    setEntryKind(entry.kind);
    setEntryTitle(entry.title ?? '');
    setEntryPage(entry.pageNumber ? String(entry.pageNumber) : '');
    setEntryTags(entry.tags.join(', '));
    setEntryBody(entry.body);
    setTab('entries');
  };

  const confirmDeleteEntry = (entry: BookEntry) => {
    Alert.alert('DELETE ENTRY', 'Remove this entry permanently?', [
      { text: 'CANCEL', style: 'cancel' },
      {
        text: 'DELETE',
        style: 'destructive',
        onPress: async () => {
          await bookTrackerService.removeEntry(entry.id);
          setEntries((prev) => prev.filter((e) => e.id !== entry.id));
          if (editingEntry?.id === entry.id) resetComposer();
        },
      },
    ]);
  };

  const confirmDeleteLog = (log: ReadingLogEntry) => {
    Alert.alert('DELETE LOG', 'Remove this reading log entry?', [
      { text: 'CANCEL', style: 'cancel' },
      {
        text: 'DELETE',
        style: 'destructive',
        onPress: async () => {
          await bookTrackerService.removeLog(log.id);
          setLogs((prev) => prev.filter((l) => l.id !== log.id));
        },
      },
    ]);
  };

  const hasReadableFile = Boolean(book.fileUri);

  return (
    <View style={styles.container}>
      {/* Top bar */}
      <View style={styles.topBar}>
        <TouchableOpacity onPress={onBack} style={styles.topBtn} activeOpacity={0.8}>
          <Text style={styles.topBtnText}>← SHELF</Text>
        </TouchableOpacity>
        <Text style={styles.topTitle}>[{book.format === 'physical' ? 'PHYSICAL' : book.format.toUpperCase()}]</Text>
        <View style={styles.topActions}>
          <TouchableOpacity onPress={() => setEditModalOpen(true)} style={styles.topBtn} activeOpacity={0.8}>
            <Text style={styles.topBtnText}>EDIT</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => onDelete(book)} style={styles.topBtn} activeOpacity={0.8}>
            <Text style={[styles.topBtnText, styles.dangerText]}>DEL</Text>
          </TouchableOpacity>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Identity plate */}
        <View style={styles.plate}>
          <BookCover uri={book.coverUrl} format={book.format === 'physical' ? 'BOOK' : book.format} />
          <View style={styles.plateInfo}>
            <Text style={styles.bookTitle}>{book.title}</Text>
            <Text style={styles.bookAuthor}>{book.author.toUpperCase()}</Text>
            <View style={styles.statusRow}>
              {STATUS_OPTIONS.map((opt) => {
                const active = status === opt.key;
                return (
                  <TouchableOpacity
                    key={opt.key}
                    onPress={() => void handleStatusChange(opt.key)}
                    style={[styles.statusChip, active && styles.statusChipActive]}
                    activeOpacity={0.8}
                  >
                    <Text style={[styles.statusChipText, active && styles.statusChipTextActive]}>
                      {opt.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        </View>

        {/* Ebook Reader launch */}
        {hasReadableFile && onOpenReader && (
          <TouchableOpacity
            onPress={() => onOpenReader(book, Math.max(0, currentPage - 1))}
            style={[buttons.primary, styles.readBtn]}
            activeOpacity={0.85}
          >
            <Text style={buttons.primaryText}>
              {currentPage > 0
                ? `▶ CONTINUE READING — PAGE ${String(currentPage).padStart(3, '0')}`
                : '▶ START READING'}
            </Text>
          </TouchableOpacity>
        )}

        {/* Page progress tracker */}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Text style={styles.cardOverline}>[ PAGE PROGRESS ]</Text>
            <Text style={styles.progressCount}>
              {totalPages > 0
                ? `PAGE ${String(currentPage).padStart(3, '0')} / ${String(totalPages).padStart(3, '0')} · ${progressPct}%`
                : `PAGE ${String(currentPage).padStart(3, '0')}`}
            </Text>
          </View>
          {totalPages > 0 && (
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${progressPct}%` }]} />
            </View>
          )}
          <View style={styles.pageInputRow}>
            <TextInput
              style={styles.pageInput}
              value={pageInput}
              onChangeText={setPageInput}
              placeholder="Page #"
              placeholderTextColor={colors.outline}
              keyboardType="number-pad"
              returnKeyType="done"
              onSubmitEditing={handleSetPage}
            />
            <TouchableOpacity
              onPress={handleSetPage}
              disabled={updatingPage}
              style={[buttons.primary, styles.updateBtn, updatingPage && styles.disabled]}
              activeOpacity={0.85}
            >
              <Text style={buttons.primaryText}>{updatingPage ? '…' : 'UPDATE'}</Text>
            </TouchableOpacity>
          </View>
          <TextInput
            style={styles.sessionNoteInput}
            value={sessionNote}
            onChangeText={setSessionNote}
            placeholder="Optional session note (e.g. Chapter 4, bedtime read)"
            placeholderTextColor={colors.outline}
          />
          <View style={styles.quickRow}>
            {QUICK_INCREMENTS.map((step) => (
              <TouchableOpacity
                key={step}
                onPress={() => void applyPageUpdate(currentPage + step, sessionNote)}
                disabled={updatingPage}
                style={styles.quickChip}
                activeOpacity={0.8}
              >
                <Text style={styles.quickChipText}>+{step}p</Text>
              </TouchableOpacity>
            ))}
            {totalPages > 0 && currentPage < totalPages && (
              <TouchableOpacity
                onPress={() => void applyPageUpdate(totalPages, sessionNote || 'Finished!')}
                disabled={updatingPage}
                style={[styles.quickChip, styles.quickChipAccent]}
                activeOpacity={0.8}
              >
                <Text style={[styles.quickChipText, styles.quickChipAccentText]}>FINISH</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>

        {/* Per-book telemetry */}
        <View style={styles.statsGrid}>
          <View style={styles.statCell}>
            <Text style={styles.statLabel}>LOGGED</Text>
            <Text style={styles.statValue}>{bookStats.loggedPages}p</Text>
          </View>
          <View style={styles.statCell}>
            <Text style={styles.statLabel}>SESSIONS</Text>
            <Text style={styles.statValue}>{String(bookStats.sessions).padStart(2, '0')}</Text>
          </View>
          <View style={styles.statCell}>
            <Text style={styles.statLabel}>AVG/LOG</Text>
            <Text style={styles.statValue}>{bookStats.avg}p</Text>
          </View>
          <View style={[styles.statCell, styles.statCellLast]}>
            <Text style={styles.statLabel}>ENTRIES</Text>
            <Text style={[styles.statValue, styles.statValueAccent]}>
              {String(entries.length).padStart(2, '0')}
            </Text>
          </View>
        </View>

        {/* Section toggle */}
        <View style={styles.tabs}>
          <TouchableOpacity
            onPress={() => setTab('entries')}
            style={[styles.tabBtn, tab === 'entries' && styles.tabBtnActive]}
            activeOpacity={0.8}
          >
            <Text style={[styles.tabText, tab === 'entries' && styles.tabTextActive]}>
              NOTES & ENTRIES ({entries.length})
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => setTab('log')}
            style={[styles.tabBtn, tab === 'log' && styles.tabBtnActive]}
            activeOpacity={0.8}
          >
            <Text style={[styles.tabText, tab === 'log' && styles.tabTextActive]}>
              READING LOG ({logs.length})
            </Text>
          </TouchableOpacity>
        </View>

        {tab === 'entries' ? (
          <View>
            {/* Quick-add / edit free-form entry */}
            <View style={styles.card}>
              <Text style={styles.cardOverline}>
                {editingEntry ? '[ EDIT ENTRY ]' : '[ ADD ANYTHING ]'}
              </Text>
              <View style={styles.kindRow}>
                {ENTRY_KINDS.map((k) => {
                  const active = entryKind === k.key;
                  return (
                    <TouchableOpacity
                      key={k.key}
                      onPress={() => setEntryKind(k.key)}
                      style={[styles.kindChip, active && styles.kindChipActive]}
                      activeOpacity={0.8}
                    >
                      <Text style={[styles.kindChipText, active && styles.kindChipTextActive]}>
                        {k.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
              <View style={styles.entryMetaRow}>
                <TextInput
                  style={[styles.metaInput, styles.pageMetaInput]}
                  value={entryPage}
                  onChangeText={setEntryPage}
                  placeholder="Page"
                  placeholderTextColor={colors.outline}
                  keyboardType="number-pad"
                />
                <TextInput
                  style={[styles.metaInput, styles.titleMetaInput]}
                  value={entryTitle}
                  onChangeText={setEntryTitle}
                  placeholder="Title / heading (optional)"
                  placeholderTextColor={colors.outline}
                />
              </View>
              <TextInput
                style={styles.entryBodyInput}
                value={entryBody}
                onChangeText={setEntryBody}
                placeholder="Write anything you like — quote, summary, idea, reaction, vocab word…"
                placeholderTextColor={colors.outline}
                multiline
                textAlignVertical="top"
              />
              <TextInput
                style={styles.metaInput}
                value={entryTags}
                onChangeText={setEntryTags}
                placeholder="Tags (comma-separated, e.g. stoicism, quote, craft)"
                placeholderTextColor={colors.outline}
                autoCapitalize="none"
              />
              <View style={styles.composerActions}>
                <TouchableOpacity
                  onPress={handleSaveEntry}
                  disabled={!entryBody.trim() || savingEntry}
                  style={[
                    buttons.primary,
                    styles.saveEntryBtn,
                    (!entryBody.trim() || savingEntry) && styles.disabled,
                  ]}
                  activeOpacity={0.85}
                >
                  <Text style={buttons.primaryText}>
                    {savingEntry ? 'SAVING…' : editingEntry ? 'UPDATE ENTRY' : '＋ SAVE ENTRY'}
                  </Text>
                </TouchableOpacity>
                {editingEntry && (
                  <TouchableOpacity
                    onPress={resetComposer}
                    style={[buttons.outline, styles.cancelEditBtn]}
                    activeOpacity={0.8}
                  >
                    <Text style={buttons.outlineText}>CANCEL</Text>
                  </TouchableOpacity>
                )}
              </View>
            </View>

            {/* Filter bar */}
            {entries.length > 0 && (
              <View style={styles.filterBlock}>
                <TextInput
                  style={styles.filterInput}
                  value={entryQuery}
                  onChangeText={setEntryQuery}
                  placeholder="SEARCH THIS BOOK'S ENTRIES"
                  placeholderTextColor={colors.outline}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <View style={styles.kindRow}>
                  <TouchableOpacity
                    onPress={() => setKindFilter('all')}
                    style={[styles.kindChip, kindFilter === 'all' && styles.kindChipActive]}
                    activeOpacity={0.8}
                  >
                    <Text style={[styles.kindChipText, kindFilter === 'all' && styles.kindChipTextActive]}>
                      ALL
                    </Text>
                  </TouchableOpacity>
                  {ENTRY_KINDS.map((k) => {
                    const active = kindFilter === k.key;
                    return (
                      <TouchableOpacity
                        key={k.key}
                        onPress={() => setKindFilter(k.key)}
                        style={[styles.kindChip, active && styles.kindChipActive]}
                        activeOpacity={0.8}
                      >
                        <Text style={[styles.kindChipText, active && styles.kindChipTextActive]}>
                          {k.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
            )}

            {/* Entries list */}
            {filteredEntries.length === 0 ? (
              <View style={styles.emptyBox}>
                <Text style={styles.emptyTitle}>
                  {entries.length === 0 ? 'NO ENTRIES YET' : 'NO MATCHING ENTRIES'}
                </Text>
                <Text style={styles.emptyText}>
                  {entries.length === 0
                    ? 'Save quotes, thoughts, chapter summaries, vocabulary, or anything worth remembering.'
                    : 'Try clearing the search or filter chips.'}
                </Text>
              </View>
            ) : (
              filteredEntries.map((entry) => (
                <View key={entry.id} style={styles.entryCard}>
                  <View style={styles.entryHeader}>
                    <Text style={styles.entryMeta}>
                      {entry.pageNumber ? `[P.${String(entry.pageNumber).padStart(3, '0')}] · ` : ''}
                      {entry.kind.toUpperCase()} · {formatDate(entry.createdAt)}
                    </Text>
                    <View style={styles.entryActions}>
                      {hasReadableFile && onOpenReader && entry.pageNumber && (
                        <TouchableOpacity
                          onPress={() => onOpenReader(book, Math.max(0, entry.pageNumber! - 1))}
                          hitSlop={6}
                        >
                          <Text style={styles.entryActionLink}>GO</Text>
                        </TouchableOpacity>
                      )}
                      <TouchableOpacity onPress={() => startEditEntry(entry)} hitSlop={6}>
                        <Text style={styles.entryActionText}>EDIT</Text>
                      </TouchableOpacity>
                      <TouchableOpacity onPress={() => confirmDeleteEntry(entry)} hitSlop={6}>
                        <Text style={[styles.entryActionText, styles.dangerText]}>DEL</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                  {entry.title ? <Text style={styles.entryTitle}>{entry.title}</Text> : null}
                  <Text
                    style={[
                      styles.entryBody,
                      entry.kind === 'quote' && styles.entryBodyQuote,
                    ]}
                  >
                    {entry.kind === 'quote' ? `“${entry.body}”` : entry.body}
                  </Text>
                  {entry.tags.length > 0 && (
                    <View style={styles.tagWrap}>
                      {entry.tags.map((tag) => (
                        <View key={tag} style={styles.tagChip}>
                          <Text style={styles.tagText}>#{tag}</Text>
                        </View>
                      ))}
                    </View>
                  )}
                </View>
              ))
            )}
          </View>
        ) : (
          <View>
            {logs.length === 0 ? (
              <View style={styles.emptyBox}>
                <Text style={styles.emptyTitle}>NO READING SESSIONS YET</Text>
                <Text style={styles.emptyText}>
                  Update your page number above (or tap +10p) to start logging pages read and building your streak.
                </Text>
              </View>
            ) : (
              logs.map((log) => (
                <View key={log.id} style={styles.logRow}>
                  <View style={styles.logMain}>
                    <Text style={styles.logDate}>
                      {formatDate(log.date)} · PP {log.fromPage} → {log.toPage}
                    </Text>
                    {log.note ? <Text style={styles.logNote}>{log.note}</Text> : null}
                  </View>
                  <Text style={styles.logDelta}>
                    {log.pagesRead > 0 ? `+${log.pagesRead}p` : 'NOTE'}
                  </Text>
                  <TouchableOpacity
                    onPress={() => confirmDeleteLog(log)}
                    hitSlop={8}
                    style={styles.logDelete}
                  >
                    <Text style={styles.logDeleteText}>×</Text>
                  </TouchableOpacity>
                </View>
              ))
            )}
          </View>
        )}
      </ScrollView>

      <AddBookModal
        visible={editModalOpen}
        editing={book}
        onClose={() => setEditModalOpen(false)}
        onSubmit={handleEditBook}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.surface },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.gutter,
    paddingVertical: 12,
    backgroundColor: colors.surfaceLowest,
    borderBottomWidth: spacing.hairline,
    borderBottomColor: colors.outline,
  },
  topTitle: { ...typeScale.specimenIndex, color: colors.secondary, letterSpacing: 1.5 },
  topActions: { flexDirection: 'row', gap: 12 },
  topBtn: { paddingVertical: 4 },
  topBtnText: { ...typeScale.labelMono, color: colors.onSurface },
  dangerText: { color: colors.error },
  scrollContent: { padding: spacing.gutter, paddingBottom: 48, gap: 14 },

  plate: {
    flexDirection: 'row',
    gap: 14,
    padding: 14,
    ...frame.card,
  },
  plateInfo: { flex: 1, gap: 6 },
  bookTitle: { ...typeScale.titleMd, color: colors.onSurface },
  bookAuthor: { ...typeScale.specimenIndex, color: colors.onSurfaceVariant },
  statusRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 },
  statusChip: {
    borderWidth: spacing.hairline,
    borderColor: colors.outlineVariant,
    borderRadius: spacing.radius,
    paddingHorizontal: 8,
    paddingVertical: 4,
    backgroundColor: colors.surface,
  },
  statusChipActive: {
    borderColor: colors.secondary,
    backgroundColor: colors.selectedContainer,
  },
  statusChipText: { ...typeScale.specimenIndex, color: colors.onSurfaceVariant },
  statusChipTextActive: { color: colors.secondary, fontFamily: fonts.monoBold },

  readBtn: { alignItems: 'center' },

  card: {
    ...frame.card,
    padding: 14,
    gap: 10,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 4,
  },
  cardOverline: { ...typeScale.specimenIndex, color: colors.secondary, letterSpacing: 1.2 },
  progressCount: { ...typeScale.specimenIndex, color: colors.onSurface },
  progressTrack: {
    height: 3,
    backgroundColor: colors.outlineFaint,
  },
  progressFill: {
    height: 3,
    backgroundColor: colors.secondary,
  },
  pageInputRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  pageInput: {
    flex: 1,
    borderWidth: spacing.hairline,
    borderColor: colors.outline,
    backgroundColor: colors.surface,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontFamily: fonts.monoMedium,
    fontSize: 14,
    color: colors.onSurface,
  },
  updateBtn: { paddingVertical: 10, paddingHorizontal: 18 },
  sessionNoteInput: {
    borderWidth: spacing.hairline,
    borderColor: colors.outlineVariant,
    backgroundColor: colors.surface,
    paddingHorizontal: 12,
    paddingVertical: 8,
    ...typeScale.bodySm,
    color: colors.onSurface,
  },
  quickRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  quickChip: {
    borderWidth: spacing.hairline,
    borderColor: colors.outline,
    borderRadius: spacing.radius,
    paddingHorizontal: 12,
    paddingVertical: 7,
    backgroundColor: colors.surfaceLowest,
  },
  quickChipText: { ...typeScale.labelMono, color: colors.onSurface },
  quickChipAccent: { borderColor: colors.secondary, backgroundColor: colors.selectedContainer },
  quickChipAccentText: { color: colors.secondary },

  statsGrid: {
    flexDirection: 'row',
    ...frame.card,
  },
  statCell: {
    flex: 1,
    paddingVertical: 12,
    alignItems: 'center',
    borderRightWidth: spacing.hairline,
    borderRightColor: colors.outlineVariant,
  },
  statCellLast: { borderRightWidth: 0 },
  statLabel: { ...typeScale.specimenIndex, color: colors.outline, marginBottom: 4 },
  statValue: { ...typeScale.labelMono, color: colors.onSurface },
  statValueAccent: { color: colors.secondary },

  tabs: { flexDirection: 'row', gap: 8 },
  tabBtn: {
    flex: 1,
    alignItems: 'center',
    borderWidth: spacing.hairline,
    borderColor: colors.outline,
    borderRadius: spacing.radius,
    backgroundColor: colors.surfaceLowest,
    paddingVertical: 10,
  },
  tabBtnActive: {
    borderColor: colors.secondary,
    backgroundColor: colors.selectedContainer,
  },
  tabText: { ...typeScale.specimenIndex, color: colors.onSurfaceVariant },
  tabTextActive: { color: colors.secondary, fontFamily: fonts.monoBold },

  kindRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  kindChip: {
    borderWidth: spacing.hairline,
    borderColor: colors.outlineVariant,
    borderRadius: spacing.radius,
    paddingHorizontal: 9,
    paddingVertical: 5,
    backgroundColor: colors.surface,
  },
  kindChipActive: {
    borderColor: colors.secondary,
    backgroundColor: colors.selectedContainer,
  },
  kindChipText: { ...typeScale.specimenIndex, color: colors.onSurfaceVariant },
  kindChipTextActive: { color: colors.secondary, fontFamily: fonts.monoBold },

  entryMetaRow: { flexDirection: 'row', gap: 8 },
  metaInput: {
    borderWidth: spacing.hairline,
    borderColor: colors.outlineVariant,
    backgroundColor: colors.surface,
    paddingHorizontal: 10,
    paddingVertical: 8,
    ...typeScale.bodySm,
    color: colors.onSurface,
  },
  pageMetaInput: { width: 82, fontFamily: fonts.mono },
  titleMetaInput: { flex: 1 },
  entryBodyInput: {
    borderWidth: spacing.hairline,
    borderColor: colors.outline,
    backgroundColor: colors.surface,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 92,
    ...typeScale.bodySm,
    color: colors.onSurface,
  },
  composerActions: { flexDirection: 'row', gap: 8 },
  saveEntryBtn: { flex: 1, alignItems: 'center', paddingVertical: 10 },
  cancelEditBtn: { paddingVertical: 10, paddingHorizontal: 16 },
  disabled: { opacity: 0.45 },

  filterBlock: { gap: 8, marginTop: 12 },
  filterInput: {
    borderWidth: spacing.hairline,
    borderColor: colors.outline,
    backgroundColor: colors.surfaceLowest,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontFamily: fonts.mono,
    fontSize: 12,
    color: colors.onSurface,
  },

  emptyBox: {
    ...frame.card,
    padding: 20,
    marginTop: 12,
    alignItems: 'center',
  },
  emptyTitle: { ...typeScale.labelMono, color: colors.onSurfaceVariant, marginBottom: 6 },
  emptyText: { ...typeScale.bodySm, color: colors.outline, textAlign: 'center' },

  entryCard: {
    ...frame.card,
    padding: 14,
    marginTop: 10,
    gap: 6,
  },
  entryHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  entryMeta: { ...typeScale.specimenIndex, color: colors.outline, flex: 1 },
  entryActions: { flexDirection: 'row', gap: 12 },
  entryActionText: { ...typeScale.specimenIndex, color: colors.onSurfaceVariant },
  entryActionLink: { ...typeScale.specimenIndex, color: colors.secondary, fontFamily: fonts.monoBold },
  entryTitle: { ...typeScale.bodySmMedium, color: colors.onSurface },
  entryBody: { ...typeScale.bodySm, color: colors.onSurface, lineHeight: 20 },
  entryBodyQuote: { fontStyle: 'italic' },
  tagWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 },
  tagChip: {
    borderWidth: spacing.hairline,
    borderColor: colors.outlineVariant,
    borderRadius: spacing.radius,
    paddingHorizontal: 7,
    paddingVertical: 2,
    backgroundColor: colors.surface,
  },
  tagText: { ...typeScale.specimenIndex, color: colors.secondary },

  logRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    ...frame.card,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginTop: 8,
  },
  logMain: { flex: 1, gap: 2 },
  logDate: { ...typeScale.labelMono, color: colors.onSurface },
  logNote: { ...typeScale.bodySm, color: colors.onSurfaceVariant },
  logDelta: { ...typeScale.labelMono, color: colors.secondary },
  logDelete: { paddingHorizontal: 4 },
  logDeleteText: { fontFamily: fonts.mono, fontSize: 18, color: colors.outline },
});
