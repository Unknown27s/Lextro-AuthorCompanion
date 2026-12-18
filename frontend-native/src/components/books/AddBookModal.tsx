/**
 * AddBookModal — add or edit a physical/manual book on the shelf.
 * Matches the Type Foundry hairline aesthetic (no shadows, sharp corners, mono labels).
 */

import React, { useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { buttons, colors, fonts, spacing, typeScale } from '../../theme';
import type { Book, ReadingStatus } from '../../types/books';

export interface BookFormValues {
  title: string;
  author: string;
  pageCount: number;
  currentPage: number;
  status: ReadingStatus;
  initialNote: string;
}

interface AddBookModalProps {
  visible: boolean;
  editing?: Book | null;
  onClose: () => void;
  onSubmit: (values: BookFormValues) => Promise<void> | void;
}

const STATUS_OPTIONS: { key: ReadingStatus; label: string }[] = [
  { key: 'want', label: 'WANT' },
  { key: 'reading', label: 'READING' },
  { key: 'paused', label: 'PAUSED' },
  { key: 'finished', label: 'FINISHED' },
];

function parsePositiveInt(raw: string): number {
  const n = parseInt(raw.replace(/[^0-9]/g, ''), 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function AddBookModal({ visible, editing, onClose, onSubmit }: AddBookModalProps) {
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [pageCount, setPageCount] = useState('');
  const [currentPage, setCurrentPage] = useState('');
  const [status, setStatus] = useState<ReadingStatus>('reading');
  const [initialNote, setInitialNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!visible) return;
    if (editing) {
      setTitle(editing.title);
      setAuthor(editing.author === 'UNKNOWN' ? '' : editing.author);
      setPageCount(editing.pageCount > 0 ? String(editing.pageCount) : '');
      setCurrentPage((editing.currentPage ?? 0) > 0 ? String(editing.currentPage) : '');
      setStatus(editing.status ?? 'reading');
      setInitialNote('');
    } else {
      setTitle('');
      setAuthor('');
      setPageCount('');
      setCurrentPage('');
      setStatus('reading');
      setInitialNote('');
    }
    setError(null);
    setSaving(false);
  }, [visible, editing]);

  const handleSave = async () => {
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError('ENTER A BOOK TITLE');
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await onSubmit({
        title: cleanTitle,
        author: author.trim() || 'UNKNOWN',
        pageCount: parsePositiveInt(pageCount),
        currentPage: parsePositiveInt(currentPage),
        status,
        initialNote: initialNote.trim(),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message.toUpperCase() : 'COULD NOT SAVE BOOK');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
        <View style={styles.topBar}>
          <Text style={styles.topBarLabel}>
            {editing ? '[EDIT BOOK]' : '[ADD PHYSICAL BOOK]'}
          </Text>
          <TouchableOpacity onPress={onClose} style={styles.closeBtn} activeOpacity={0.8}>
            <Text style={styles.closeBtnText}>✕ CLOSE</Text>
          </TouchableOpacity>
        </View>

        <KeyboardAvoidingView
          style={styles.flex}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <ScrollView
            contentContainerStyle={styles.form}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {error && <Text style={styles.errorText}>⚠ {error}</Text>}

            <Text style={styles.label}>TITLE *</Text>
            <TextInput
              style={styles.input}
              value={title}
              onChangeText={setTitle}
              placeholder="e.g. Meditations"
              placeholderTextColor={colors.outline}
              autoCapitalize="words"
              returnKeyType="next"
            />

            <Text style={styles.label}>AUTHOR</Text>
            <TextInput
              style={styles.input}
              value={author}
              onChangeText={setAuthor}
              placeholder="e.g. Marcus Aurelius"
              placeholderTextColor={colors.outline}
              autoCapitalize="words"
              returnKeyType="next"
            />

            <View style={styles.row}>
              <View style={styles.half}>
                <Text style={styles.label}>TOTAL PAGES</Text>
                <TextInput
                  style={styles.input}
                  value={pageCount}
                  onChangeText={setPageCount}
                  placeholder="320"
                  placeholderTextColor={colors.outline}
                  keyboardType="number-pad"
                />
              </View>
              {!editing && (
                <View style={styles.half}>
                  <Text style={styles.label}>CURRENT PAGE</Text>
                  <TextInput
                    style={styles.input}
                    value={currentPage}
                    onChangeText={setCurrentPage}
                    placeholder="0"
                    placeholderTextColor={colors.outline}
                    keyboardType="number-pad"
                  />
                </View>
              )}
            </View>

            <Text style={styles.label}>STATUS</Text>
            <View style={styles.chipRow}>
              {STATUS_OPTIONS.map((opt) => {
                const active = status === opt.key;
                return (
                  <TouchableOpacity
                    key={opt.key}
                    onPress={() => setStatus(opt.key)}
                    style={[styles.chip, active && styles.chipActive]}
                    activeOpacity={0.8}
                  >
                    <Text style={[styles.chipText, active && styles.chipTextActive]}>
                      {opt.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {!editing && (
              <>
                <Text style={styles.label}>FIRST NOTE / ANYTHING (OPTIONAL)</Text>
                <TextInput
                  style={[styles.input, styles.textArea]}
                  value={initialNote}
                  onChangeText={setInitialNote}
                  placeholder="Write anything — a quote, why you started it, thoughts, goals…"
                  placeholderTextColor={colors.outline}
                  multiline
                  textAlignVertical="top"
                />
              </>
            )}

            <TouchableOpacity
              onPress={handleSave}
              disabled={saving}
              style={[buttons.primary, styles.submitBtn, saving && styles.disabled]}
              activeOpacity={0.85}
            >
              <Text style={buttons.primaryText}>
                {saving ? 'SAVING…' : editing ? 'SAVE CHANGES' : '＋ ADD TO SHELF'}
              </Text>
            </TouchableOpacity>
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { flex: 1, backgroundColor: colors.surface },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.gutter,
    paddingVertical: 14,
    backgroundColor: colors.surfaceLowest,
    borderBottomWidth: spacing.hairline,
    borderBottomColor: colors.outline,
  },
  topBarLabel: { ...typeScale.labelMono, color: colors.secondary, letterSpacing: 1.5 },
  closeBtn: {
    borderWidth: spacing.hairline,
    borderColor: colors.outline,
    borderRadius: spacing.radius,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  closeBtnText: { ...typeScale.labelMono, color: colors.onSurface },
  form: { padding: spacing.gutter, paddingBottom: 40 },
  errorText: {
    ...typeScale.specimenIndex,
    color: colors.error,
    borderWidth: spacing.hairline,
    borderColor: colors.error,
    backgroundColor: colors.errorContainer,
    padding: 10,
    marginBottom: 16,
  },
  label: {
    ...typeScale.specimenIndex,
    color: colors.outline,
    letterSpacing: 1.2,
    marginBottom: 6,
    marginTop: 14,
  },
  input: {
    backgroundColor: colors.surfaceLowest,
    borderWidth: spacing.hairline,
    borderColor: colors.outline,
    borderRadius: spacing.radiusSharp,
    paddingHorizontal: 12,
    paddingVertical: 10,
    ...typeScale.bodySm,
    color: colors.onSurface,
  },
  textArea: {
    minHeight: 110,
    paddingTop: 12,
  },
  row: { flexDirection: 'row', gap: 12 },
  half: { flex: 1 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  chip: {
    borderWidth: spacing.hairline,
    borderColor: colors.outline,
    borderRadius: spacing.radius,
    backgroundColor: colors.surfaceLowest,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  chipActive: {
    borderColor: colors.secondary,
    backgroundColor: colors.selectedContainer,
  },
  chipText: { ...typeScale.specimenIndex, color: colors.onSurfaceVariant },
  chipTextActive: { color: colors.secondary, fontFamily: fonts.monoBold },
  submitBtn: { alignItems: 'center', marginTop: 28 },
  disabled: { opacity: 0.5 },
});
