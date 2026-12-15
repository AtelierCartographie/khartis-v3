import { LegendPosition } from '$lib/features/commons/constants/ui.constants';
import type { PageItemBox } from '../stores/page-item-obstacles.store.svelte';

const DEFAULT_MARGIN_PX = 24;
// A figure is laid out at this height until its size is measured.
const UNMEASURED_FIGURE_HEIGHT_PX = 40;
const DEFAULT_STACK_GAP_PX = 12;

type HorizontalSide = 'left' | 'right';

export type GeoIndicationFigure = 'scale' | 'orientation' | 'inset';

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
  /** Figures at their default place, bottom-up, with their measured size. */
  figures: ReadonlyArray<{
    id: GeoIndicationFigure;
    size: { width: number; height: number } | null;
  }>;
  /** Boxes already taken: legend, page texts, map controls, moved figures. */
  obstacles: readonly PageItemBox[];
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
  const { area, frame, obstacles } = layout;
  const anchors: Partial<Record<GeoIndicationFigure, GeoIndicationAnchor>> = {};
  let bottom = frame[3] - DEFAULT_MARGIN_PX;
  let fits = true;

  for (const figure of layout.figures) {
    const width = figure.size?.width ?? 0;
    const height = figure.size?.height ?? UNMEASURED_FIGURE_HEIGHT_PX;
    const x0 =
      side === 'left'
        ? frame[0] + DEFAULT_MARGIN_PX
        : frame[2] - DEFAULT_MARGIN_PX - width;
    const boxAt = (y1: number): PageItemBox => [
      x0,
      y1 - height,
      x0 + width,
      y1
    ];

    // Each obstacle met lifts the figure above it, so the loop ends.
    let blocker = obstacles.find((obstacle) =>
      isBlockedBy(boxAt(bottom), obstacle)
    );
    while (blocker) {
      bottom = blocker[1] - DEFAULT_STACK_GAP_PX;
      blocker = obstacles.find((obstacle) =>
        isBlockedBy(boxAt(bottom), obstacle)
      );
    }

    if (bottom - height < frame[1] + DEFAULT_MARGIN_PX) {
      fits = false;
    }
    anchors[figure.id] = {
      side,
      offset: side === 'left' ? x0 : area.width - x0 - width,
      bottom: area.height - bottom
    };
    bottom -= height + DEFAULT_STACK_GAP_PX;
  }

  return { anchors, fits };
}

/**
 * Stacks the figures from a bottom corner of the map frame, each one above
 * the boxes already taken, on the preferred side, or on the other one when
 * only that one has room for the whole stack.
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
