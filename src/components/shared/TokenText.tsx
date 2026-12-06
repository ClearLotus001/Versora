// src/components/TokenText.tsx
import { memo, useMemo, type CSSProperties } from 'react';
import type { Token } from '@/types';
import { getThemeTokensSnapshot, makeTokenColors } from '@/theme';
import { useTheme } from '@/context/theme';
import { resolveTextBackgroundSamples, resolveTextForegroundColor } from '@/utils/diff/textContrast';

export interface TokenSearchRange {
  start: number;
  end: number;
  active?: boolean;
}

export const EMPTY_SEARCH_RANGES: TokenSearchRange[] = [];
const EMPTY_BACKGROUND_LAYERS: readonly (string | undefined)[] = [];

interface TokenTextProps {
  tokens: Token[];
  charSpans?: { highlight: boolean; text: string }[] | null;
  hlBg?: string | undefined;
  searchRanges?: TokenSearchRange[] | undefined;
  searchHlBg?: string | undefined;
  activeSearchHlBg?: string | undefined;
  selectionRanges?: TokenSearchRange[] | undefined;
  selectionHlBg?: string | undefined;
  selectionTextColor?: string | undefined;
  /** Existing row/content surfaces, ordered from back to front. */
  backgroundLayers?: readonly (string | undefined)[] | undefined;
  /** Logical selection is painted beneath character and search highlights. */
  selectionUnderlay?: string | undefined;
  showWhitespace?: boolean | undefined;
}

interface AnnotatedSegment {
  text: string;
  color: string;
  fontStyle: number | null;
  diffHighlighted: boolean;
  searchHighlighted: boolean;
  activeSearch: boolean;
  selectionHighlighted: boolean;
}

function toBackgroundImageLayer(layer: string) {
  return /(?:gradient|url)\(/i.test(layer)
    ? layer
    : `linear-gradient(180deg, ${layer} 0%, ${layer} 100%)`;
}

function composeBackgroundLayers(...layers: Array<string | undefined>) {
  const resolvedLayers = layers.filter((layer): layer is string => Boolean(layer));
  return resolvedLayers.length > 0
    ? resolvedLayers.map(toBackgroundImageLayer).join(', ')
    : undefined;
}

function buildDiffTextHighlightBackground(highlight: string | undefined) {
  if (!highlight) return undefined;

  const softFill = `linear-gradient(180deg,
    ${highlight} 0%,
    ${highlight} 100%)`;
  const emphasisEdge = `linear-gradient(180deg,
    transparent 0 calc(100% - 2px),
    ${highlight} calc(100% - 2px) 100%)`;

  return `${emphasisEdge}, ${softFill}`;
}

function resolveFontStyle(fontStyle: number | null | undefined) {
  if (fontStyle == null || fontStyle <= 0) return undefined;

  return {
    fontStyle: (fontStyle & 1) !== 0 ? 'italic' : undefined,
    fontWeight: (fontStyle & 2) !== 0 ? 700 : undefined,
    textDecorationLine: [
      (fontStyle & 4) !== 0 ? 'underline' : '',
      (fontStyle & 8) !== 0 ? 'line-through' : '',
    ].filter(Boolean).join(' ') || undefined,
  };
}

const TokenText = memo(({
  tokens,
  charSpans,
  hlBg,
  searchRanges = EMPTY_SEARCH_RANGES,
  searchHlBg,
  activeSearchHlBg,
  selectionRanges = EMPTY_SEARCH_RANGES,
  selectionHlBg,
  selectionTextColor,
  backgroundLayers = EMPTY_BACKGROUND_LAYERS,
  selectionUnderlay,
  showWhitespace = false,
}: TokenTextProps) => {
  const themeKey = useTheme();
  const colors = useMemo(() => makeTokenColors(themeKey), [themeKey]);
  const theme = useMemo(() => getThemeTokensSnapshot(themeKey), [themeKey]);
  const baseBackgroundSamples = useMemo(() => resolveTextBackgroundSamples(theme, backgroundLayers), [theme, backgroundLayers]);
  const annotatedSegments = useMemo<AnnotatedSegment[] | null>(() => {
    if (
      searchRanges.length === 0
      && selectionRanges.length === 0
      && (!charSpans || charSpans.length === 0)
      && !showWhitespace
    ) return null;

    const content = (charSpans?.map((span) => span.text).join('') ?? tokens.map((token) => token.text).join(''));
    if (!content) return null;

    const length = content.length;
    const boundaries = new Set<number>([0, length]);
    const tokenRuns: Array<{ start: number; end: number; color: string; fontStyle: number | null }> = [];
    let offset = 0;
    for (const token of tokens) {
      if (offset >= length) break;
      const end = Math.min(length, offset + token.text.length);
      if (end > offset) {
        tokenRuns.push({
          start: offset,
          end,
          color: token.color ?? colors[token.type] ?? colors.plain,
          fontStyle: token.fontStyle ?? null,
        });
        boundaries.add(offset);
        boundaries.add(end);
      }
      offset = end;
    }

    const diffRuns: Array<{ start: number; end: number }> = [];
    if (charSpans && charSpans.length > 0) {
      offset = 0;
      for (const span of charSpans) {
        if (offset >= length) break;
        const end = Math.min(length, offset + span.text.length);
        if (span.highlight && end > offset) {
          diffRuns.push({ start: offset, end });
          boundaries.add(offset);
          boundaries.add(end);
        }
        offset = end;
      }
    }

    const clampedSearchRanges: Array<{ start: number; end: number; active: boolean }> = [];
    for (const range of searchRanges) {
      const start = Math.max(0, Math.min(length, range.start));
      const end = Math.max(start, Math.min(length, range.end));
      if (end > start) {
        clampedSearchRanges.push({ start, end, active: Boolean(range.active) });
        boundaries.add(start);
        boundaries.add(end);
      }
    }

    const clampedSelectionRanges: Array<{ start: number; end: number }> = [];
    for (const range of selectionRanges) {
      const start = Math.max(0, Math.min(length, range.start));
      const end = Math.max(start, Math.min(length, range.end));
      if (end > start) {
        clampedSelectionRanges.push({ start, end });
        boundaries.add(start);
        boundaries.add(end);
      }
    }

    const sortedBoundaries = Array.from(boundaries).sort((a, b) => a - b);
    const segments: AnnotatedSegment[] = [];
    let tokenCursor = 0;
    let diffCursor = 0;

    for (let index = 0; index < sortedBoundaries.length - 1; index += 1) {
      const start = sortedBoundaries[index]!;
      const end = sortedBoundaries[index + 1]!;
      if (end <= start) continue;

      while (tokenCursor < tokenRuns.length && tokenRuns[tokenCursor]!.end <= start) tokenCursor += 1;
      const activeToken = tokenCursor < tokenRuns.length && tokenRuns[tokenCursor]!.start <= start
        ? tokenRuns[tokenCursor]!
        : null;
      const nextColor = activeToken ? activeToken.color : colors.plain;
      const nextFontStyle = activeToken ? activeToken.fontStyle : null;

      while (diffCursor < diffRuns.length && diffRuns[diffCursor]!.end <= start) diffCursor += 1;
      const nextDiff = diffCursor < diffRuns.length && diffRuns[diffCursor]!.start <= start;

      let nextSearch = false;
      let nextActive = false;
      for (const range of clampedSearchRanges) {
        if (range.start <= start && range.end >= end) {
          nextSearch = true;
          if (range.active) nextActive = true;
        }
      }

      let nextSelection = false;
      for (const range of clampedSelectionRanges) {
        if (range.start <= start && range.end >= end) {
          nextSelection = true;
          break;
        }
      }

      const prev = segments[segments.length - 1];
      if (
        prev
        && prev.color === nextColor
        && prev.fontStyle === nextFontStyle
        && prev.diffHighlighted === nextDiff
        && prev.searchHighlighted === nextSearch
        && prev.activeSearch === nextActive
        && prev.selectionHighlighted === nextSelection
      ) {
        prev.text += content.slice(start, end);
      } else {
        segments.push({
          text: content.slice(start, end),
          color: nextColor,
          fontStyle: nextFontStyle,
          diffHighlighted: nextDiff,
          searchHighlighted: nextSearch,
          activeSearch: nextActive,
          selectionHighlighted: nextSelection,
        });
      }
    }

    return segments;
  }, [charSpans, colors, searchRanges, selectionRanges, showWhitespace, tokens]);

  if (annotatedSegments) {
    return (
      <>
        {annotatedSegments.map((segment, index) => {
          const isSelectionOnly = segment.selectionHighlighted && !segment.searchHighlighted && !segment.activeSearch;
          const diffBackground = segment.diffHighlighted ? buildDiffTextHighlightBackground(hlBg) : undefined;
          const selectionBackground = segment.selectionHighlighted ? selectionHlBg : undefined;
          const searchBackground = segment.activeSearch
            ? activeSearchHlBg
            : segment.searchHighlighted
              ? searchHlBg
              : undefined;
          const background = composeBackgroundLayers(searchBackground, selectionBackground, diffBackground);
          const syntaxColor = segment.diffHighlighted || isSelectionOnly
            ? segment.color
            : segment.selectionHighlighted && selectionTextColor
              ? selectionTextColor
              : segment.color;
          const foregroundColor = resolveTextForegroundColor(syntaxColor, theme, resolveTextBackgroundSamples(theme, [
            ...backgroundLayers,
            segment.selectionHighlighted ? selectionUnderlay : undefined,
            segment.diffHighlighted ? hlBg : undefined,
            selectionBackground,
            searchBackground,
          ]));
          const style: CSSProperties = {
            color: foregroundColor,
            WebkitTextFillColor: foregroundColor,
            borderRadius: background && !isSelectionOnly ? 2 : undefined,
            background,
            backgroundClip: background ? 'padding-box' : undefined,
            WebkitBoxDecorationBreak: background ? 'clone' : undefined,
            boxDecorationBreak: background ? 'clone' : undefined,
            padding: background && !isSelectionOnly ? '0 1px' : undefined,
            ...resolveFontStyle(segment.fontStyle),
          };
          const revealWhitespace = showWhitespace || segment.selectionHighlighted;
          const renderedText = revealWhitespace
            ? segment.text.replace(/ /g, '·')
            : segment.text;
          const containsVisibleWhitespace = revealWhitespace && segment.text.includes(' ');
          return background ? (
            <mark
              key={index}
              data-diff-char-highlight={segment.diffHighlighted ? 'true' : undefined}
              data-selection-whitespace={segment.selectionHighlighted && containsVisibleWhitespace ? 'true' : undefined}
              data-visible-whitespace={containsVisibleWhitespace ? 'true' : undefined}
              style={style}>
              {renderedText}
            </mark>
          ) : (
            <span
              key={index}
              data-visible-whitespace={containsVisibleWhitespace ? 'true' : undefined}
              style={{ color: foregroundColor, ...resolveFontStyle(segment.fontStyle) }}>
              {renderedText}
            </span>
          );
        })}
      </>
    );
  }

  return (
    <>
      {tokens.map((tok, i) => (
        <span
          key={i}
          style={{
            color: resolveTextForegroundColor(
              tok.color ?? colors[tok.type] ?? colors.plain,
              theme,
              baseBackgroundSamples,
            ),
            ...resolveFontStyle(tok.fontStyle),
          }}>
          {tok.text}
        </span>
      ))}
    </>
  );
});

export default TokenText;
