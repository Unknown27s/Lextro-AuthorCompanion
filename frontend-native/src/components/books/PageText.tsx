/**
 * PageText — one page of prose with every word tappable.
 *
 * Words are rendered as inline nested <Text> spans so the paragraph still
 * wraps naturally, while each span keeps its own press target.
 */

import React, { memo, useCallback, useMemo } from 'react';
import { StyleSheet, Text } from 'react-native';
import { colors, fonts } from '../../theme';
import { normalizeToken } from '../../services/bookWordIndex';

interface PageTextProps {
  text: string;
  onWordPress: (word: string) => void;
  activeWord?: string | null;
  fontSize?: number;
}

const WORD_OR_GAP = /([A-Za-z][A-Za-z'-]*)/g;
const STARTS_WITH_LETTER = /^[A-Za-z]/;

const WordSpan = memo(function WordSpan({
  part,
  token,
  active,
  onPress,
}: {
  part: string;
  token: string;
  active: boolean;
  onPress: (word: string) => void;
}) {
  const handlePress = useCallback(() => onPress(token), [onPress, token]);
  return (
    <Text
      style={active ? styles.wordActive : undefined}
      onPress={handlePress}
      suppressHighlighting
    >
      {part}
    </Text>
  );
});

export function PageText({ text, onWordPress, activeWord, fontSize = 19 }: PageTextProps) {
  const parts = useMemo(
    () =>
      text.split(WORD_OR_GAP).map((part) => ({
        part,
        token: STARTS_WITH_LETTER.test(part) ? normalizeToken(part) : null,
      })),
    [text],
  );

  return (
    <Text style={[styles.page, { fontSize, lineHeight: Math.round(fontSize * 1.75) }]}>
      {parts.map(({ part, token }, index) =>
        token ? (
          <WordSpan
            key={index}
            part={part}
            token={token}
            active={activeWord === token}
            onPress={onWordPress}
          />
        ) : (
          <Text key={index}>{part}</Text>
        ),
      )}
    </Text>
  );
}

const styles = StyleSheet.create({
  page: {
    fontFamily: fonts.body,
    color: colors.onSurface,
  },
  wordActive: {
    color: colors.secondary,
    textDecorationLine: 'underline',
  },
});
