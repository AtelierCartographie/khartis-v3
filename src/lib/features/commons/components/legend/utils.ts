import { m } from '$lib/paraglide/messages';
import {
  formatValue,
  isSingularCount
} from '$lib/features/commons/utils/format.utils';
import {
  clampFontSize,
  resolveFontFamilyStack
} from '$lib/features/step-toolbar/fonts.constants';
import { PRINT_STANDARD_TOKENS } from '$lib/features/commons/utils/layout-sizing.utils';
import Textbox from '@borgar/textbox';
import { bisectRight } from 'd3-array';

export type ScaleFn = (value: number) => number;

export interface MagnitudeResult {
  order: number;
  integers: number;
  decimals: number | null;
}

export interface LegendSvgDefinition {
  markup: string;
  width: number;
  height: number;
}

export interface CommonLegendTextOptions {
  title?: string | null;
  subtitle?: string | null;
  note?: string | null;
  fontSize?: number;
  fontFamily?: string;
  /**
   * Width the user set the legend to, in legend units: the block is never
   * narrower, so its title wraps less.
   */
  minWidth?: number;
}

export interface RenderedLegendTextBlock {
  markup: string;
  height: number;
}

export interface RenderLegendHeaderOptions {
  title?: string | null;
  subtitle?: string | null;
  x: number;
  y: number;
  maxWidth: number;
  titleSize: number;
  subtitleSize: number;
  fontFamily?: string;
  gap?: number;
  titleFont?: string;
  subtitleFont?: string;
}

export interface RenderLegendNoteOptions {
  note?: string | null;
  x: number;
  y: number;
  maxWidth: number;
  noteSize: number;
  fontFamily?: string;
  noteFont?: string;
}

/**
 * A categorical legend must mirror the map, so nothing is dropped at the
 * cardinalities cartography actually uses: world countries (~200) and French
 * départements (101) both stay complete. Past that the palette repeats, the
 * rows outgrow any page, and the markup stops being worth rendering, so the
 * remainder collapses into a single counted row.
 */
/** Size of a legend title for the legend text size `fontSize`. */
export function legendTitleFontSize(fontSize: number): number {
  return Math.round(fontSize * 1.16);
}

export const MAX_LEGEND_CATEGORIES = 200;

export function splitLegendOverflow<T>(items: T[]): {
  items: T[];
  overflowLabel: string | null;
} {
  if (items.length <= MAX_LEGEND_CATEGORIES) {
    return { items, overflowLabel: null };
  }

  return {
    items: items.slice(0, MAX_LEGEND_CATEGORIES),
    overflowLabel: (isSingularCount(items.length - MAX_LEGEND_CATEGORIES)
      ? m.categories_hidden_count_one
      : m.categories_hidden_count)({
      count: formatValue(items.length - MAX_LEGEND_CATEGORIES)
    })
  };
}

/** Share of the default gap kept between two legend entries, from 0 to 1. */
export function clampEntrySpacing(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value)
    ? Math.max(0, Math.min(1, value))
    : 1;
}

export function escapeSvgText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function escapeSvgAttribute(value: string): string {
  return escapeSvgText(value).replace(/"/g, '&quot;');
}

// Entries a hovered map feature can point at carry this attribute, so the map
// overlay can bring the matching entry forward without redrawing the legend.
export const LEGEND_ENTRY_ATTRIBUTE = 'data-legend-entry';
export const MISSING_LEGEND_ENTRY = 'missing';

export function classLegendEntry(classIndex: number): string {
  return `class:${classIndex}`;
}

export function categoryLegendEntry(category: string): string {
  return `category:${category}`;
}

export function wrapLegendEntry(
  entryKey: string | undefined,
  markup: string
): string {
  return entryKey
    ? `<g ${LEGEND_ENTRY_ATTRIBUTE}="${escapeSvgAttribute(entryKey)}">${markup}</g>`
    : markup;
}

export function createLegendSvg(svg: LegendSvgDefinition): LegendSvgDefinition;
export function createLegendSvg(
  markup: string,
  width?: number,
  height?: number
): LegendSvgDefinition;
export function createLegendSvg(
  input: LegendSvgDefinition | string,
  width = 0,
  height = 0
): LegendSvgDefinition {
  if (typeof input !== 'string') {
    return input;
  }

  return {
    markup: input,
    width: Number.isFinite(width) ? width : 0,
    height: Number.isFinite(height) ? height : 0
  };
}

const LEGEND_REFERENCE_FONT_SIZE = 12;

// Every legend metric is expressed as its value at the reference font size, so
// the whole drawing scales with the body text the user picked instead of
// freezing below it.
export function scaleLegendMetric(
  referenceValue: number,
  fontSize: number
): number {
  return Math.max(
    1,
    Math.round((referenceValue * fontSize) / LEGEND_REFERENCE_FONT_SIZE)
  );
}

export function resolveLegendFontFamily(fontFamily?: string): string {
  return resolveFontFamilyStack(fontFamily);
}

export function createLegendFont(options: {
  fontSize: number;
  fontFamily?: string;
  lineHeight?: number;
  weight?: 'bold';
}): string {
  const { lineHeight, weight } = options;
  const fontSize = clampFontSize(
    options.fontSize,
    PRINT_STANDARD_TOKENS.legend.fontSize
  );
  const fontFamily = resolveLegendFontFamily(options.fontFamily);
  const size = lineHeight ? `${fontSize}px/${lineHeight}px` : `${fontSize}px`;

  return `${weight ? `${weight} ` : ''}${size} ${fontFamily}`;
}

export function createLegendCanvasRect(width: number, height: number): string {
  return `<rect width="${width}" height="${height}" fill="transparent" pointer-events="none" />`;
}

/** Width of the longest typed line of a legend text, set on one line. */
export function measureLegendLongestLine(
  value: string | null | undefined,
  font: string
): number {
  if (!value) {
    return 0;
  }

  return Math.max(
    0,
    ...value
      .split('\n')
      .map((line) => Math.ceil(Textbox.measureText(line.trim(), font)))
  );
}

// The header and the note of a vertical legend wrap at the width of its
// body, and at least at this readable measure: a narrow bar of classes or
// short labels would otherwise break them word by word.
const LEGEND_TEXT_MEASURE = 200;

/** Width the header and the note of a vertical legend need, margins aside. */
export function measureLegendTextWidth(
  texts: ReadonlyArray<readonly [string | null | undefined, string]>,
  fontSize: number
): number {
  const measure = scaleLegendMetric(LEGEND_TEXT_MEASURE, fontSize);
  return Math.max(
    0,
    ...texts.map(([value, font]) =>
      Math.max(
        measureLegendLongestToken(value, font),
        Math.min(measureLegendLongestLine(value, font), measure)
      )
    )
  );
}

export function measureLegendLongestToken(
  value: string | null | undefined,
  font: string
): number {
  if (!value) {
    return 0;
  }

  return Math.max(
    0,
    ...value
      .split(/\s+/)
      .filter(Boolean)
      .map((token) => Math.ceil(Textbox.measureText(token, font)))
  );
}

// A line break typed by the user starts a new line; an empty one keeps its blank line.
export function wrapLegendText(
  text: string,
  font: string,
  maxWidth: number
): string[] {
  const paragraphs = text.trim().split(/\r?\n/);
  if (paragraphs.length > 1) {
    return paragraphs.flatMap((paragraph) => {
      const lines = wrapLegendParagraph(paragraph, font, maxWidth);
      return lines.length > 0 ? lines : [''];
    });
  }

  return wrapLegendParagraph(text, font, maxWidth);
}

function wrapLegendParagraph(
  text: string,
  font: string,
  maxWidth: number
): string[] {
  const words = text
    .split(/\s+/)
    .filter(Boolean)
    .flatMap((word) => splitLegendWord(word, font, maxWidth));
  const lines: string[] = [];
  let currentLine = words[0] ?? '';

  for (let index = 1; index < words.length; index++) {
    const candidate = `${currentLine} ${words[index]}`;
    if (Textbox.measureText(candidate, font) <= maxWidth) {
      currentLine = candidate;
    } else {
      lines.push(currentLine);
      currentLine = words[index];
    }
  }

  if (currentLine) {
    lines.push(currentLine);
  }

  return lines;
}

function splitLegendWord(
  word: string,
  font: string,
  maxWidth: number
): string[] {
  if (
    maxWidth <= 0 ||
    !Number.isFinite(maxWidth) ||
    Textbox.measureText(word, font) <= maxWidth
  ) {
    return [word];
  }

  const fragments: string[] = [];
  let fragment = '';

  for (const character of word) {
    const candidate = `${fragment}${character}`;
    if (fragment && Textbox.measureText(candidate, font) > maxWidth) {
      fragments.push(fragment);
      fragment = character;
    } else {
      fragment = candidate;
    }
  }

  if (fragment) {
    fragments.push(fragment);
  }

  return fragments;
}

export function renderLegendHeader({
  title,
  subtitle,
  x,
  y,
  maxWidth,
  titleSize,
  subtitleSize,
  fontFamily,
  gap = 3,
  titleFont,
  subtitleFont
}: RenderLegendHeaderOptions): RenderedLegendTextBlock {
  let markup = '';
  let cursor = y;

  if (title) {
    const lines = wrapLegendText(
      title,
      titleFont ??
        createLegendFont({
          fontSize: titleSize,
          fontFamily,
          weight: 'bold'
        }),
      maxWidth
    );
    const lineHeight = titleSize * 1.2;
    if (lines.length > 0) {
      markup += `<g class="title" text-anchor="start" font-size="${titleSize}" font-weight="bold">`;
      lines.forEach((line, index) => {
        markup += `<text x="${x}" y="${cursor + index * lineHeight}" dominant-baseline="hanging">${escapeSvgText(line)}</text>`;
      });
      markup += `</g>`;
      cursor += lines.length * lineHeight + gap;
    }
  }

  if (subtitle) {
    const lines = wrapLegendText(
      subtitle,
      subtitleFont ?? createLegendFont({ fontSize: subtitleSize, fontFamily }),
      maxWidth
    );
    const lineHeight = subtitleSize * 1.2;
    if (lines.length > 0) {
      markup += `<g class="subtitle" text-anchor="start" font-size="${subtitleSize}">`;
      lines.forEach((line, index) => {
        markup += `<text x="${x}" y="${cursor + index * lineHeight}" dominant-baseline="hanging">${escapeSvgText(line)}</text>`;
      });
      markup += `</g>`;
      cursor += lines.length * lineHeight + gap;
    }
  }

  return { markup, height: Math.max(0, cursor - y) };
}

export function renderLegendNote({
  note,
  x,
  y,
  maxWidth,
  noteSize,
  fontFamily,
  noteFont
}: RenderLegendNoteOptions): RenderedLegendTextBlock {
  if (!note) {
    return { markup: '', height: 0 };
  }

  const lines = wrapLegendText(
    note,
    noteFont ?? createLegendFont({ fontSize: noteSize, fontFamily }),
    maxWidth
  );

  if (lines.length === 0) {
    return { markup: '', height: 0 };
  }

  const lineHeight = noteSize * 1.2;
  let markup = `<g class="note" text-anchor="start" font-size="${noteSize}">`;
  lines.forEach((line, index) => {
    markup += `<text x="${x}" y="${y + index * lineHeight}" dominant-baseline="hanging">${escapeSvgText(line)}</text>`;
  });
  markup += `</g>`;

  return { markup, height: lines.length * lineHeight };
}

export function linearScale(
  [d0, d1]: [number, number],
  [r0, r1]: [number, number]
): ScaleFn {
  if (d0 === d1) {
    return () => (r0 + r1) / 2;
  }

  return (value: number) => r0 + ((value - d0) / (d1 - d0)) * (r1 - r0);
}

export function sqrtScale(
  [d0, d1]: [number, number],
  [r0, r1]: [number, number]
): ScaleFn {
  const sd0 = Math.sqrt(d0);
  const sd1 = Math.sqrt(d1);

  if (sd0 === sd1) {
    return () => (r0 + r1) / 2;
  }

  return (value: number) =>
    r0 + ((Math.sqrt(value) - sd0) / (sd1 - sd0)) * (r1 - r0);
}

export function magnitude(value: number): MagnitudeResult {
  if (!Number.isFinite(value) || value === 0) {
    return { order: 0, integers: 0, decimals: null };
  }

  const sign = Math.sign(value);
  const abs = Math.abs(value);
  const exponent = Math.floor(Math.log10(abs));
  const order = 10 ** exponent;

  if (abs < 1) {
    return { order: order * sign, integers: 0, decimals: -exponent };
  }

  return { order: order * sign, integers: exponent + 1, decimals: null };
}

export interface CandidateFillOptions {
  position: ScaleFn;
  spacing: number;
  blockers: number[];
  lower_limit: number;
}

/**
 * Picks as many candidates as the legend has room for, closest to the data first.
 *
 * The layout decides how many ticks fit, the distance to real values decides which ones: taking a
 * fixed number of the closest candidates first would keep values the spacing then throws away,
 * leaving the legend emptier than the symbols on the map suggest.
 */
export function fill_candidates_by_proximity(
  sorted_data: ArrayLike<number>,
  candidates: number[],
  options: CandidateFillOptions
): number[] {
  const { position, spacing, blockers, lower_limit } = options;
  const distances = candidates_distances_from_data(sorted_data, candidates);
  const by_proximity = distances
    .map((distance, index) => ({ distance, index }))
    .sort(
      (a, b) =>
        a.distance - b.distance || candidates[a.index] - candidates[b.index]
    );

  const taken = blockers.map(position);
  const kept: number[] = [];

  for (const { index } of by_proximity) {
    const candidate = candidates[index];
    const at = position(candidate);

    if (at < lower_limit) continue;
    if (taken.some((other) => Math.abs(other - at) < spacing)) continue;

    taken.push(at);
    kept.push(candidate);
  }

  return kept.sort((a, b) => a - b);
}

function candidates_distances_from_data(
  sorted_data: ArrayLike<number>,
  candidates: number[]
): number[] {
  const len = sorted_data.length;
  return candidates.map((candidate) => {
    const hi = bisectRight(sorted_data as number[], candidate);
    const lo = hi - 1;

    if (lo < 0) {
      const mag_high = magnitude(sorted_data[0]);
      return Math.abs(sorted_data[0] - candidate) / Math.max(1, mag_high.order);
    }

    if (hi >= len) {
      const mag_low = magnitude(sorted_data[len - 1]);
      return (
        Math.abs(sorted_data[len - 1] - candidate) / Math.max(1, mag_low.order)
      );
    }

    const low = sorted_data[lo];
    const high = sorted_data[hi];
    const mag_low = magnitude(low);
    const mag_high = magnitude(high);
    const diff_from_low =
      Math.abs(low - candidate) / Math.max(1, mag_low.order);
    const diff_from_high =
      Math.abs(high - candidate) / Math.max(1, mag_high.order);

    return Math.min(diff_from_low, diff_from_high);
  });
}

export function round(value: number, significant_digits: number): number {
  const exponent = Math.floor(Math.log10(Math.abs(value)));
  const nIntegers = exponent + 1;
  const precision = 10 ** -(nIntegers - significant_digits);
  return Math.round(value * precision) / precision;
}

export function round_extreme(
  sorted_data: ArrayLike<number>,
  first: number,
  type: 'min' | 'max'
): number {
  if (type === 'min' && first === 0) {
    first = get_next_extreme(sorted_data, first, type) ?? first;
  }

  const second = get_next_extreme(sorted_data, first, type);
  if (second === undefined) {
    return first;
  }

  let first_rounded = first;
  const { integers, decimals } = magnitude(first);
  const significant_number = first < 10 ? 1 : 2;

  for (let i = decimals ? decimals : integers; i >= significant_number; i--) {
    const candidate = round(first, i);
    // Coarser roundings only move further, so the first candidate that reaches
    // the neighbouring value ends the ladder.
    if (type === 'min' ? candidate >= second : candidate <= second) {
      break;
    }
    first_rounded = candidate;
  }

  return first_rounded;
}

function get_next_extreme(
  sorted_data: ArrayLike<number>,
  first: number,
  type: 'min' | 'max'
): number | undefined {
  const len = sorted_data.length;
  if (len === 0) return undefined;

  if (type === 'max') {
    const index = bisectRight(sorted_data as number[], first) - 1;
    for (let i = index; i >= 0; i--) {
      if (sorted_data[i] < first) return sorted_data[i];
    }
    return undefined;
  }

  const index = bisectRight(sorted_data as number[], first);
  if (index < len) return sorted_data[index];
  return undefined;
}
