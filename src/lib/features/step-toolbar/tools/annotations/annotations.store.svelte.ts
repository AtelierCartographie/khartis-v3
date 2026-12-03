import {
  AnnotationKind,
  DrawingType
} from '$lib/features/commons/constants/ui.constants';
import {
  ANNOTATION_ROLE,
  getShapeDefaultDimensions
} from '$lib/features/commons/constants';
import { TextAlign } from '$lib/features/commons/types/enums';
import { hslToHex } from '$lib/features/commons/utils/color-utils';
import { snapPointToPageGrid } from '$lib/features/commons/utils/page-grid.utils';
import { createToolStore } from '$lib/features/commons/utils/store.utils.svelte';
import {
  PRINT_STANDARD_TOKENS,
  resolveLayoutSizingTokens
} from '$lib/features/commons/utils/layout-sizing.utils';
import {
  CARTOGRAPHIC_FONT_FAMILY,
  clampFontSize,
  DEFAULT_FONT_SIZE,
  normalizeFontFamily
} from '$lib/features/step-toolbar/fonts.constants';
import {
  getFormatLayoutSizingContext,
  getFormatState
} from '$lib/features/step-toolbar/tools/format/format.store.svelte';
import { basemapService, getBasemapStyleAttribution } from '$lib/features/map';
import { basemapStyleStore } from '$lib/features/commons/stores/basemap-style.store.svelte';
import { m } from '$lib/paraglide/messages';
import { getLocale } from '$lib/paraglide/runtime.js';
import type {
  Annotation,
  AnnotationPlacementPreview,
  AnnotationsState,
  AnnotationStyle,
  PageElementRole
} from '../../types/annotations.types';
import { resolveAnnotationCoordinateSpace } from '../../types/annotations.types';
import {
  clampAnnotationPosition,
  clampPageElementPosition,
  fitRestoredPageElementPosition,
  getAnnotationGridOrigin,
  getNonPageAnnotationSpawnPosition,
  getPageElementPosition,
  getPageNoteSpawnPosition,
  isBottomRightPageElementRole,
  isGridEnabled,
  isPageElementRole,
  reconcileAutoPageElementStyle,
  remapPageElementPosition,
  resolvePageLayout,
  shouldSnapAutoPageElement
} from './annotations-page-layout.utils';
import {
  getKnownPageElementDefaultContents,
  getPageElementDefaultContent,
  getPageElementRolesWrittenAsFreeText,
  getSourcePrefix,
  getBasemapSourcePrefix,
  isBasemapSourcePrefixOnly,
  hasPageElementDefaultWording,
  isLegacyPageElementContent,
  isSourcePrefixOnly,
  resolveMapYear
} from './annotations-placeholders.utils';

const ANNOTATION_ID_PREFIX = 'annotation-';
const NOTE_FONT_SIZE = 9;
const MAIN_TEXT_COLOR = '#000000';
const NOTE_TEXT_COLOR = '#6f6f6f';
const DEFAULT_DRAWING_SMOOTHNESS = 0;

const DEFAULT_STATE: AnnotationsState = {
  visible: true,
  items: [],
  selectedId: null,
  activeType: AnnotationKind.TEXT,
  predefinedStyle: ANNOTATION_ROLE.NOTE,
  textContent: '',
  creationMode: 'idle',
  pendingType: null,
  pendingContent: null,
  pendingStyle: null,
  previewGeometry: null,
  drawingModeType: DrawingType.LINE,
  drawingInProgress: [],
  defaultStyle: {
    font: CARTOGRAPHIC_FONT_FAMILY,
    fontSize: NOTE_FONT_SIZE,
    bold: false,
    italic: true,
    underlined: false,
    textAlign: TextAlign.Center,
    opacity: 100,
    color: NOTE_TEXT_COLOR,
    smoothness: DEFAULT_DRAWING_SMOOTHNESS
  }
};

type AnnotationsActions = {
  setVisibility: (visible: boolean) => void;
  setState: (newState: Partial<AnnotationsState>) => void;
  addAnnotation: (type: AnnotationKind, content: string) => void;
  beginPlacement: (type: AnnotationKind, content: unknown) => void;
  updatePlacement: (previewGeometry: AnnotationPlacementPreview | null) => void;
  commitPlacement: (
    previewGeometry?: AnnotationPlacementPreview | null
  ) => Annotation | null;
  cancelPlacement: () => void;
  beginDrawing: (type: DrawingType) => void;
  addDrawingPoint: (point: { x: number; y: number }) => void;
  updateDrawing: (points: { x: number; y: number }[]) => void;
  removeLastDrawingPoint: () => void;
  finishDrawing: () => Annotation | null;
  cancelDrawing: () => void;
  selectAnnotation: (id: string | null) => void;
  updateAnnotation: (id: string, updates: Partial<Annotation>) => void;
  removeAnnotation: (id: string) => void;
  setActiveType: (type: AnnotationKind) => void;
  setPredefinedStyle: (styleName: string) => void;
  setTextContent: (content: string) => void;
  updateDefaultStyle: (styleUpdates: Partial<AnnotationStyle>) => void;
  applyStyle: (styleUpdates: Partial<AnnotationStyle>) => void;
  duplicateAnnotation: (id: string) => void;
  moveAnnotation: (id: string, newPosition: { x: number; y: number }) => void;
  toggleVisibility: (id: string) => void;
  clearAll: () => void;
  toggleStyleProperty: (property: 'bold' | 'italic' | 'underlined') => void;
  setTextAlign: (align: TextAlign) => void;
  initPageElements: (options?: {
    withPlaceholders?: boolean;
    visible?: boolean;
  }) => void;
  refreshPageElementPlaceholders: () => void;
  setPageElementsVisibility: (visible: boolean) => void;
  redistributePageElements: (
    layout?: {
      width?: number;
      height?: number;
      margins?: {
        top: number;
        bottom: number;
        left: number;
        right: number;
      };
    },
    previousPage?: { width: number; height: number }
  ) => void;
};

const PREDEFINED_STYLES: Record<string, Partial<AnnotationStyle>> = {
  note: {
    fontSize: NOTE_FONT_SIZE,
    bold: false,
    italic: true,
    color: NOTE_TEXT_COLOR
  },
  title: {
    fontSize: PRINT_STANDARD_TOKENS.annotations.titleFontSize,
    bold: true,
    italic: false,
    color: MAIN_TEXT_COLOR,
    textAlign: TextAlign.Left
  },
  subtitle: {
    fontSize: PRINT_STANDARD_TOKENS.annotations.subtitleFontSize,
    bold: false,
    italic: false,
    color: MAIN_TEXT_COLOR,
    textAlign: TextAlign.Left
  },
  caption: {
    fontSize: 12,
    bold: false,
    italic: false,
    color: MAIN_TEXT_COLOR
  }
};

function toComparableColor(color: AnnotationStyle['color']): string {
  if (!color) return MAIN_TEXT_COLOR;
  if (typeof color === 'string') return color.toLowerCase();
  return hslToHex(color.hue, color.saturation, color.lightness).toLowerCase();
}

// Page texts keep the size of their print format rather than the preset one.
function getPageElementFontSize(role: Annotation['role']): number | null {
  const fmt = getFormatState();
  const tokens = resolveLayoutSizingTokens(getFormatLayoutSizingContext(fmt));
  switch (role) {
    case ANNOTATION_ROLE.TITLE:
      return tokens.annotations.titleFontSize;
    case ANNOTATION_ROLE.SUBTITLE:
      return tokens.annotations.subtitleFontSize;
    case ANNOTATION_ROLE.SOURCE:
    case ANNOTATION_ROLE.BASEMAP_SOURCE:
    case ANNOTATION_ROLE.SIGNATURE:
    case ANNOTATION_ROLE.CREDIT:
      return tokens.annotations.captionFontSize;
    default:
      return null;
  }
}

function matchesPredefinedStyle(
  style: AnnotationStyle,
  styleName: string,
  role: Annotation['role']
): boolean {
  const preset = PREDEFINED_STYLES[styleName];
  if (!preset) return false;
  const pageFontSize =
    role && getPredefinedStyleForRole(role) === styleName
      ? getPageElementFontSize(role)
      : null;
  return Object.entries(preset).every(([key, expected]) => {
    switch (key) {
      case 'fontSize': {
        const fontSize = clampFontSize(style.fontSize, DEFAULT_FONT_SIZE);
        return fontSize === expected || fontSize === pageFontSize;
      }
      case 'bold':
        return !!style.bold === expected;
      case 'italic':
        return !!style.italic === expected;
      case 'color':
        return (
          toComparableColor(style.color) ===
          toComparableColor(expected as AnnotationStyle['color'])
        );
      default:
        return style[key as keyof AnnotationStyle] === expected;
    }
  });
}

/**
 * The predefined style the text style still matches, the remembered one
 * first; null once the user has changed a setting of the preset.
 */
export function resolveMatchingPredefinedStyle(
  style: AnnotationStyle,
  preferred: string,
  role?: Annotation['role']
): string | null {
  const candidates = [
    preferred,
    ...Object.keys(PREDEFINED_STYLES).filter((name) => name !== preferred)
  ];
  return (
    candidates.find((name) => matchesPredefinedStyle(style, name, role)) ?? null
  );
}

function normalizeAnnotationStyleUpdates(
  styleUpdates: Partial<AnnotationStyle>
): Partial<AnnotationStyle> {
  const normalizedUpdates: Partial<AnnotationStyle> = { ...styleUpdates };
  if (styleUpdates.opacity !== undefined) {
    normalizedUpdates.opacity = normalizeOpacityPercent(styleUpdates.opacity);
  }
  if (styleUpdates.font !== undefined) {
    normalizedUpdates.font =
      normalizeFontFamily(styleUpdates.font) ?? CARTOGRAPHIC_FONT_FAMILY;
  }
  if (styleUpdates.fontSize !== undefined) {
    normalizedUpdates.fontSize = clampFontSize(
      styleUpdates.fontSize,
      DEFAULT_FONT_SIZE
    );
  }
  return normalizedUpdates;
}

function getPredefinedStyleForItem(item: Annotation): string | null {
  if (item.type !== AnnotationKind.TEXT) {
    return null;
  }

  return getPredefinedStyleForRole(item.role);
}

function getPredefinedStyleForRole(role: Annotation['role']): string | null {
  switch (role) {
    case ANNOTATION_ROLE.TITLE:
      return ANNOTATION_ROLE.TITLE;
    case ANNOTATION_ROLE.SUBTITLE:
      return ANNOTATION_ROLE.SUBTITLE;
    case ANNOTATION_ROLE.SOURCE:
    case ANNOTATION_ROLE.BASEMAP_SOURCE:
    case ANNOTATION_ROLE.SIGNATURE:
    case ANNOTATION_ROLE.CREDIT:
      return 'caption';
    case ANNOTATION_ROLE.NOTE:
      return ANNOTATION_ROLE.NOTE;
    default:
      return null;
  }
}

type DrawingPoint = {
  x: number;
  y: number;
};

function cloneStyle(
  style: AnnotationStyle | null | undefined
): AnnotationStyle {
  return style ? { ...style } : {};
}

function createAnnotationId(): string {
  return `${ANNOTATION_ID_PREFIX}${Date.now()}`;
}

function buildPendingStyle(
  type: AnnotationKind,
  baseStyle: AnnotationStyle,
  content?: unknown
): AnnotationStyle {
  const nextStyle: AnnotationStyle = { ...baseStyle };

  if (type === AnnotationKind.DRAWING) {
    nextStyle.drawingType = resolveDrawingType(content, baseStyle.drawingType);
  }

  if (type === AnnotationKind.SHAPE) {
    const defaultDimensions = getShapeDefaultDimensions(String(content ?? ''));
    nextStyle.shapeWidth = defaultDimensions.width;
    nextStyle.shapeHeight = defaultDimensions.height;
  }

  return nextStyle;
}

function clearCreationState(state: AnnotationsState): void {
  state.creationMode = 'idle';
  state.pendingType = null;
  state.pendingContent = null;
  state.pendingStyle = null;
  state.previewGeometry = null;
  state.drawingInProgress = [];
}

// Map anchors use map-area coordinates; the overlay re-adds page margins.
// The map area is the map frame, which can sit anywhere on the page: it
// is no longer the margin box.
function toMapAreaLocalPosition(position: { x: number; y: number }): {
  x: number;
  y: number;
} {
  const { mapFrame } = getFormatState();
  return {
    x: position.x - mapFrame.left,
    y: position.y - mapFrame.top
  };
}

// Every annotation the user places on the map follows it; one placed in the
// page margins, and the page elements (title, subtitle, source, credit,
// which carry a role), stay on the page.
const MAP_ANCHORABLE_SHAPE_KINDS: ReadonlySet<AnnotationKind> = new Set([
  AnnotationKind.SHAPE,
  AnnotationKind.DRAWING,
  AnnotationKind.TEXT,
  AnnotationKind.IMAGE
]);

// The overlay writes WGS84 anchors for new map-space shapes on first render.
function isInsideMapFrame(position: { x: number; y: number }): boolean {
  const { width, height, mapFrame } = getFormatState();
  return (
    position.x >= mapFrame.left &&
    position.x <= width - mapFrame.right &&
    position.y >= mapFrame.top &&
    position.y <= height - mapFrame.bottom
  );
}

function anchorShapeToMap(annotation: Annotation): Annotation {
  if (
    annotation.role ||
    !MAP_ANCHORABLE_SHAPE_KINDS.has(annotation.type) ||
    !isInsideMapFrame(annotation.position)
  ) {
    return annotation;
  }

  return {
    ...annotation,
    coordinateSpace: 'map',
    position: toMapAreaLocalPosition(annotation.position)
  };
}

function createPlacedAnnotation(
  previewGeometry: AnnotationPlacementPreview,
  style: AnnotationStyle
): Annotation {
  return {
    id: createAnnotationId(),
    type: previewGeometry.type,
    content: previewGeometry.content,
    position: previewGeometry.position,
    coordinateSpace: previewGeometry.coordinateSpace,
    positionMode: 'manual',
    style: {
      ...style,
      ...(previewGeometry.style ?? {}),
      ...(previewGeometry.type === AnnotationKind.SHAPE
        ? {
            shapeWidth: previewGeometry.size.width,
            shapeHeight: previewGeometry.size.height
          }
        : {})
    }
  };
}

function resolveDrawingType(
  content: unknown,
  fallbackType?: DrawingType
): DrawingType {
  if (content === DrawingType.ZONE) {
    return DrawingType.ZONE;
  }

  if (content === DrawingType.LINE) {
    return DrawingType.LINE;
  }

  return fallbackType ?? DrawingType.LINE;
}

function createDefaultDrawingPoints(type: DrawingType): DrawingPoint[] {
  if (type === DrawingType.ZONE) {
    return [
      { x: 0, y: 0 },
      { x: 132, y: 0 },
      { x: 112, y: 72 },
      { x: 24, y: 72 }
    ];
  }

  return [
    { x: 0, y: 8 },
    { x: 44, y: 0 },
    { x: 92, y: 12 },
    { x: 132, y: 4 }
  ];
}

function isEmptyContent(content: unknown): boolean {
  return typeof content !== 'string' || content.trim().length === 0;
}

function normalizeOpacityPercent(
  opacity: number | undefined
): number | undefined {
  if (opacity === undefined) {
    return undefined;
  }

  const rawValue = Number(opacity);
  if (!Number.isFinite(rawValue)) {
    return undefined;
  }

  const percentValue = rawValue <= 1 ? rawValue * 100 : rawValue;
  return Math.max(0, Math.min(100, percentValue));
}

function getMinimumDrawingPoints(type: DrawingType): number {
  return type === DrawingType.ZONE ? 3 : 2;
}

function normalizeDrawingPoints(points: DrawingPoint[]): DrawingPoint[] {
  const normalized: DrawingPoint[] = [];

  for (const point of points) {
    const previous = normalized[normalized.length - 1];
    if (
      previous &&
      Math.abs(previous.x - point.x) < 1 &&
      Math.abs(previous.y - point.y) < 1
    ) {
      continue;
    }

    normalized.push({
      x: Math.round(point.x * 100) / 100,
      y: Math.round(point.y * 100) / 100
    });
  }

  return normalized;
}

// Le fond tuilé impose son propre crédit : sans lui, une carte exportée sur des
// tuiles IGN ou OpenStreetMap ne mentionne aucune de ses sources.
function resolveBasemapSourceText(): string {
  const metadata = basemapService.currentBasemap?.metadata;
  // An imported basemap has no known source: the user is asked for it.
  const joinedSource = metadata?.isCustom ? '' : metadata?.source || '';
  const tiledCredit = getBasemapStyleAttribution(
    basemapStyleStore.selectedStyle
  );

  return [joinedSource, tiledCredit].filter(Boolean).join(' — ');
}

const { actions, getState } = createToolStore<
  AnnotationsState,
  AnnotationsActions
>(
  DEFAULT_STATE,
  (s) => ({
    // The project restore goes through here, after the format store: page
    // texts saved in an older layout come back on the page whatever step
    // opens first.
    setState: (newState: Partial<AnnotationsState>) => {
      const layout = resolvePageLayout();
      Object.assign(
        s,
        newState.items
          ? {
              ...newState,
              items: newState.items.map((item) =>
                isPageElementRole(item.role)
                  ? {
                      ...item,
                      position: fitRestoredPageElementPosition(
                        item.position,
                        item.role,
                        layout,
                        item.style
                      )
                    }
                  : item
              )
            }
          : newState
      );
    },
    setVisibility: (visible: boolean) => {
      s.visible = visible;
      if (!visible) {
        s.selectedId = null;
        clearCreationState(s);
      }
    },
    addAnnotation: (type: AnnotationKind, content: string) => {
      if (type === AnnotationKind.TEXT && isEmptyContent(content)) {
        return;
      }

      const layout = resolvePageLayout();
      const drawingType =
        type === AnnotationKind.DRAWING
          ? resolveDrawingType(content, s.defaultStyle.drawingType)
          : null;
      const style = buildPendingStyle(type, s.defaultStyle, content);
      const nonPageItemsCount = s.items.filter(
        (item) => item.role == null
      ).length;
      const bottomRightItemsCount = s.items.filter(
        (item) =>
          isPageElementRole(item.role) &&
          (isBottomRightPageElementRole(item.role) ||
            item.role === ANNOTATION_ROLE.NOTE)
      ).length;
      const normalizedContent =
        type === AnnotationKind.DRAWING && drawingType
          ? createDefaultDrawingPoints(drawingType)
          : content;
      const isFreePageNote = type === AnnotationKind.TEXT;
      const position = isFreePageNote
        ? getPageNoteSpawnPosition(bottomRightItemsCount, layout)
        : getNonPageAnnotationSpawnPosition(
            type,
            style,
            nonPageItemsCount,
            layout,
            'page',
            normalizedContent
          );

      const newAnnotation: Annotation = {
        id: createAnnotationId(),
        type,
        content: normalizedContent,
        position,
        coordinateSpace: 'page',
        positionMode: 'manual',
        style,
        ...(isFreePageNote ? { role: ANNOTATION_ROLE.NOTE } : {})
      };
      s.items = [...s.items, newAnnotation];
      s.selectedId = newAnnotation.id;
      s.activeType = type;
      clearCreationState(s);
    },
    beginPlacement: (type: AnnotationKind, content: unknown) => {
      if (type === AnnotationKind.TEXT && isEmptyContent(content)) {
        return;
      }

      clearCreationState(s);
      s.creationMode = 'placing';
      s.pendingType = type;
      s.pendingContent = content;
      s.pendingStyle = buildPendingStyle(type, s.defaultStyle, content);
      s.previewGeometry = null;
      s.selectedId = null;
      s.activeType = type;
    },
    updatePlacement: (previewGeometry: AnnotationPlacementPreview | null) => {
      if (s.creationMode !== 'placing') {
        return;
      }

      s.previewGeometry = previewGeometry;
    },
    commitPlacement: (previewGeometry?: AnnotationPlacementPreview | null) => {
      if (s.creationMode !== 'placing' || !s.pendingType || !s.pendingStyle) {
        return null;
      }

      const resolvedPreview = previewGeometry ?? s.previewGeometry;
      if (!resolvedPreview) {
        return null;
      }

      const newAnnotation = anchorShapeToMap(
        createPlacedAnnotation(
          {
            ...resolvedPreview,
            content: resolvedPreview.content ?? s.pendingContent
          },
          s.pendingStyle
        )
      );

      s.items = [...s.items, newAnnotation];
      s.selectedId = newAnnotation.id;
      s.activeType = newAnnotation.type;
      clearCreationState(s);

      return newAnnotation;
    },
    cancelPlacement: () => {
      clearCreationState(s);
    },
    selectAnnotation: (id: string | null) => {
      clearCreationState(s);
      s.selectedId = id;
      if (id) {
        const placeholder = s.items.find(
          (i) =>
            i.id === id &&
            (i.role === ANNOTATION_ROLE.SOURCE ||
              i.role === ANNOTATION_ROLE.BASEMAP_SOURCE) &&
            hasPageElementDefaultWording(i)
        );
        // « Ajouter une source » turns into « Source : », and « Préciser la
        // source du fond de carte » into « Fond de carte : », ready to complete.
        if (placeholder) {
          const prefix =
            placeholder.role === ANNOTATION_ROLE.SOURCE
              ? getSourcePrefix()
              : getBasemapSourcePrefix();
          s.items = s.items.map((i) =>
            i.id === id ? { ...i, content: prefix } : i
          );
        }

        const item = s.items.find((i) => i.id === id);
        if (item) {
          s.activeType = item.type;
          const predefinedStyle = getPredefinedStyleForItem(item);
          if (predefinedStyle) {
            s.predefinedStyle = predefinedStyle;
          }
          if (item.style) {
            s.defaultStyle = { ...s.defaultStyle, ...item.style };
          }
        }
      }
    },
    updateAnnotation: (id: string, updates: Partial<Annotation>) => {
      s.items = s.items.map((item) =>
        item.id === id ? { ...item, ...updates } : item
      );
    },
    removeAnnotation: (id: string) => {
      s.items = s.items.filter((item) => item.id !== id);
      if (s.selectedId === id) {
        s.selectedId = null;
      }
    },
    setActiveType: (type: AnnotationKind) => {
      clearCreationState(s);
      if (s.selectedId) {
        const selectedItem = s.items.find((item) => item.id === s.selectedId);
        if (selectedItem?.type !== type) {
          s.selectedId = null;
        }
      }
      s.activeType = type;
    },
    beginDrawing: (type: DrawingType) => {
      clearCreationState(s);
      s.creationMode = 'drawing';
      s.pendingType = AnnotationKind.DRAWING;
      s.pendingContent = type;
      s.pendingStyle = buildPendingStyle(
        AnnotationKind.DRAWING,
        s.defaultStyle,
        type
      );
      s.drawingModeType = type;
      s.selectedId = null;
      s.activeType = AnnotationKind.DRAWING;
    },
    addDrawingPoint: (point: { x: number; y: number }) => {
      if (s.creationMode !== 'drawing') {
        return;
      }

      s.drawingInProgress = [...s.drawingInProgress, point];
    },
    updateDrawing: (points: { x: number; y: number }[]) => {
      if (s.creationMode !== 'drawing') {
        return;
      }

      s.drawingInProgress = [...points];
    },
    removeLastDrawingPoint: () => {
      if (s.creationMode === 'drawing' && s.drawingInProgress.length > 0) {
        s.drawingInProgress = s.drawingInProgress.slice(0, -1);
      }
    },
    finishDrawing: () => {
      const points = normalizeDrawingPoints(s.drawingInProgress);
      if (points.length < getMinimumDrawingPoints(s.drawingModeType)) {
        s.drawingInProgress = points;
        return null;
      }

      const minX = Math.min(...points.map((p) => p.x));
      const minY = Math.min(...points.map((p) => p.y));
      const relativePoints = points.map((p) => ({
        x: p.x - minX,
        y: p.y - minY
      }));

      const layout = resolvePageLayout();
      const style: AnnotationStyle = {
        ...cloneStyle(s.pendingStyle ?? s.defaultStyle),
        drawingType: s.drawingModeType
      };
      const position = clampAnnotationPosition(
        { x: minX, y: minY },
        AnnotationKind.DRAWING,
        style,
        layout,
        'page',
        relativePoints
      );

      const newAnnotation = anchorShapeToMap({
        id: createAnnotationId(),
        type: AnnotationKind.DRAWING,
        content: relativePoints,
        position,
        coordinateSpace: 'page',
        positionMode: 'manual',
        style
      });

      s.items = [...s.items, newAnnotation];
      s.selectedId = newAnnotation.id;
      s.activeType = AnnotationKind.DRAWING;
      clearCreationState(s);

      return newAnnotation;
    },
    cancelDrawing: () => {
      clearCreationState(s);
    },
    setPredefinedStyle: (styleName: string) => {
      const style = PREDEFINED_STYLES[styleName];
      if (style) {
        s.predefinedStyle = styleName;
        s.defaultStyle = { ...s.defaultStyle, ...style };
        if (s.pendingStyle) {
          s.pendingStyle = { ...s.pendingStyle, ...style };
        }

        if (s.selectedId) {
          s.items = s.items.map((item) =>
            item.id === s.selectedId
              ? { ...item, style: { ...(item.style ?? {}), ...style } }
              : item
          );
        }
      }
    },
    setTextContent: (content: string) => {
      s.textContent = content;
      if (
        s.creationMode === 'placing' &&
        s.pendingType === AnnotationKind.TEXT
      ) {
        s.pendingContent = content;
      }
    },
    updateDefaultStyle: (styleUpdates: Partial<AnnotationStyle>) => {
      const normalizedUpdates = normalizeAnnotationStyleUpdates(styleUpdates);
      s.defaultStyle = { ...s.defaultStyle, ...normalizedUpdates };
      if (s.pendingStyle) {
        s.pendingStyle = { ...s.pendingStyle, ...normalizedUpdates };
      }
    },
    applyStyle: (styleUpdates: Partial<AnnotationStyle>) => {
      const normalizedUpdates = normalizeAnnotationStyleUpdates(styleUpdates);
      s.defaultStyle = { ...s.defaultStyle, ...normalizedUpdates };
      if (s.pendingStyle) {
        s.pendingStyle = { ...s.pendingStyle, ...normalizedUpdates };
      }

      if (s.selectedId) {
        s.items = s.items.map((item) =>
          item.id === s.selectedId
            ? {
                ...item,
                style: { ...(item.style ?? {}), ...normalizedUpdates }
              }
            : item
        );
      }
    },
    duplicateAnnotation: (id: string) => {
      const original = s.items.find((item) => item.id === id);
      if (original) {
        const duplicatedContent =
          original.type === AnnotationKind.TEXT &&
          typeof original.content === 'string'
            ? `${original.content}${m.copy_suffix()}`
            : Array.isArray(original.content)
              ? original.content.map((point) =>
                  typeof point === 'object' && point !== null
                    ? { ...point }
                    : point
                )
              : original.content;

        const duplicate: Annotation = {
          ...original,
          id: createAnnotationId(),
          content: duplicatedContent,
          style: original.style ? { ...original.style } : undefined,
          coordinateSpace: resolveAnnotationCoordinateSpace(original),
          positionMode: 'manual',
          position: snapPointToPageGrid(
            {
              x: original.position.x + 20,
              y: original.position.y + 20
            },
            isGridEnabled(),
            getAnnotationGridOrigin(resolveAnnotationCoordinateSpace(original))
          )
        };
        s.items = [...s.items, duplicate];
        s.selectedId = duplicate.id;
      }
    },
    moveAnnotation: (id: string, newPosition: { x: number; y: number }) => {
      s.items = s.items.map((item) =>
        item.id === id
          ? {
              ...item,
              coordinateSpace: resolveAnnotationCoordinateSpace(item),
              position: isPageElementRole(item.role)
                ? clampPageElementPosition(
                    newPosition,
                    item.role,
                    resolvePageLayout(),
                    true,
                    item.style
                  )
                : snapPointToPageGrid(
                    newPosition,
                    isGridEnabled(),
                    getAnnotationGridOrigin(
                      resolveAnnotationCoordinateSpace(item)
                    )
                  ),
              positionMode: 'manual'
            }
          : item
      );
    },
    toggleVisibility: (id: string) => {
      s.items = s.items.map((item) =>
        item.id === id ? { ...item, visible: !item.visible } : item
      );
    },
    clearAll: () => {
      s.items = [];
      s.selectedId = null;
      clearCreationState(s);
    },
    toggleStyleProperty: (property: 'bold' | 'italic' | 'underlined') => {
      const nextValue = !s.defaultStyle[property];
      s.defaultStyle = {
        ...s.defaultStyle,
        [property]: nextValue
      };
      if (s.pendingStyle) {
        s.pendingStyle = {
          ...s.pendingStyle,
          [property]: nextValue
        };
      }
    },
    setTextAlign: (align: TextAlign) => {
      s.defaultStyle = { ...s.defaultStyle, textAlign: align };
      if (s.pendingStyle) {
        s.pendingStyle = { ...s.pendingStyle, textAlign: align };
      }
    },
    initPageElements: (options) => {
      const withPlaceholders = options?.withPlaceholders ?? false;
      const visible = options?.visible ?? true;
      const layout = resolvePageLayout();
      const basemapSource = resolveBasemapSourceText();
      const year = resolveMapYear();

      const hasPageElements = s.items.some((item) =>
        isPageElementRole(item.role)
      );
      if (hasPageElements) {
        // Older projects keep an untouched note, now dropped, and their
        // texts in the wording of the time: « Réalisé avec Khartis », and
        // the basemap source without its « Fond de carte : » lead-in.
        const keptItems = s.items.filter(
          (item) =>
            item.role !== ANNOTATION_ROLE.SIGNATURE ||
            !isLegacyPageElementContent(item.role, item.content)
        );
        s.items = keptItems.map((item) => {
          if (!isPageElementRole(item.role)) {
            return item;
          }

          const defaultContent = getPageElementDefaultContent(
            item.role,
            basemapSource,
            withPlaceholders,
            getLocale(),
            year
          );
          const isOutdatedContent =
            isLegacyPageElementContent(item.role, item.content) ||
            (item.role === ANNOTATION_ROLE.BASEMAP_SOURCE &&
              !!basemapSource &&
              item.content === basemapSource);
          const positionMode = item.positionMode ?? 'auto';
          const position =
            positionMode === 'manual'
              ? clampPageElementPosition(
                  item.position,
                  item.role,
                  layout,
                  true,
                  item.style
                )
              : clampPageElementPosition(
                  getPageElementPosition(item.role, layout),
                  item.role,
                  layout,
                  shouldSnapAutoPageElement(item.role)
                );
          const style = reconcileAutoPageElementStyle(
            item.role,
            positionMode,
            item.style
          );

          return {
            ...item,
            visible,
            positionMode,
            position,
            style,
            content:
              isOutdatedContent ||
              (withPlaceholders && isEmptyContent(item.content))
                ? defaultContent
                : item.content
          };
        });
        return;
      }

      const fmt = getFormatState();
      const tokens = resolveLayoutSizingTokens(
        getFormatLayoutSizingContext(fmt)
      );

      const pageElements: {
        role: PageElementRole;
        style: Partial<AnnotationStyle>;
      }[] = [
        {
          role: ANNOTATION_ROLE.TITLE,
          style: {
            ...PREDEFINED_STYLES.title,
            fontSize: tokens.annotations.titleFontSize
          }
        },
        {
          role: ANNOTATION_ROLE.SUBTITLE,
          style: {
            ...PREDEFINED_STYLES.subtitle,
            fontSize: tokens.annotations.subtitleFontSize
          }
        },
        {
          role: ANNOTATION_ROLE.SOURCE,
          style: {
            ...PREDEFINED_STYLES.caption,
            fontSize: tokens.annotations.captionFontSize,
            textAlign: TextAlign.Right
          }
        },
        {
          role: ANNOTATION_ROLE.BASEMAP_SOURCE,
          style: {
            ...PREDEFINED_STYLES.caption,
            fontSize: tokens.annotations.captionFontSize,
            textAlign: TextAlign.Right
          }
        },
        {
          role: ANNOTATION_ROLE.CREDIT,
          style: {
            ...PREDEFINED_STYLES.caption,
            fontSize: tokens.annotations.captionFontSize,
            textAlign: TextAlign.Right
          }
        }
      ];

      const writtenRoles = getPageElementRolesWrittenAsFreeText(
        s.items
          .filter(
            (item) =>
              item.type === AnnotationKind.TEXT &&
              typeof item.content === 'string'
          )
          .map((item) => ({
            content: String(item.content),
            fontSize: item.style?.fontSize ?? DEFAULT_FONT_SIZE,
            pageY:
              resolveAnnotationCoordinateSpace(item) === 'page'
                ? item.position.y
                : item.position.y + layout.margins.top
          })),
        {
          maxY: layout.height / 4,
          minFontSize: tokens.annotations.subtitleFontSize
        }
      );

      const timestamp = Date.now();

      const newAnnotations: Annotation[] = pageElements
        .filter((el) => !writtenRoles.has(el.role))
        .map((el, index) => ({
          id: `page-element-${el.role}-${timestamp}-${index}`,
          type: AnnotationKind.TEXT,
          content: getPageElementDefaultContent(
            el.role,
            basemapSource,
            withPlaceholders,
            getLocale(),
            year
          ),
          position: clampPageElementPosition(
            getPageElementPosition(el.role, layout),
            el.role,
            layout,
            shouldSnapAutoPageElement(el.role)
          ),
          positionMode: 'auto',
          style: { ...s.defaultStyle, ...el.style },
          role: el.role,
          visible
        }));

      s.items = [...s.items, ...newAnnotations];
    },
    refreshPageElementPlaceholders: () => {
      const basemapSource = resolveBasemapSourceText();
      const locale = getLocale();
      const year = resolveMapYear();

      s.items = s.items.map((item) => {
        if (!isPageElementRole(item.role) || typeof item.content !== 'string') {
          return item;
        }

        if (
          item.role === ANNOTATION_ROLE.SOURCE &&
          isSourcePrefixOnly(item.content)
        ) {
          return { ...item, content: getSourcePrefix(locale) };
        }

        if (
          item.role === ANNOTATION_ROLE.BASEMAP_SOURCE &&
          isBasemapSourcePrefixOnly(item.content)
        ) {
          return { ...item, content: getBasemapSourcePrefix(locale) };
        }

        const knownContents = getKnownPageElementDefaultContents(
          item.role,
          basemapSource,
          true,
          year
        );

        if (!knownContents.has(item.content)) {
          return item;
        }

        return {
          ...item,
          content: getPageElementDefaultContent(
            item.role,
            basemapSource,
            true,
            locale,
            year
          )
        };
      });
    },
    setPageElementsVisibility: (visible: boolean) => {
      s.items = s.items.map((item) =>
        isPageElementRole(item.role) ? { ...item, visible } : item
      );
    },
    redistributePageElements: (layoutOverrides, previousPage) => {
      const layout = resolvePageLayout(layoutOverrides);
      s.items = s.items.map((item) => {
        if (!isPageElementRole(item.role)) {
          return item;
        }

        const style = reconcileAutoPageElementStyle(
          item.role,
          item.positionMode,
          item.style
        );

        if (item.positionMode === 'manual') {
          return {
            ...item,
            style,
            position: clampPageElementPosition(
              previousPage
                ? remapPageElementPosition(
                    item.position,
                    item.role,
                    previousPage,
                    layout,
                    style
                  )
                : item.position,
              item.role,
              layout,
              true,
              style
            )
          };
        }

        return {
          ...item,
          positionMode: item.positionMode ?? 'auto',
          style,
          position: clampPageElementPosition(
            getPageElementPosition(item.role, layout),
            item.role,
            layout,
            shouldSnapAutoPageElement(item.role)
          )
        };
      });
    }
  }),
  {
    key: 'annotations',
    serializeFilter: ({
      selectedId: _selectedId,
      textContent: _textContent,
      creationMode: _creationMode,
      pendingType: _pendingType,
      pendingContent: _pendingContent,
      pendingStyle: _pendingStyle,
      previewGeometry: _previewGeometry,
      drawingInProgress: _drawingInProgress,
      activeType: _activeType,
      ...persisted
    }) => persisted
  }
);

export const annotationsActions = actions;
export const getAnnotationsState = getState;
