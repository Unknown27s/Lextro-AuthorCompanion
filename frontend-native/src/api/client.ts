/**
 * API Client & Local Storage API (React Native)
 *
 * Ported from web version. Key changes:
 * - VocabItem re-exported from centralized types (no local duplicate)
 * - localStorage replaced with polyfill from utils/storage
 * - storageService (RN version) handles async caching
 * - wordLoadingService (RN version) handles dictionary lookups
 * - All business logic preserved exactly
 */

import axios from 'axios';
import { wordLoadingService } from '../services/wordLoadingService';
import { sqliteService } from '../services/sqliteService';
import { storageService } from '../services/storageService';
import { localStorage as localStoragePolyfill } from '../utils/storage';
import { VocabItem, FeedResponse, UserVocabItem } from '../types';

// Re-export for backward compatibility with code that imports from api/client
export type { VocabItem, FeedResponse };

// ✅ FREE Dictionary API - https://dictionaryapi.dev/ (no auth required!)
const DICTIONARY_API = 'https://api.dictionaryapi.dev/api/v2/entries/en';

export const dictionaryClient = axios.create({
  baseURL: DICTIONARY_API,
  headers: {
    'Content-Type': 'application/json',
  },
});

/**
 * Dictionary API — 3-tier lookup: cache → offline dictionary → online API
 */
export const dictionaryApi = {
  getWord: async (word: string): Promise<any> => {
    const normalizedWord = word.toLowerCase().trim();

    if (!normalizedWord) {
      throw new Error('Word cannot be empty');
    }

    // 1. Prebuilt SQLite dictionary (primary-key lookup with in-memory LRU cache;
    //    avoids AsyncStorage bloat for offline words).
    try {
      const sqliteWord = await sqliteService.getWord(normalizedWord);
      if (sqliteWord) {
        // Rebuild the dual shape transformToVocabItem expects.
        return {
          ...sqliteWord,
          meanings: [
            {
              partOfSpeech: sqliteWord.pos,
              definitions: [
                {
                  definition: sqliteWord.definition,
                  synonyms: sqliteWord.synonyms,
                  antonyms: sqliteWord.antonyms,
                },
              ],
            },
          ],
        };
      }
    } catch (error) {
      console.warn('[api] SQLite dictionary lookup failed:', error);
    }

    // 2. Check AsyncStorage cache (stores previously fetched online entries).
    try {
      const cachedData = await storageService.getItem(
        `word_${normalizedWord}`,
      );
      if (cachedData) {
        console.log('[api] Found in cache:', normalizedWord);
        return cachedData;
      }
    } catch (error) {
      console.warn('[api] Failed to access cache:', error);
    }

    // 3. Check local indexed dictionary (fallback when SQLite misses/unavailable).
    try {
      const wordData = await wordLoadingService.getWord(normalizedWord);
      if (wordData) {
        console.log(
          '[api] Found in offline dictionary:',
          normalizedWord,
        );
        return wordData;
      }
    } catch (error) {
      console.warn(
        '[api] Failed to load offline dictionary:',
        error,
      );
    }

    // 4. Fallback to online API
    try {
      console.log('[api] Fetching from API:', normalizedWord);
      const response = await dictionaryClient.get(
        `/${encodeURIComponent(normalizedWord)}`,
      );
      if (!response.data || response.data.length === 0) {
        throw new Error('Word not found');
      }

      const apiData = response.data[0];
      await storageService.setItem(
        `word_${normalizedWord}`,
        apiData,
        30,
      );
      return apiData;
    } catch (error) {
      console.error('[api] Dictionary lookup failed:', error);
      throw error;
    }
  },

  transformToVocabItem: (data: any, word: string): VocabItem => {
    const meaning = data.meanings?.[0];
    const definition = meaning?.definitions?.[0];
    const source = data.source || data.category || 'offline';

    return {
      id: word.toLowerCase(),
      word: word.toLowerCase(),
      pos: meaning?.partOfSpeech || 'unknown',
      difficulty: 'medium',
      definition: definition?.definition || 'No definition available',
      example_corpus: definition?.example || '',
      ai_example: `"${word}" is widely used in professional contexts.`,
      synonyms: meaning?.synonyms || [],
      antonyms: [],
      relatedWords: [],
      tags: source ? [source] : ['offline'],
      created_at: new Date().toISOString(),
      isTracked: false,
    };
  },

  getWordSource: async (
    word: string,
  ): Promise<'offline' | 'cache' | 'online' | 'unknown'> => {
    const normalizedWord = word.toLowerCase().trim();

    try {
      const cachedData = await storageService.getItem(
        `word_${normalizedWord}`,
      );
      if (cachedData) {
        return 'cache';
      }
    } catch (error) {
      console.warn('[api] Failed to check cache:', error);
    }

    try {
      const offlineWord = await wordLoadingService.getWord(normalizedWord);
      if (offlineWord) {
        return 'offline';
      }
    } catch (error) {
      console.warn(
        '[api] Failed to check offline dictionary:',
        error,
      );
    }

    return 'unknown';
  },

  getWordsByCategory: async (category: string): Promise<string[]> => {
    return wordLoadingService.getWordsByCategory(category);
  },

  searchInCategory: async (
    searchTerm: string,
    category: string,
  ): Promise<any[]> => {
    const words = await wordLoadingService.getWordsByCategory(category);
    const normalizedTerm = searchTerm.toLowerCase().trim();

    return words
      .filter((word) => word.includes(normalizedTerm))
      .slice(0, 10)
      .map((word) => ({
        word,
        definition: 'See word details for full definition',
      }));
  },

  getWordCategory: async (word: string): Promise<string | null> => {
    const wordData = await dictionaryApi.getWord(word);
    return wordData?.tags?.[0] || null;
  },

  clearCache: async (): Promise<void> => {
    await storageService.clear();
    await wordLoadingService.clearCache();
    console.log('[api] Dictionary cache cleared');
  },
};

let cachedUserVocabRaw: string | null = null;
let cachedUserVocab: UserVocabItem[] | null = null;

function setUserVocabStorage(items: UserVocabItem[]): void {
  const raw = JSON.stringify(items);
  cachedUserVocabRaw = raw;
  cachedUserVocab = items;
  localStoragePolyfill.setItem('userVocab', raw);
}

/**
 * Local Storage API — now uses the localStorage polyfill for RN compatibility.
 * Preserves the exact same synchronous API surface as the web version.
 */
export const localStorageApi = {
  getUserVocab: (): UserVocabItem[] => {
    const data = localStoragePolyfill.getItem('userVocab');
    if (!data) {
      cachedUserVocabRaw = null;
      cachedUserVocab = null;
      return [];
    }
    if (data === cachedUserVocabRaw && cachedUserVocab !== null) {
      return cachedUserVocab;
    }

    try {
      const parsed = JSON.parse(data);
      const items: UserVocabItem[] = Array.isArray(parsed)
        ? parsed
            .map((item: any) => ({
              id: item.id,
              vocab_item_id: item.vocab_item_id,
              vocab_item: item.vocab_item,
              status: item.status as 'saved' | 'learning' | 'mastered',
              practice_score: item.practice_score,
              added_at: item.added_at,
            }))
            .filter(
              (item: UserVocabItem) =>
                item?.vocab_item?.word && item?.vocab_item_id,
            )
        : [];
      cachedUserVocabRaw = data;
      cachedUserVocab = items;
      return items;
    } catch {
      return [];
    }
  },

  saveVocab: (
    vocabItemId: string,
    vocabItem: VocabItem,
    status: 'saved' | 'learning' | 'mastered' = 'saved',
  ): UserVocabItem => {
    const userVocab = [...localStorageApi.getUserVocab()];
    const existingIndex = userVocab.findIndex(
      (uv) => uv.vocab_item_id === vocabItemId,
    );

    let saved: UserVocabItem;
    if (existingIndex >= 0) {
      saved = { ...userVocab[existingIndex], status };
      userVocab[existingIndex] = saved;
    } else {
      saved = {
        id: `${vocabItemId}-${Date.now()}`,
        vocab_item_id: vocabItemId,
        vocab_item: vocabItem,
        status,
        practice_score: 0,
        added_at: new Date().toISOString(),
      };
      userVocab.push(saved);
    }

    setUserVocabStorage(userVocab);

    // Also sync to storage service in background
    storageService
      .addToSyncQueue('save_vocab', {
        vocab_item_id: vocabItemId,
        vocab_item: vocabItem,
        status,
      })
      .catch(console.warn);

    return saved;
  },

  removeVocab: (userVocabId: string): void => {
    const userVocab = localStorageApi
      .getUserVocab()
      .filter((uv) => uv.id !== userVocabId);
    setUserVocabStorage(userVocab);

    storageService
      .addToSyncQueue('delete_vocab', { user_vocab_id: userVocabId })
      .catch(console.warn);
  },

  updatePracticeScore: (
    userVocabId: string,
    isCorrect: boolean,
  ): void => {
    const userVocab = [...localStorageApi.getUserVocab()];
    const index = userVocab.findIndex((uv) => uv.id === userVocabId);
    if (index >= 0) {
      const item = userVocab[index];
      userVocab[index] = {
        ...item,
        practice_score:
          item.practice_score * 0.8 + (isCorrect ? 1 : 0) * 0.2,
      };
      setUserVocabStorage(userVocab);
    }
  },

  getPracticeStats: (vocabItemId: string): any => {
    const results = localStoragePolyfill.getItem(
      `practice_${vocabItemId}`,
    );
    const attempts = results ? JSON.parse(results) : [];
    const correctCount = attempts.filter((a: any) => a.correct).length;

    return {
      totalAttempts: attempts.length,
      correctAttempts: correctCount,
      successRate:
        attempts.length > 0
          ? (correctCount / attempts.length) * 100
          : 0,
    };
  },

  addPracticeAttempt: (
    vocabItemId: string,
    correct: boolean,
  ): void => {
    const key = `practice_${vocabItemId}`;
    const results = localStoragePolyfill.getItem(key);
    const attempts = results ? JSON.parse(results) : [];
    attempts.push({
      correct,
      timestamp: new Date().toISOString(),
    });
    localStoragePolyfill.setItem(
      key,
      JSON.stringify(attempts.slice(-100)),
    );
  },
};
