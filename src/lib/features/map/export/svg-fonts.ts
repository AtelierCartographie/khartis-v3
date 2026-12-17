import { LogCategory, logger } from '$lib/features/commons/utils/logger';

// An SVG only names its fonts: a viewer without them draws the text in
// another font, wider or narrower, and the labels placed for Khartis's fonts
// no longer fit. The export embeds the faces its text uses, from the
// @font-face rules the page has loaded (Khartis's own font files).

const GENERIC_FAMILIES = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-serif',
  'ui-sans-serif',
  'ui-monospace',
  'ui-rounded',
  'emoji',
  'math',
  'fangsong'
]);

type FontStyle = 'normal' | 'italic';

/** Text drawn in one font stack, weight and style, with its characters. */
export interface SvgFontUsage {
  families: string[];
  weight: number;
  style: FontStyle;
  codePoints: Set<number>;
}

/** A face the page declares with @font-face. */
export interface DeclaredFontFace {
  family: string;
  weight: [number, number];
  style: FontStyle;
  unicodeRange: Array<[number, number]> | null;
  url: string;
  format: string | null;
  /** Descriptors as declared, written back into the embedded rule. */
  css: { weight: string; style: string; unicodeRange: string };
}

export function parseFontFamilyList(value: string): string[] {
  return value
    .split(',')
    .map((family) =>
      family
        .trim()
        .replace(/^(["'])(.*)\1$/, '$2')
        .trim()
    )
    .filter(Boolean);
}

function parseFontWeight(value: string | null | undefined): number {
  if (!value || value === 'normal') return 400;
  if (value === 'bold' || value === 'bolder') return 700;
  if (value === 'lighter') return 300;
  const weight = Number.parseFloat(value);
  return Number.isFinite(weight) ? weight : 400;
}

function parseFontStyle(value: string | null | undefined): FontStyle {
  return value && /italic|oblique/i.test(value) ? 'italic' : 'normal';
}

/** The font stacks, weights, styles and characters of an SVG's text. */
export function collectSvgFontUsage(root: Element): SvgFontUsage[] {
  const usages = new Map<string, SvgFontUsage>();

  for (const element of Array.from(root.querySelectorAll('text, tspan'))) {
    const content = Array.from(element.childNodes)
      .filter((node) => node.nodeType === node.TEXT_NODE)
      .map((node) => node.textContent ?? '')
      .join('');
    const familyValue = element
      .closest('[font-family]')
      ?.getAttribute('font-family');
    if (!content.trim() || !familyValue) continue;

    const families = parseFontFamilyList(familyValue).filter(
      (family) => !GENERIC_FAMILIES.has(family.toLowerCase())
    );
    if (families.length === 0) continue;

    const weight = parseFontWeight(
      element.closest('[font-weight]')?.getAttribute('font-weight')
    );
    const style = parseFontStyle(
      element.closest('[font-style]')?.getAttribute('font-style')
    );
    const key = `${families.join('\u0000')}/${weight}/${style}`;
    const usage = usages.get(key) ?? {
      families,
      weight,
      style,
      codePoints: new Set<number>()
    };
    for (const character of content) {
      usage.codePoints.add(character.codePointAt(0) as number);
    }
    usages.set(key, usage);
  }

  return Array.from(usages.values());
}

function parseUnicodeRange(value: string): Array<[number, number]> | null {
  const ranges: Array<[number, number]> = [];
  for (const token of value.split(',')) {
    const match = /U\+([0-9a-f?]+)(?:-([0-9a-f]+))?/i.exec(token.trim());
    if (!match) continue;
    const start = Number.parseInt(match[1].replace(/\?/g, '0'), 16);
    const end = match[2]
      ? Number.parseInt(match[2], 16)
      : Number.parseInt(match[1].replace(/\?/g, 'f'), 16);
    ranges.push([start, end]);
  }
  return ranges.length > 0 ? ranges : null;
}

function parseWeightRange(value: string): [number, number] {
  const weights = value
    .trim()
    .split(/\s+/)
    .map((part) => parseFontWeight(part));
  return [weights[0], weights[1] ?? weights[0]];
}

/** A face from its @font-face descriptors, its source resolved on `base`. */
export function parseFontFaceDescriptors(
  descriptors: {
    family: string;
    weight: string;
    style: string;
    unicodeRange: string;
    src: string;
  },
  base: string
): DeclaredFontFace | null {
  const family = parseFontFamilyList(descriptors.family)[0];
  const sources = Array.from(
    descriptors.src.matchAll(
      /url\(\s*(["']?)(.*?)\1\s*\)(?:\s*format\(\s*(["']?)(.*?)\3\s*\))?/g
    ),
    (match) => ({ url: match[2], format: match[4] ?? null })
  ).filter((source) => source.url && !source.url.startsWith('#'));
  const source =
    sources.find((candidate) => candidate.format === 'woff2') ?? sources[0];
  if (!family || !source) return null;

  let url: string;
  try {
    url = new URL(source.url, base).href;
  } catch {
    return null;
  }

  return {
    family,
    weight: parseWeightRange(descriptors.weight || 'normal'),
    style: parseFontStyle(descriptors.style),
    unicodeRange: descriptors.unicodeRange
      ? parseUnicodeRange(descriptors.unicodeRange)
      : null,
    url,
    format: source.format,
    css: {
      weight: descriptors.weight || 'normal',
      style: descriptors.style || 'normal',
      unicodeRange: descriptors.unicodeRange
    }
  };
}

function weightDistance(face: DeclaredFontFace, weight: number): number {
  const [min, max] = face.weight;
  if (weight < min) return min - weight;
  if (weight > max) return weight - max;
  return 0;
}

function covers(face: DeclaredFontFace, codePoint: number): boolean {
  return (
    face.unicodeRange === null ||
    face.unicodeRange.some(
      ([start, end]) => codePoint >= start && codePoint <= end
    )
  );
}

// The faces a browser would pick for one family: the requested style, or
// the upright one it slants, at the nearest declared weight.
function matchFamilyFaces(
  faces: readonly DeclaredFontFace[],
  family: string,
  weight: number,
  style: FontStyle
): DeclaredFontFace[] {
  const familyFaces = faces.filter(
    (face) => face.family.toLowerCase() === family.toLowerCase()
  );
  const styled = familyFaces.filter((face) => face.style === style);
  const pool = styled.length > 0 ? styled : familyFaces;
  const nearest = Math.min(...pool.map((face) => weightDistance(face, weight)));
  return pool.filter((face) => weightDistance(face, weight) === nearest);
}

/**
 * The faces that draw the SVG's text, in the order the page declares them:
 * each character goes to the first family of its stack with a face covering
 * it, as in the browser. Faces of one family without a unicode-range form a
 * single font whose glyphs the browser looks up face by face, so they are
 * all kept.
 */
export function selectFontFaces(
  usages: readonly SvgFontUsage[],
  faces: readonly DeclaredFontFace[]
): DeclaredFontFace[] {
  const selected = new Set<DeclaredFontFace>();

  for (const usage of usages) {
    const candidates = usage.families.map((family) =>
      matchFamilyFaces(faces, family, usage.weight, usage.style)
    );
    for (const codePoint of usage.codePoints) {
      for (const familyFaces of candidates) {
        const covering = familyFaces.filter((candidate) =>
          covers(candidate, codePoint)
        );
        if (covering.length > 0) {
          covering.forEach((face) => selected.add(face));
          break;
        }
      }
    }
  }

  return faces.filter((face) => selected.has(face));
}

function readDeclaredFontFaces(): DeclaredFontFace[] {
  const faces: DeclaredFontFace[] = [];

  const visitRules = (rules: CSSRuleList, base: string): void => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSFontFaceRule) {
        const face = parseFontFaceDescriptors(
          {
            family: rule.style.getPropertyValue('font-family'),
            weight: rule.style.getPropertyValue('font-weight'),
            style: rule.style.getPropertyValue('font-style'),
            unicodeRange: rule.style.getPropertyValue('unicode-range'),
            src: rule.style.getPropertyValue('src')
          },
          base
        );
        if (face) faces.push(face);
      } else if (rule instanceof CSSImportRule && rule.styleSheet) {
        visitSheet(rule.styleSheet);
      } else if (rule instanceof CSSGroupingRule) {
        visitRules(rule.cssRules, base);
      }
    }
  };
  const visitSheet = (sheet: CSSStyleSheet): void => {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      // A cross-origin sheet hides its rules; Khartis's fonts are its own.
      return;
    }
    visitRules(rules, sheet.href ?? document.baseURI);
  };

  for (const sheet of Array.from(document.styleSheets)) {
    visitSheet(sheet);
  }
  return faces;
}

const FONT_MIME_BY_FORMAT: Record<string, string> = {
  woff2: 'font/woff2',
  woff: 'font/woff',
  truetype: 'font/ttf',
  opentype: 'font/otf'
};

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

async function buildEmbeddedFontRule(
  face: DeclaredFontFace
): Promise<string | null> {
  try {
    const response = await fetch(face.url);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const format = face.format ?? 'woff2';
    const data = toBase64(await response.arrayBuffer());
    const mime = FONT_MIME_BY_FORMAT[format] ?? 'font/woff2';
    const unicodeRange = face.css.unicodeRange
      ? `unicode-range:${face.css.unicodeRange};`
      : '';
    return `@font-face{font-family:${JSON.stringify(face.family)};font-style:${face.css.style};font-weight:${face.css.weight};src:url(data:${mime};base64,${data}) format(${JSON.stringify(format)});${unicodeRange}}`;
  } catch (error) {
    logger.warn('SVG export could not embed a font face', LogCategory.SYSTEM, {
      family: face.family,
      url: face.url,
      error
    });
    return null;
  }
}

/** The SVG with the faces its text uses embedded as data. */
export async function embedSvgFonts(markup: string): Promise<string> {
  const svgDocument = new DOMParser().parseFromString(markup, 'image/svg+xml');
  if (svgDocument.querySelector('parsererror')) {
    return markup;
  }

  const faces = selectFontFaces(
    collectSvgFontUsage(svgDocument.documentElement),
    readDeclaredFontFaces()
  );
  const rules = (await Promise.all(faces.map(buildEmbeddedFontRule))).filter(
    (rule): rule is string => rule !== null
  );
  if (rules.length === 0) {
    return markup;
  }

  const style = `<style><![CDATA[${rules.join('\n')}]]></style>`;
  return markup.replace(
    /<svg\b[^>]*>/,
    (openingTag) => `${openingTag}${style}`
  );
}
