import { describe, expect, it } from 'vitest';
import { LegendPosition } from '$lib/features/commons/constants/ui.constants';
import type { PageItemBox } from '../stores/page-item-obstacles.store.svelte';
import {
  type GeoIndicationAnchor,
  type GeoIndicationFigure,
  type GeoIndicationsLayout,
  getDefaultGeoIndicationStyle,
  resolveAnchoredBox,
  resolveDefaultGeoIndicationAnchors,
  resolveDefaultGeoIndicationSide
} from './geo-indications-default-placement.utils';

const AREA = { width: 600, height: 400 };
const SIZES: Record<GeoIndicationFigure, { width: number; height: number }> = {
  scale: { width: 100, height: 30 },
  orientation: { width: 30, height: 40 },
  inset: { width: 100, height: 100 }
};

function createLayout(
  overrides: Partial<GeoIndicationsLayout> = {}
): GeoIndicationsLayout {
  return {
    area: AREA,
    frame: [0, 0, AREA.width, AREA.height],
    figures: (['scale', 'orientation', 'inset'] as const).map((id) => ({
      id,
      size: SIZES[id]
    })),
    obstacles: [],
    preferredSide: 'left',
    ...overrides
  };
}

function placeBoxes(
  layout: GeoIndicationsLayout
): Partial<Record<GeoIndicationFigure, PageItemBox>> {
  const anchors = resolveDefaultGeoIndicationAnchors(layout);
  return Object.fromEntries(
    layout.figures.map(({ id }) => [
      id,
      resolveAnchoredBox(
        anchors[id] as GeoIndicationAnchor,
        SIZES[id],
        layout.area
      )
    ])
  );
}

function intersects(a: PageItemBox, b: PageItemBox): boolean {
  return a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
}

function expectFreeOf(
  boxes: Partial<Record<GeoIndicationFigure, PageItemBox>>,
  obstacles: readonly PageItemBox[]
): void {
  const placed = Object.values(boxes) as PageItemBox[];
  placed.forEach((box, index) => {
    for (const other of [...obstacles, ...placed.slice(index + 1)]) {
      expect(intersects(box, other)).toBe(false);
    }
  });
}

describe('resolveDefaultGeoIndicationAnchors', () => {
  it('should stack the figures from the bottom corner of the map frame', () => {
    expect(resolveDefaultGeoIndicationAnchors(createLayout())).toEqual({
      scale: { side: 'left', offset: 24, bottom: 24 },
      orientation: { side: 'left', offset: 24, bottom: 66 },
      inset: { side: 'left', offset: 24, bottom: 118 }
    });
  });

  it('should keep the figures in the map frame when page texts take a band below it', () => {
    const boxes = placeBoxes(createLayout({ frame: [0, 30, 600, 340] }));

    expect(boxes.scale).toEqual([24, 286, 124, 316]);
    expect(Math.max(...Object.values(boxes).map((box) => box[3]))).toBe(316);
  });

  it('should lift the figures above the attribution and scale of a tiled basemap', () => {
    const mapControls: PageItemBox = [0, 330, 170, 400];
    const layout = createLayout({
      figures: [
        { id: 'orientation', size: SIZES.orientation },
        { id: 'inset', size: SIZES.inset }
      ],
      obstacles: [mapControls]
    });
    const boxes = placeBoxes(layout);

    expect(boxes.orientation).toEqual([24, 278, 54, 318]);
    expect(boxes.inset).toEqual([24, 166, 124, 266]);
    expectFreeOf(boxes, layout.obstacles);
  });

  it('should keep clear of the legend and the page texts', () => {
    const layout = createLayout({
      obstacles: [
        [10, 250, 160, 300],
        [20, 355, 300, 380]
      ]
    });
    const boxes = placeBoxes(layout);

    expectFreeOf(boxes, layout.obstacles);
    expect(boxes.scale?.[0]).toBe(24);
  });

  it('should move the stack to the other side when only that side has room', () => {
    const tallLegend: PageItemBox = [0, 40, 200, 400];
    const anchors = resolveDefaultGeoIndicationAnchors(
      createLayout({ obstacles: [tallLegend] })
    );

    expect(Object.values(anchors).map((anchor) => anchor.side)).toEqual([
      'right',
      'right',
      'right'
    ]);
    expect(anchors.scale).toEqual({ side: 'right', offset: 24, bottom: 24 });
  });

  it('should keep the preferred side when neither side has room', () => {
    const anchors = resolveDefaultGeoIndicationAnchors(
      createLayout({
        obstacles: [
          [0, 40, 200, 400],
          [400, 40, 600, 400]
        ]
      })
    );

    expect(anchors.scale?.side).toBe('left');
  });
});

describe('resolveDefaultGeoIndicationSide', () => {
  it('should prefer the side the legend leaves free', () => {
    const context = {
      legendVisible: true,
      legendPosition: LegendPosition.BOTTOM_LEFT,
      legendDragged: false
    };

    expect(resolveDefaultGeoIndicationSide(context)).toBe('right');
    expect(
      resolveDefaultGeoIndicationSide({ ...context, legendDragged: true })
    ).toBe('left');
    expect(
      resolveDefaultGeoIndicationSide({ ...context, legendVisible: false })
    ).toBe('left');
    expect(
      resolveDefaultGeoIndicationSide({
        ...context,
        legendPosition: LegendPosition.TOP_RIGHT
      })
    ).toBe('left');
  });
});

describe('getDefaultGeoIndicationStyle', () => {
  it('should scale the default position with the page zoom', () => {
    const style = getDefaultGeoIndicationStyle(
      { side: 'right', offset: 24, bottom: 66 },
      2
    );

    expect(style).toContain('right: 48px;');
    expect(style).toContain('bottom: 132px;');
    expect(style).toContain('transform-origin: bottom right;');
  });
});
