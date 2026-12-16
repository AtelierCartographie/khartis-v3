import { LegendPosition } from '$lib/features/commons/constants/ui.constants';
import type { PageItemBox } from '../stores/page-item-obstacles.store.svelte';

const DEFAULT_MARGIN_PX = 24;
// A figure is laid out at this height until its size is measured.
const UNMEASURED_FIGURE_HEIGHT_PX = 40;
const DEFAULT_STACK_GAP_PX = 12;

type HorizontalSide = 'left' | 'right';

export type GeoIndicationFigure = 'scale' | 'orientation' | 'inset';

// As on a printed map, the north arrow sits beside the scale, on the bottom
// row; the inset map goes above that row instead of being pushed up by it.
const BOTTOM_ROW_FIGURES: ReadonlySet<GeoIndicationFigure> = new Set([
  'scale',
  'orientation'
]);

export interface GeoIndicationsPlacementContext {
  legendVisible: boolean;
  legendPosition: LegendPosition;
  legendDragged: boolean;
}

function legendOccupiesLeftSide(
  context: GeoIndicationsPlacementContext
): boolean {
  return (
    context.legendVisible &&
    !context.legendDragged &&
    (context.legendPosition === LegendPosition.TOP_LEFT ||
      context.legendPosition === LegendPosition.BOTTOM_LEFT)
  );
}

/** The side the figures take by default: the one the legend leaves free. */
export function resolveDefaultGeoIndicationSide(
  context: GeoIndicationsPlacementContext
): HorizontalSide {
  return legendOccupiesLeftSide(context) ? 'right' : 'left';
}

/**
 * Where a figure sits by default, in margin-box units: a side, the distance
 * from that side and the distance from the bottom.
 */
export interface GeoIndicationAnchor {
  side: HorizontalSide;
  offset: number;
  bottom: number;
}

export interface GeoIndicationsLayout {
  /** Size of the margin box the figures are laid out in. */
  area: { width: number; height: number };
  /** Map frame, in margin-box coordinates. */
  frame: PageItemBox;
  /** Figures at their default place, from the frame edge, with their measured size. */
  figures: ReadonlyArray<{
    id: GeoIndicationFigure;
    size: { width: number; height: number } | null;
  }>;
  /** Boxes the figures rise above: legend, page texts, moved figures. */
  obstacles: readonly PageItemBox[];
  /** MapLibre's scale and attribution: the bottom row continues beside them. */
  mapControls: readonly PageItemBox[];
  preferredSide: HorizontalSide;
}

// Obstacles keep the stack gap around them.
function isBlockedBy(box: PageItemBox, obstacle: PageItemBox): boolean {
  return (
    box[0] < obstacle[2] + DEFAULT_STACK_GAP_PX &&
    obstacle[0] - DEFAULT_STACK_GAP_PX < box[2] &&
    box[1] < obstacle[3] + DEFAULT_STACK_GAP_PX &&
    obstacle[1] - DEFAULT_STACK_GAP_PX < box[3]
  );
}

function stackFigures(
  layout: GeoIndicationsLayout,
  side: HorizontalSide
): {
  anchors: Partial<Record<GeoIndicationFigure, GeoIndicationAnchor>>;
  fits: boolean;
} {
  const { area, frame, obstacles, mapControls } = layout;
  const anchors: Partial<Record<GeoIndicationFigure, GeoIndicationAnchor>> = {};
  let fits = true;
  const edge =
    side === 'left'
      ? frame[0] + DEFAULT_MARGIN_PX
      : frame[2] - DEFAULT_MARGIN_PX;
  const sizeOf = (figure: GeoIndicationsLayout['figures'][number]) => ({
    width: figure.size?.width ?? 0,
    height: figure.size?.height ?? UNMEASURED_FIGURE_HEIGHT_PX
  });
  // Box whose side towards the frame edge is at `x`, with its bottom at `y1`.
  const boxAt = (
    x: number,
    y1: number,
    size: { width: number; height: number }
  ): PageItemBox =>
    side === 'left'
      ? [x, y1 - size.height, x + size.width, y1]
      : [x - size.width, y1 - size.height, x, y1];
  // Where the next figure starts once past a box, towards the frame middle.
  const pastBox = (box: PageItemBox): number =>
    side === 'left'
      ? box[2] + DEFAULT_STACK_GAP_PX
      : box[0] - DEFAULT_STACK_GAP_PX;
  const place = (id: GeoIndicationFigure, box: PageItemBox) => {
    if (
      box[1] < frame[1] + DEFAULT_MARGIN_PX ||
      box[0] < frame[0] + DEFAULT_MARGIN_PX ||
      box[2] > frame[2] - DEFAULT_MARGIN_PX
    ) {
      fits = false;
    }
    anchors[id] = {
      side,
      offset: side === 'left' ? box[0] : area.width - box[2],
      bottom: area.height - box[3]
    };
  };

  const rowFigures = layout.figures.filter(({ id }) =>
    BOTTOM_ROW_FIGURES.has(id)
  );
  let rowBottom = frame[3] - DEFAULT_MARGIN_PX;
  let row: [GeoIndicationFigure, PageItemBox][] = [];
  for (;;) {
    row = [];
    let x = edge;
    for (const figure of rowFigures) {
      const size = sizeOf(figure);
      let box = boxAt(x, rowBottom, size);
      // Each control met moves the figure past it, so the loop ends.
      let control = mapControls.find((item) => isBlockedBy(box, item));
      while (control) {
        x = pastBox(control);
        box = boxAt(x, rowBottom, size);
        control = mapControls.find((item) => isBlockedBy(box, item));
      }
      row.push([figure.id, box]);
      x = pastBox(box);
    }

    // Each obstacle met lifts the whole row above it, so the loop ends.
    const blocker = obstacles.find((obstacle) =>
      row.some(([, box]) => isBlockedBy(box, obstacle))
    );
    if (!blocker) {
      break;
    }
    rowBottom = blocker[1] - DEFAULT_STACK_GAP_PX;
  }
  for (const [id, box] of row) {
    place(id, box);
  }

  // The other figures rise from the frame edge above everything placed.
  const taken = [...obstacles, ...mapControls, ...row.map(([, box]) => box)];
  for (const figure of layout.figures) {
    if (BOTTOM_ROW_FIGURES.has(figure.id)) {
      continue;
    }
    const size = sizeOf(figure);
    let bottom = frame[3] - DEFAULT_MARGIN_PX;
    let blocker = taken.find((item) =>
      isBlockedBy(boxAt(edge, bottom, size), item)
    );
    while (blocker) {
      bottom = blocker[1] - DEFAULT_STACK_GAP_PX;
      blocker = taken.find((item) =>
        isBlockedBy(boxAt(edge, bottom, size), item)
      );
    }
    const box = boxAt(edge, bottom, size);
    place(figure.id, box);
    taken.push(box);
  }

  return { anchors, fits };
}

/**
 * Lays the figures out from a bottom corner of the map frame: the scale and
 * the north arrow side by side on the bottom row, beside MapLibre's controls,
 * and the inset map above them, all clear of the legend and the page texts.
 * They take the preferred side, or the other one when only that one has room.
 */
export function resolveDefaultGeoIndicationAnchors(
  layout: GeoIndicationsLayout
): Partial<Record<GeoIndicationFigure, GeoIndicationAnchor>> {
  const preferred = stackFigures(layout, layout.preferredSide);
  if (preferred.fits) {
    return preferred.anchors;
  }

  const other = stackFigures(
    layout,
    layout.preferredSide === 'left' ? 'right' : 'left'
  );
  return other.fits ? other.anchors : preferred.anchors;
}

/** Box of a figure at its default anchor, in margin-box units: [x0, y0, x1, y1]. */
export function resolveAnchoredBox(
  anchor: GeoIndicationAnchor,
  size: { width: number; height: number },
  area: { width: number; height: number }
): PageItemBox {
  const x0 =
    anchor.side === 'left'
      ? anchor.offset
      : area.width - anchor.offset - size.width;
  const y1 = area.height - anchor.bottom;
  return [x0, y1 - size.height, x0 + size.width, y1];
}

/** Position style of a figure at its default anchor, at the page zoom. */
export function getDefaultGeoIndicationStyle(
  { side, offset, bottom }: GeoIndicationAnchor,
  pageScale: number
): string {
  const horizontal =
    side === 'left'
      ? `left: ${offset * pageScale}px; right: auto;`
      : `right: ${offset * pageScale}px; left: auto;`;

  return `${horizontal} top: auto; bottom: ${bottom * pageScale}px; transform-origin: bottom ${side};`;
}
