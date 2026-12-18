// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  collectSvgFontUsage,
  type DeclaredFontFace,
  parseFontFaceDescriptors,
  selectFontFaces,
  type SvgFontUsage
} from './svg-fonts';

const LATIN = 'U+0000-00FF, U+0131, U+0152-0153';
const LATIN_EXT = 'U+0100-02AF, U+0304, U+1E00-1E9F';
const ARABIC = 'U+0600-06FF, U+0750-077F';

function face(
  family: string,
  subset: string,
  unicodeRange: string,
  weight = '400',
  style = 'normal'
): DeclaredFontFace {
  const parsed = parseFontFaceDescriptors(
    {
      family,
      weight,
      style,
      unicodeRange,
      src: `url("./files/${subset}-${weight}-${style}.woff2") format("woff2")`
    },
    'http://localhost/assets/fonts.css'
  );
  if (!parsed) throw new Error('face not parsed');
  return parsed;
}

function usage(
  families: string[],
  text: string,
  weight = 400,
  style: SvgFontUsage['style'] = 'normal'
): SvgFontUsage {
  return {
    families,
    weight,
    style,
    codePoints: new Set(
      Array.from(text, (character) => character.codePointAt(0) as number)
    )
  };
}

describe('parseFontFaceDescriptors', () => {
  it('should read a face and resolve its woff2 source on the stylesheet', () => {
    const parsed = parseFontFaceDescriptors(
      {
        family: '"Zilla Slab"',
        weight: '700',
        style: 'normal',
        unicodeRange: 'U+0000-00FF, U+0131, U+04??',
        src: 'url(./files/zilla-latin-700.woff) format("woff"), url("./files/zilla-latin-700.woff2") format("woff2")'
      },
      'http://localhost/assets/fonts.css'
    );

    expect(parsed).toMatchObject({
      family: 'Zilla Slab',
      weight: [700, 700],
      style: 'normal',
      unicodeRange: [
        [0x0000, 0x00ff],
        [0x0131, 0x0131],
        [0x0400, 0x04ff]
      ],
      url: 'http://localhost/assets/files/zilla-latin-700.woff2',
      format: 'woff2'
    });
  });
});

describe('collectSvgFontUsage', () => {
  it('should read the font each text inherits, with its characters', () => {
    const svg = new DOMParser().parseFromString(
      `<svg xmlns="http://www.w3.org/2000/svg">
        <g font-family="&quot;Zilla Slab&quot;, serif" font-weight="700"><text>Titre</text></g>
        <text font-family="Open Sans, sans-serif">Légende <tspan font-style="italic">note</tspan></text>
        <text font-family="serif">Générique</text>
      </svg>`,
      'image/svg+xml'
    ).documentElement;

    const usages = collectSvgFontUsage(svg).map((entry) => ({
      ...entry,
      codePoints: String.fromCodePoint(...entry.codePoints)
    }));

    expect(usages).toEqual([
      {
        families: ['Zilla Slab'],
        weight: 700,
        style: 'normal',
        codePoints: 'Titre'
      },
      {
        families: ['Open Sans'],
        weight: 400,
        style: 'normal',
        codePoints: 'Légend '
      },
      {
        families: ['Open Sans'],
        weight: 400,
        style: 'italic',
        codePoints: 'note'
      }
    ]);
  });
});

describe('selectFontFaces', () => {
  const faces = [
    face('Zilla Slab', 'zilla-latin', LATIN),
    face('Zilla Slab', 'zilla-latin', LATIN, '700'),
    face('Zilla Slab', 'zilla-latin-ext', LATIN_EXT),
    face('Zilla Slab', 'zilla-latin-ext', LATIN_EXT, '700'),
    face('Open Sans', 'open-sans-latin', LATIN),
    face('Noto Sans Arabic', 'noto-arabic', ARABIC)
  ];
  const urls = (selected: DeclaredFontFace[]) =>
    selected.map((selectedFace) => selectedFace.url.split('/').pop()).sort();

  it('should keep only the weight and the subsets the text uses', () => {
    expect(
      urls(selectFontFaces([usage(['Zilla Slab'], 'Titre', 700)], faces))
    ).toEqual(['zilla-latin-700-normal.woff2']);
    expect(
      urls(selectFontFaces([usage(['Zilla Slab'], 'Győr')], faces))
    ).toEqual([
      'zilla-latin-400-normal.woff2',
      'zilla-latin-ext-400-normal.woff2'
    ]);
  });

  it('should keep every subset of a family declared without a unicode-range', () => {
    const subsets = [
      face('Open Sans', 'open-sans-latin', ''),
      face('Open Sans', 'open-sans-latin-ext', ''),
      face('Open Sans', 'open-sans-latin', '', '700')
    ];

    expect(
      selectFontFaces([usage(['Open Sans'], 'Légende')], subsets).map(
        (selectedFace) => selectedFace.url.split('/').pop()
      )
    ).toEqual([
      'open-sans-latin-400-normal.woff2',
      'open-sans-latin-ext-400-normal.woff2'
    ]);
  });

  it('should take the upright face for italic text without an italic face', () => {
    expect(
      urls(
        selectFontFaces([usage(['Open Sans'], 'note', 400, 'italic')], faces)
      )
    ).toEqual(['open-sans-latin-400-normal.woff2']);
  });

  it('should give each character to the first family of the stack that covers it', () => {
    expect(
      urls(
        selectFontFaces(
          [usage(['Zilla Slab', 'Noto Sans Arabic'], 'Alger الجزائر')],
          faces
        )
      )
    ).toEqual(['noto-arabic-400-normal.woff2', 'zilla-latin-400-normal.woff2']);
    expect(selectFontFaces([usage(['Arial'], 'Titre')], faces)).toEqual([]);
  });
});
