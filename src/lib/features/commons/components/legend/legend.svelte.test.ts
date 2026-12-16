// @vitest-environment jsdom

import Textbox from '@borgar/textbox';
import {
  renderLegendHeader,
  renderLegendNote,
  round_extreme,
  scaleLegendMetric,
  wrapLegendText
} from './utils';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createLegendSvg,
  draw_categorical_legend,
  draw_khartis_line_width_legend,
  draw_khartis_proportional_line_legend,
  draw_khartis_swatch_legend,
  draw_quanti_color_legend,
  draw_symbols_legend
} from '.';

const measureCanvas = {
  getContext: () => ({
    font: '',
    measureText: (text: string) => ({ width: text.length * 7 })
  })
};

describe('common legend generators', () => {
  beforeAll(() => {
    Textbox.setMeasureCanvas(measureCanvas);
  });

  afterAll(() => {
    Textbox.setMeasureCanvas(null);
  });

  it('wraps legend text with the shared Textbox measurement', () => {
    expect(wrapLegendText('Alpha beta gamma', '12px Inter', 75)).toEqual([
      'Alpha beta',
      'gamma'
    ]);
  });

  it('should start a new line at each typed line break when the text has one', () => {
    expect(wrapLegendText('Alpha\n\nbeta gamma', '12px Inter', 75)).toEqual([
      'Alpha',
      '',
      'beta gamma'
    ]);
  });

  it('wraps an unbroken legend label within the measured width', () => {
    const lines = wrapLegendText(
      'population_identifier_with_no_spaces',
      '12px Inter',
      70
    );

    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join('')).toBe('population_identifier_with_no_spaces');
    expect(
      lines.every((line) => Textbox.measureText(line, '12px Inter') <= 70)
    ).toBe(true);
  });

  it('renders shared header and note blocks with escaped wrapped text', () => {
    const header = renderLegendHeader({
      title: 'Alpha <title> beta gamma',
      subtitle: 'Delta epsilon',
      x: 4,
      y: 6,
      maxWidth: 75,
      titleSize: 12,
      subtitleSize: 10,
      fontFamily: 'Inter'
    });
    const note = renderLegendNote({
      note: 'Source <unsafe> beta gamma',
      x: 4,
      y: header.height + 10,
      maxWidth: 75,
      noteSize: 9,
      fontFamily: 'Inter'
    });
    const emptyHeader = renderLegendHeader({
      title: '   ',
      subtitle: '   ',
      x: 4,
      y: 6,
      maxWidth: 75,
      titleSize: 12,
      subtitleSize: 10,
      fontFamily: 'Inter'
    });

    expect(header.markup).toContain('class="title"');
    expect(header.markup).toContain('class="subtitle"');
    expect(header.markup).toContain('&lt;title&gt;');
    expect(header.markup).not.toContain('<title>');
    expect(header.height).toBeGreaterThan(0);
    expect(note.markup).toContain('class="note"');
    expect(note.markup).toContain('&lt;unsafe&gt;');
    expect(note.height).toBeGreaterThan(0);
    expect(emptyHeader).toEqual({ markup: '', height: 0 });
  });

  it('widens quantitative legends to contain unbroken header text', () => {
    const svg = createLegendSvg(
      draw_quanti_color_legend([0, 1], ['#2171b5'], {
        title: 'Évolution du PIB',
        subtitle: 'gdp_per_capita / growth_rate',
        fontSize: 10
      })
    );

    const horizontalMargins = scaleLegendMetric(10, 10) * 2;
    expect(svg.width).toBeGreaterThanOrEqual(
      Textbox.measureText('gdp_per_capita', '10px Open Sans') +
        horizontalMargins
    );
  });

  it('should size proportional classes after their share of the value range when labels have room', () => {
    const svg = draw_quanti_color_legend([0, 30, 100], ['#f7fbff', '#2171b5'], {
      variable_width: true
    });
    const widths = [
      ...svg.markup.matchAll(/<rect x="[\d.]+" y="[\d.]+" width="([\d.]+)"/g)
    ]
      .map((match) => Number(match[1]))
      .filter((width) => width < svg.width);

    expect(widths).toHaveLength(2);
    expect(widths[1] / widths[0]).toBeCloseTo(70 / 30, 1);
  });

  it('should wrap a vertical legend header at a readable measure, whatever its body', () => {
    const title = 'Part des 80 ans et plus (%)';
    const longTitle = `${title} ${title} ${title}`;
    const margins = scaleLegendMetric(10, 12) * 2;
    const measure = scaleLegendMetric(200, 12);
    const drawClasses = (classes: number, legendTitle: string) =>
      draw_quanti_color_legend(
        Array.from({ length: classes + 1 }, (_, index) => index * 5),
        Array.from({ length: classes }, () => '#fb6a4a'),
        {
          orientation: 'vertical',
          title: legendTitle,
          note: 'Source : Eurostat, 2023',
          fontSize: 12
        }
      );
    const drawCategories = (legendTitle: string) =>
      draw_categorical_legend(
        [
          { label: 'Oui', fill: '#b08c7a' },
          { label: 'Non', fill: '#9f8a6a' }
        ],
        { title: legendTitle, fontSize: 12 }
      );

    for (const legend of [
      drawClasses(2, title),
      drawClasses(7, title),
      drawCategories(title)
    ]) {
      expect(legend.width).toBeGreaterThanOrEqual(
        Textbox.measureText(title, '12px Open Sans') + margins
      );
    }
    expect(drawClasses(2, longTitle).width).toBe(
      drawClasses(7, longTitle).width
    );
    expect(drawClasses(2, longTitle).width).toBeLessThanOrEqual(
      measure + margins
    );
    expect(drawCategories(longTitle).width).toBeLessThanOrEqual(
      measure + margins
    );
  });

  it('should put the lowest class at the bottom of a vertical bar when it reads like a thermometer', () => {
    const labelY = (markup: string, label: string): number =>
      Number(new RegExp(`y="([\\d.]+)"[^>]*>${label}<`).exec(markup)?.[1]);
    const thermometer = draw_quanti_color_legend(
      [0, 50, 100],
      ['#f7fbff', '#2171b5'],
      { orientation: 'vertical', lowAtBottom: true }
    ).markup;
    const topDown = draw_quanti_color_legend(
      [0, 50, 100],
      ['#f7fbff', '#2171b5'],
      { orientation: 'vertical', lowAtBottom: false }
    ).markup;

    expect(labelY(thermometer, '0')).toBeGreaterThan(
      labelY(thermometer, '100')
    );
    expect(labelY(topDown, '0')).toBeLessThan(labelY(topDown, '100'));
  });

  it('should centre each value under its own segment, thinnest first, when lines are proportional', () => {
    const { markup } = draw_khartis_proportional_line_legend([
      { label: '1 200', width: 6 },
      { label: '500', width: 2.5 }
    ]);
    const segments = [
      ...markup.matchAll(
        /<line x1="([\d.]+)" y1="[\d.]+" x2="([\d.]+)" y2="[\d.]+" stroke-width="([\d.]+)"/g
      )
    ].map(([, x1, x2, width]) => ({
      center: (Number(x1) + Number(x2)) / 2,
      width: Number(width)
    }));
    const labels = [
      ...markup.matchAll(/<text x="([\d.]+)" y="[\d.]+"[^>]*>([^<]+)</g)
    ].map(([, x, text]) => ({ x: Number(x), text }));

    expect(segments.map((segment) => segment.width)).toEqual([2.5, 6]);
    expect(labels).toEqual([
      { x: segments[0].center, text: '500' },
      { x: segments[1].center, text: '1 200' }
    ]);
    expect(markup).toContain('stroke="currentColor"');
  });

  it('draws categorical legends and escapes labels before raw SVG rendering', () => {
    const svg = createLegendSvg(
      draw_categorical_legend([
        {
          label: 'A <script>',
          fill: '#f287ac'
        }
      ])
    );

    expect(svg.markup).toContain('categorical_legend');
    expect(svg.markup).toContain('A &lt;script&gt;');
    expect(svg.markup).not.toContain('A <script>');
  });

  it('widens categorical legends to contain unbroken header text', () => {
    const svg = createLegendSvg(
      draw_categorical_legend(
        [
          { label: 'private', fill: '#b08c7a' },
          { label: 'public', fill: '#9f8a6a' }
        ],
        {
          title: 'Visualisation',
          subtitle: 'place_name / category',
          fontSize: 10
        }
      )
    );

    const horizontalMargins = scaleLegendMetric(10, 10) * 2;
    expect(svg.width).toBeGreaterThanOrEqual(
      Textbox.measureText('Visualisation', 'bold 12px Open Sans') +
        horizontalMargins
    );
  });

  it('gains columns instead of rows past the compact category count', () => {
    const countColumns = (items_nb: number): number => {
      const svg = draw_categorical_legend(
        Array.from({ length: items_nb }, (_, index) => ({
          label: `Catégorie ${index + 1}`,
          fill: '#4585f5'
        })),
        { fontSize: 8 }
      );

      return new Set(
        [
          ...svg.markup.matchAll(/<rect x="([\d.]+)" y="[\d.]+" width="10"/g)
        ].map((match) => match[1])
      ).size;
    };

    expect(countColumns(4)).toBe(1);
    expect(countColumns(8)).toBe(2);
    expect(countColumns(30)).toBe(3);
    // Three columns would push these past thirty rows and off the page.
    expect(countColumns(91)).toBe(4);
    expect(countColumns(121)).toBe(5);
    expect(countColumns(200)).toBe(5);
  });

  it('should tag every class and the missing-data box when a hovered feature has to find its entry', () => {
    const svg = draw_quanti_color_legend(
      [0, 10, 20, 30],
      ['#eee', '#999', '#333'],
      {
        nodata: true
      }
    );
    const entries = Array.from(
      svg.markup.matchAll(/data-legend-entry="([^"]+)"/g),
      (match) => match[1]
    );

    expect(entries).toEqual(['class:0', 'class:1', 'class:2', 'missing']);
  });

  it('keeps categorical missing data compact in the same SVG', () => {
    const svg = createLegendSvg(
      draw_categorical_legend(
        [
          { label: 'Actif', fill: '#4585f5' },
          { label: 'Dormant', fill: '#ff812a' }
        ],
        {
          title: 'Visualisation',
          subtitle: 'Status',
          footerType: 'box',
          footerItems: [
            {
              label: 'Absence de données',
              fill: '#c6c6c6',
              stroke: 'rgba(0, 0, 0, 0.15)'
            }
          ]
        }
      )
    );

    expect(svg.markup).toContain('categorical_legend');
    expect(svg.markup).toContain('Absence de données');
    expect(svg.height).toBeLessThan(140);
  });

  it('stops an extreme rounding before it reaches the neighbouring value', () => {
    // 1300 would swallow 1280, so the ladder stops one step earlier.
    expect(round_extreme([1200, 1267, 1280, 5000], 1267, 'min')).toBe(1270);
    expect(round_extreme([1200, 1267, 1280, 5000], 5000, 'max')).toBe(5000);
  });

  it('reads the symbol legend ticks from the sampled values, not from the range', () => {
    const ticksOf = (sample: number[]): string[] => {
      const svg = createLegendSvg(
        draw_symbols_legend(sample, {
          type: 'circle',
          size: 40,
          fontSize: 12,
          fill: '#4585f5'
        })
      );
      const host = document.createElement('div');
      host.innerHTML = `<svg>${svg.markup}</svg>`;
      return [...host.querySelectorAll('.labels text')].map((node) =>
        (node.textContent ?? '').trim().replace(/\s/g, ' ')
      );
    };

    // Same extent, but the zero-inflated series holds almost every value below 61.
    const sampled = ticksOf([
      0, 1, 2, 3, 4, 5, 6, 7, 9, 11, 14, 19, 30, 61, 12_789, 27_367
    ]);
    const rangeOnly = ticksOf([0, 13_683.5, 27_367]);

    expect(sampled).not.toEqual(rangeOnly);
    // Reading three points of the range puts the smallest symbol at 14 000.
    expect(rangeOnly).toContain('14 000');
    expect(sampled.some((label) => label.includes('14 000'))).toBe(false);
  });

  it('fills the symbol legend with as many ticks as the room allows', () => {
    const ticksOf = (size: number): string[] => {
      const svg = createLegendSvg(
        draw_symbols_legend(
          [0, 0.1, 0.2, 0.4, 0.7, 1.3, 2.7, 4, 6.3, 10.1, 20.1, 36, 93, 1341],
          { type: 'circle', size, fontSize: 12, fill: '#4585f5' }
        )
      );
      const host = document.createElement('div');
      host.innerHTML = `<svg>${svg.markup}</svg>`;
      return [...host.querySelectorAll('.labels text')].map((node) =>
        (node.textContent ?? '').trim().replace(/\s/g, ' ')
      );
    };

    const small = ticksOf(20);
    const medium = ticksOf(35);
    const large = ticksOf(60);

    expect(medium.length).toBeGreaterThan(small.length);
    expect(large.length).toBeGreaterThan(medium.length);
    // 100 and 500 sit next to real values and fit; a fixed cut kept 50 alone.
    expect(medium).toContain('100');
    expect(medium).toContain('500');
  });

  it('drops symbol legend ticks whose labels would vertically overlap', () => {
    const svg = createLegendSvg(
      draw_symbols_legend([38, 54], {
        type: 'circle',
        size: 18,
        fontSize: 12,
        fill: '#4585f5'
      })
    );

    const host = document.createElement('div');
    host.innerHTML = `<svg>${svg.markup}</svg>`;
    const labelTexts = [...host.querySelectorAll('.labels text')].map(
      (node) => ({
        y: Number(node.getAttribute('y')),
        text: node.textContent?.trim() ?? ''
      })
    );

    // With size=18 and fontSize=12, [38,54] would have labels only ~6px apart.
    // The smaller tick should be dropped so only the max remains.
    expect(labelTexts.length).toBeGreaterThanOrEqual(1);
    expect(labelTexts.some((l) => l.text === '54')).toBe(true);

    // Verify no two labels are closer than fontSize * 1.2
    for (let i = 0; i < labelTexts.length - 1; i++) {
      const dist = Math.abs(labelTexts[i].y - labelTexts[i + 1].y);
      expect(dist).toBeGreaterThanOrEqual(12 * 1.2);
    }
  });

  it('keeps non-overlapping symbol legend ticks while dropping overlapping ones', () => {
    const svg = createLegendSvg(
      draw_symbols_legend([1_300_000, 4_000_000, 9_900_000], {
        type: 'circle',
        size: 18,
        fontSize: 12,
        fill: '#4585f5'
      })
    );

    const host = document.createElement('div');
    host.innerHTML = `<svg>${svg.markup}</svg>`;
    const labelTexts = [...host.querySelectorAll('.labels text')].map(
      (node) => ({
        y: Number(node.getAttribute('y')),
        text: node.textContent?.trim() ?? ''
      })
    );

    // The middle tick (4,000,000) would overlap with neighbours at this size,
    // so we expect to keep the extremes that are far enough apart.
    expect(labelTexts.length).toBeGreaterThanOrEqual(1);

    // Verify no two labels are closer than fontSize * 1.2
    for (let i = 0; i < labelTexts.length - 1; i++) {
      const dist = Math.abs(labelTexts[i].y - labelTexts[i + 1].y);
      expect(dist).toBeGreaterThanOrEqual(12 * 1.2);
    }
  });

  it('widens proportional symbol legends when the missing-data label is long', () => {
    const base = createLegendSvg(
      draw_symbols_legend([10, 100, 1_000], {
        type: 'circle',
        fill: '#4585f5'
      })
    );
    const withNoData = createLegendSvg(
      draw_symbols_legend([10, 100, 1_000], {
        type: 'circle',
        fill: '#4585f5',
        nodata: true,
        nodataLabel: 'Absence de données'
      })
    );

    expect(withNoData.markup).toContain('Absence de données');
    expect(withNoData.width).toBeGreaterThan(base.width);
  });

  it('widens proportional symbol legends to contain unbroken header text', () => {
    const svg = createLegendSvg(
      draw_symbols_legend([10, 100, 1_000], {
        title: 'Population',
        subtitle: 'population_identifier_with_no_spaces',
        fontSize: 10
      })
    );

    const horizontalMargins = scaleLegendMetric(10, 10) * 2;
    expect(svg.width).toBeGreaterThanOrEqual(
      Textbox.measureText(
        'population_identifier_with_no_spaces',
        '10px Open Sans'
      ) + horizontalMargins
    );
  });

  it('widens line-width legends to contain unbroken header text', () => {
    const svg = createLegendSvg(
      draw_khartis_line_width_legend(
        [{ label: '100', width: 4, color: '#4585f5' }],
        {
          title: 'Flux de transports',
          subtitle: 'transport_flow_identifier',
          fontSize: 10
        }
      )
    );

    const horizontalMargins = scaleLegendMetric(10, 10) * 2;
    expect(svg.width).toBeGreaterThanOrEqual(
      Textbox.measureText('transport_flow_identifier', '10px Open Sans') +
        horizontalMargins
    );
  });

  it('should draw each class box as its motif over the motif background, or over nothing when it has none', () => {
    const svg = createLegendSvg(
      draw_quanti_color_legend([0, 10, 20], ['#f7fbff', '#2171b5'], {
        classPatternFills: [
          {
            defs: '<pattern id="motif-0"><rect /></pattern>',
            fillUrl: 'url(#motif-0)',
            background: '#ffe4b5'
          },
          {
            defs: '<pattern id="motif-1"><rect /></pattern>',
            fillUrl: 'url(#motif-1)'
          }
        ]
      })
    );

    expect(svg.markup).toContain('<pattern id="motif-0">');
    expect(svg.markup).toContain('<pattern id="motif-1">');
    expect(svg.markup.match(/fill="#ffe4b5"/g)).toHaveLength(1);
    expect(svg.markup).not.toContain('fill="#ffffff"');
    expect(svg.markup).toContain('fill="url(#motif-0)" opacity="1"');
    expect(svg.markup).toContain('fill="url(#motif-1)" opacity="1"');
    expect(svg.markup).not.toContain('fill="#f7fbff"');
    expect(svg.markup).not.toContain('fill="#2171b5"');
  });

  it('widens quantitative legends when the missing-data label is long', () => {
    const base = createLegendSvg(
      draw_quanti_color_legend([0, 10, 20], ['#f7fbff', '#2171b5'])
    );
    const withNoData = createLegendSvg(
      draw_quanti_color_legend([0, 10, 20], ['#f7fbff', '#2171b5'], {
        nodata: true,
        nodataLabel: 'Absence de données'
      })
    );

    expect(withNoData.markup).toContain('Absence de données');
    expect(withNoData.width).toBeGreaterThan(base.width);
  });

  it('keeps legend canvases transparent and applies the selected font family', () => {
    const svgDefinitions = [
      draw_categorical_legend([{ label: 'Actif', fill: '#4585f5' }], {
        fontFamily: 'Cabin'
      }),
      draw_quanti_color_legend([0, 10, 20], ['#f7fbff', '#2171b5'], {
        fontFamily: 'Cabin'
      }),
      draw_symbols_legend([10, 100, 1_000], {
        fontFamily: 'Cabin'
      }),
      draw_khartis_swatch_legend([{ label: 'Actif', fill: '#4585f5' }], {
        fontFamily: 'Cabin'
      })
    ];

    for (const { markup } of svgDefinitions) {
      expect(markup).toContain('font-family="&quot;Cabin&quot;, sans-serif"');
      expect(markup).toContain('fill="transparent"');
      expect(markup).not.toContain('fill="white"');
    }
  });

  it('keeps the cross-zero sign legend inside the SVG viewBox bounds', () => {
    const svg = createLegendSvg(
      draw_symbols_legend([-100, -50, 50, 100], {
        type: 'circle',
        fill: '#4585f5'
      })
    );

    expect(svg.markup).toContain('sign_legend');

    const rectYs = [
      ...svg.markup.matchAll(/<g class="sign_legend"[^>]*>[\s\S]*?<\/g>/g)
    ].flatMap((block) =>
      [...block[0].matchAll(/<rect[^>]*y="([^"]+)"/g)].map((m) => Number(m[1]))
    );
    expect(rectYs.length).toBeGreaterThan(0);
    for (const y of rectYs) {
      expect(y).toBeLessThan(svg.height);
    }

    const svgWithoutSign = createLegendSvg(
      draw_symbols_legend([10, 100, 1_000], {
        type: 'circle',
        fill: '#4585f5'
      })
    );
    expect(svg.height).toBeGreaterThan(svgWithoutSign.height);
  });

  it('handles cross-zero proportional bars with the sign legend integrated', () => {
    const svg = createLegendSvg(
      draw_symbols_legend([-50, 100], {
        type: 'bar',
        fill: '#4585f5'
      })
    );

    expect(svg.markup).toContain('sign_legend');
    expect(svg.height).toBeGreaterThan(0);

    const rectYs = [
      ...svg.markup.matchAll(/<g class="sign_legend"[^>]*>[\s\S]*?<\/g>/g)
    ].flatMap((block) =>
      [...block[0].matchAll(/<rect[^>]*y="([^"]+)"/g)].map((m) => Number(m[1]))
    );
    expect(rectYs.length).toBeGreaterThan(0);
    for (const y of rectYs) {
      expect(y).toBeLessThan(svg.height);
    }
  });

  it('uses uniform section gaps between symbols, sign legend, nodata and note', () => {
    const svg = createLegendSvg(
      draw_symbols_legend([-100, -50, 50, 100], {
        type: 'circle',
        fill: '#4585f5',
        nodata: true,
        nodataLabel: 'Sans données',
        note: 'Source: Khartis'
      })
    );

    const signLegendBlock = /<g class="sign_legend"[^>]*>[\s\S]*?<\/g>/.exec(
      svg.markup
    )?.[0];
    expect(signLegendBlock).toBeDefined();
    const signRectYs = [
      ...(signLegendBlock ?? '').matchAll(/<rect[^>]*y="([\d.]+)"/g)
    ].map((m) => Number(m[1]));
    expect(signRectYs.length).toBe(2);
    const [plusBoxY, minusBoxY] = signRectYs;
    expect(minusBoxY).toBeGreaterThan(plusBoxY);

    const interBoxGap = minusBoxY - plusBoxY;
    expect(interBoxGap).toBeGreaterThan(0);
    expect(interBoxGap).toBeLessThan(40);

    const nodataMatch = /<g class="nodata">[\s\S]*?y1="([\d.]+)"/.exec(
      svg.markup
    );
    expect(nodataMatch).not.toBeNull();
    const nodataY = Number(nodataMatch?.[1]);
    expect(nodataY).toBeGreaterThan(minusBoxY);
  });

  it('escapes SVG text, colors, and paths in Khartis extensions', () => {
    const svg = createLegendSvg(
      draw_khartis_swatch_legend(
        [
          {
            label: '<img>',
            fill: '#fff" /><script>',
            symbol: 'M0,0" /><script>',
            patternFill: {
              defs: '<pattern id="safe"><rect /></pattern>',
              fillUrl: 'url(#safe)" /><script>'
            }
          }
        ],
        {
          type: 'symbol',
          title: '<script>'
        }
      )
    );

    expect(svg.markup).toContain('&lt;img&gt;');
    expect(svg.markup).toContain('&lt;script&gt;');
    expect(svg.markup).not.toContain('<script>');
  });

  it('gives every symbol swatch its own row so a sized legend reads at map scale', () => {
    const items = [
      { label: 'Large', symbol: 'M0,0', size: 48 },
      { label: 'Small', symbol: 'M0,0', size: 8 }
    ];
    const svg = draw_khartis_swatch_legend(items, { type: 'symbol' });
    const scales = [...svg.markup.matchAll(/scale\(([0-9.]+)\)/g)].map(
      (match) => Number(match[1])
    );
    const tops = [
      ...svg.markup.matchAll(/translate\([0-9.]+,([0-9.]+)\)/g)
    ].map((match) => Number(match[1]));

    expect(scales).toEqual([48 / 16, 8 / 16]);
    // The rows clear each other: the large swatch owns the height it needs.
    expect(tops[1] - tops[0]).toBeGreaterThan(24);

    const smaller = draw_khartis_swatch_legend(
      items.map((item) => ({ ...item, size: item.size / 2 })),
      { type: 'symbol' }
    );
    expect(smaller.height).toBeLessThan(svg.height);
  });

  it('draws pattern swatches as a colored box overlaid by the motif fill', () => {
    const svg = draw_khartis_swatch_legend(
      [
        {
          label: 'A',
          fill: '#2171b5',
          patternFill: {
            defs: '<pattern id="motif-a"><rect /></pattern>',
            fillUrl: 'url(#motif-a)'
          }
        }
      ],
      { type: 'pattern' }
    );

    expect(svg.markup).toContain('<pattern id="motif-a">');
    expect(svg.markup).toContain('fill="#2171b5"');
    expect(svg.markup).toContain('fill="url(#motif-a)" opacity="0.6"');
  });
});
