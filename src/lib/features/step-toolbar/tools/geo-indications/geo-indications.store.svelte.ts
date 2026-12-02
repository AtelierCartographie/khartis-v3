import {
  DistanceUnit,
  InsetMapType,
  OrientationIndicatorStyle,
  ScaleForm
} from '$lib/features/commons/constants/ui.constants';
import {
  CARTOGRAPHIC_FONT_FAMILY,
  clampFontSize,
  isAvailableFont
} from '$lib/features/step-toolbar/fonts.constants';
import { hexToHsl } from '$lib/features/commons/utils/color-utils';
import {
  PRINT_STANDARD_TOKENS,
  resolveLayoutSizingTokens
} from '$lib/features/commons/utils/layout-sizing.utils';
import {
  createReadonlyStateFacade,
  createToolStore
} from '$lib/features/commons/utils/store.utils.svelte';
import { globalActions } from '$lib/features/commons/stores/global.svelte';
import {
  getFormatLayoutSizingContext,
  getFormatState
} from '$lib/features/step-toolbar/tools/format/format.store.svelte';
import {
  clampScaleDistance,
  convertDistanceValue,
  INSET_MAP_SIZE_LIMITS,
  INSET_MAP_WINDOW_LABEL_MAX_LENGTH,
  normalizeScaleDistanceValue,
  SCALE_LINE_WIDTH_LIMITS
} from './geo-indications.utils';
import { getCurrentScaleDistanceContext } from './scale-distance-context.svelte';
import type {
  ColorState,
  DragPosition,
  GeoIndicationsState
} from '../../types/geo-indications.types';

// The Khartis identity and the vector basemap palette.
const DEFAULT_INSET_WINDOW_COLOR = hexToHsl('#0085cc');
const DEFAULT_INSET_CONTINENT_COLOR = hexToHsl('#ffffff');
const DEFAULT_INSET_SEA_COLOR = hexToHsl('#f0f7f9');
const DEFAULT_INSET_SPHERE_COLOR = hexToHsl('#ced6d9');

const DEFAULT_STATE: GeoIndicationsState = {
  visible: true,
  scale: {
    enabled: false,
    form: ScaleForm.LINE,
    lineWidth: 2,
    opacity: 100,
    distance: 0,
    autoTuned: true,
    units: DistanceUnit.KILOMETERS,
    color: { hue: 0, saturation: 0, lightness: 0 },
    fontFamily: CARTOGRAPHIC_FONT_FAMILY,
    fontSize: PRINT_STANDARD_TOKENS.geoIndications.scaleFontSize,
    expanded: true,
    dragPosition: null
  },
  orientation: {
    enabled: false,
    style: OrientationIndicatorStyle.ARROW,
    size: 10,
    opacity: 100,
    color: { hue: 0, saturation: 0, lightness: 0 },
    dragPosition: null
  },
  insetMap: {
    enabled: false,
    type: InsetMapType.GLOBE,
    size: 160,
    windowLabel: '',
    windowColor: DEFAULT_INSET_WINDOW_COLOR,
    continentColor: DEFAULT_INSET_CONTINENT_COLOR,
    seaColor: DEFAULT_INSET_SEA_COLOR,
    sphereColor: DEFAULT_INSET_SPHERE_COLOR,
    background: {
      enabled: true,
      color: { hue: 0, saturation: 0, lightness: 100 },
      opacity: 85,
      shadow: true
    },
    useBasemapColors: false,
    zoom: 50,
    centerLongitude: 0,
    centerLatitude: 0,
    dragPosition: null
  }
};

function toFiniteNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  return fallback;
}

function clampNumber(
  value: unknown,
  min: number,
  max: number,
  fallback: number
): number {
  return Math.max(min, Math.min(max, toFiniteNumber(value, fallback)));
}

function normalizeColorState(
  input: ColorState | undefined,
  fallback: ColorState
): ColorState {
  return {
    hue: clampNumber(input?.hue, 0, 360, fallback.hue),
    saturation: clampNumber(input?.saturation, 0, 100, fallback.saturation),
    lightness: clampNumber(input?.lightness, 0, 100, fallback.lightness)
  };
}

function normalizeDragPosition(
  input: DragPosition | null | undefined,
  current: DragPosition | null
): DragPosition | null {
  if (input === undefined) {
    return current;
  }
  if (input === null) {
    return null;
  }
  return {
    x: toFiniteNumber(input.x, 0),
    y: toFiniteNumber(input.y, 0)
  };
}

function normalizeState(
  partial: Partial<GeoIndicationsState>,
  current: GeoIndicationsState
): GeoIndicationsState {
  const nextScale = partial.scale;
  const nextOrientation = partial.orientation;
  const nextInsetMap = partial.insetMap;
  const nextInsetMapType = InsetMapType.GLOBE;
  const nextScaleUnits =
    nextScale?.units === DistanceUnit.KILOMETERS ||
    nextScale?.units === DistanceUnit.MILES
      ? nextScale.units
      : current.scale.units;

  return {
    visible:
      typeof partial.visible === 'boolean' ? partial.visible : current.visible,
    scale: {
      enabled:
        typeof nextScale?.enabled === 'boolean'
          ? nextScale.enabled
          : current.scale.enabled,
      form:
        nextScale?.form === ScaleForm.LINE || nextScale?.form === ScaleForm.BOX
          ? nextScale.form
          : current.scale.form,
      lineWidth: clampNumber(
        nextScale?.lineWidth,
        SCALE_LINE_WIDTH_LIMITS.min,
        SCALE_LINE_WIDTH_LIMITS.max,
        current.scale.lineWidth
      ),
      opacity: clampNumber(nextScale?.opacity, 0, 100, current.scale.opacity),
      distance: clampScaleDistance(
        toFiniteNumber(nextScale?.distance, current.scale.distance),
        nextScaleUnits,
        current.scale.distance
      ),
      autoTuned:
        typeof nextScale?.autoTuned === 'boolean'
          ? nextScale.autoTuned
          : current.scale.autoTuned,
      units: nextScaleUnits,
      color: normalizeColorState(nextScale?.color, current.scale.color),
      fontFamily:
        typeof nextScale?.fontFamily === 'string' &&
        isAvailableFont(nextScale.fontFamily)
          ? nextScale.fontFamily
          : current.scale.fontFamily,
      fontSize: clampFontSize(nextScale?.fontSize, current.scale.fontSize),
      expanded:
        typeof nextScale?.expanded === 'boolean'
          ? nextScale.expanded
          : current.scale.expanded,
      dragPosition: normalizeDragPosition(
        nextScale?.dragPosition,
        current.scale.dragPosition
      )
    },
    orientation: {
      enabled:
        typeof nextOrientation?.enabled === 'boolean'
          ? nextOrientation.enabled
          : current.orientation.enabled,
      style:
        nextOrientation?.style === OrientationIndicatorStyle.ARROW ||
        nextOrientation?.style === OrientationIndicatorStyle.COMPASS
          ? nextOrientation.style
          : current.orientation.style,
      size: clampNumber(nextOrientation?.size, 5, 30, current.orientation.size),
      opacity: clampNumber(
        nextOrientation?.opacity,
        0,
        100,
        current.orientation.opacity
      ),
      color: normalizeColorState(
        nextOrientation?.color,
        current.orientation.color
      ),
      dragPosition: normalizeDragPosition(
        nextOrientation?.dragPosition,
        current.orientation.dragPosition
      )
    },
    insetMap: {
      enabled:
        typeof nextInsetMap?.enabled === 'boolean'
          ? nextInsetMap.enabled
          : current.insetMap.enabled,
      type: nextInsetMapType,
      size: clampNumber(
        nextInsetMap?.size,
        INSET_MAP_SIZE_LIMITS[nextInsetMapType].min,
        INSET_MAP_SIZE_LIMITS[nextInsetMapType].max,
        current.insetMap.size
      ),
      windowLabel:
        typeof nextInsetMap?.windowLabel === 'string'
          ? nextInsetMap.windowLabel.slice(0, INSET_MAP_WINDOW_LABEL_MAX_LENGTH)
          : current.insetMap.windowLabel,
      windowColor: normalizeColorState(
        nextInsetMap?.windowColor,
        current.insetMap.windowColor
      ),
      continentColor: normalizeColorState(
        nextInsetMap?.continentColor,
        current.insetMap.continentColor
      ),
      seaColor: normalizeColorState(
        nextInsetMap?.seaColor,
        current.insetMap.seaColor
      ),
      sphereColor: normalizeColorState(
        nextInsetMap?.sphereColor,
        current.insetMap.sphereColor
      ),
      background: {
        enabled:
          typeof nextInsetMap?.background?.enabled === 'boolean'
            ? nextInsetMap.background.enabled
            : current.insetMap.background.enabled,
        color: normalizeColorState(
          nextInsetMap?.background?.color,
          current.insetMap.background.color
        ),
        opacity: clampNumber(
          nextInsetMap?.background?.opacity,
          0,
          100,
          current.insetMap.background.opacity
        ),
        shadow:
          typeof nextInsetMap?.background?.shadow === 'boolean'
            ? nextInsetMap.background.shadow
            : current.insetMap.background.shadow
      },
      useBasemapColors: false,
      zoom: DEFAULT_STATE.insetMap.zoom,
      centerLongitude: clampNumber(
        nextInsetMap?.centerLongitude,
        -180,
        180,
        current.insetMap.centerLongitude
      ),
      centerLatitude: clampNumber(
        nextInsetMap?.centerLatitude,
        -90,
        90,
        current.insetMap.centerLatitude
      ),
      dragPosition: normalizeDragPosition(
        nextInsetMap?.dragPosition,
        current.insetMap.dragPosition
      )
    }
  };
}

function hasActiveGeoIndication(state: GeoIndicationsState): boolean {
  return (
    state.scale.enabled || state.orientation.enabled || state.insetMap.enabled
  );
}

function resetPagePanWhenLastIndicationIsDisabled(
  hadActiveIndication: boolean,
  state: GeoIndicationsState
): void {
  if (hadActiveIndication && !hasActiveGeoIndication(state)) {
    globalActions.restorePagePan();
  }
}

type GeoIndicationsActions = {
  setState: (newState: Partial<GeoIndicationsState>) => void;
  setVisibility: (visible: boolean) => void;
  toggleScale: () => void;
  setScaleDistance: (distance: number) => void;
  setSuggestedScaleDistance: (distance: number) => void;
  toggleOrientation: () => void;
  toggleInsetMap: () => void;
  toggleScaleExpanded: () => void;
  setScaleForm: (form: ScaleForm) => void;
  setScaleLineWidth: (lineWidth: number) => void;
  setScaleUnits: (units: DistanceUnit) => void;
  setScaleColor: (colorState: ColorState) => void;
  setScaleColorFromHex: (hex: string) => void;
  setScaleFontFamily: (fontFamily: string) => void;
  setScaleFontSize: (fontSize: number) => void;
  setOrientationStyle: (style: OrientationIndicatorStyle) => void;
  setOrientationSize: (size: number) => void;
  setOrientationOpacity: (opacity: number) => void;
  setScaleOpacity: (opacity: number) => void;
  setOrientationColor: (colorState: ColorState) => void;
  setOrientationColorFromHex: (hex: string) => void;
  setInsetMapSize: (size: number) => void;
  setInsetMapBackground: (
    updates: Partial<GeoIndicationsState['insetMap']['background']>
  ) => void;
  setInsetMapWindowLabel: (label: string) => void;
  setInsetMapWindowColor: (colorState: ColorState) => void;
  setInsetMapWindowColorFromHex: (hex: string) => void;
  setInsetMapContinentColor: (colorState: ColorState) => void;
  setInsetMapContinentColorFromHex: (hex: string) => void;
  setInsetMapSeaColor: (colorState: ColorState) => void;
  setInsetMapSeaColorFromHex: (hex: string) => void;
  setInsetMapSphereColor: (colorState: ColorState) => void;
  setInsetMapZoom: (zoom: number) => void;
  setInsetMapCenterLongitude: (longitude: number) => void;
  setInsetMapCenterLatitude: (latitude: number) => void;
  setScaleDragPosition: (pos: DragPosition | null) => void;
  setOrientationDragPosition: (pos: DragPosition | null) => void;
  setInsetMapDragPosition: (pos: DragPosition | null) => void;
};

const { state, actions } = createToolStore<
  GeoIndicationsState,
  GeoIndicationsActions
>(
  DEFAULT_STATE,
  (s) => ({
    setState: (newState: Partial<GeoIndicationsState>) => {
      const hadActiveIndication = hasActiveGeoIndication(s);
      Object.assign(s, normalizeState(newState, s));
      resetPagePanWhenLastIndicationIsDisabled(hadActiveIndication, s);
    },
    setVisibility: (visible: boolean) => {
      s.visible = visible;
    },
    toggleScale: () => {
      const hadActiveIndication = hasActiveGeoIndication(s);
      const wasEnabled = s.scale.enabled;
      s.scale.enabled = !wasEnabled;

      if (!wasEnabled && s.scale.fontSize === DEFAULT_STATE.scale.fontSize) {
        const fmt = getFormatState();
        const tokens = resolveLayoutSizingTokens(
          getFormatLayoutSizingContext(fmt)
        );
        s.scale.fontSize = tokens.geoIndications.scaleFontSize;
      }

      resetPagePanWhenLastIndicationIsDisabled(hadActiveIndication, s);
    },
    setScaleDistance: (distance: number) => {
      s.scale.distance = clampScaleDistance(
        distance,
        s.scale.units,
        s.scale.distance,
        getCurrentScaleDistanceContext()
      );
      // Any user-initiated change locks the value: subsequent projection
      // or zoom changes must not silently overwrite it.
      s.scale.autoTuned = false;
    },
    setSuggestedScaleDistance: (distance: number) => {
      s.scale.distance = clampScaleDistance(
        distance,
        s.scale.units,
        s.scale.distance,
        getCurrentScaleDistanceContext()
      );
      s.scale.autoTuned = true;
    },
    toggleOrientation: () => {
      const hadActiveIndication = hasActiveGeoIndication(s);
      const wasEnabled = s.orientation.enabled;
      s.orientation.enabled = !wasEnabled;

      if (
        !wasEnabled &&
        s.orientation.size === DEFAULT_STATE.orientation.size
      ) {
        const fmt = getFormatState();
        const tokens = resolveLayoutSizingTokens(
          getFormatLayoutSizingContext(fmt)
        );
        s.orientation.size = tokens.geoIndications.orientationSizeMm;
      }

      resetPagePanWhenLastIndicationIsDisabled(hadActiveIndication, s);
    },
    toggleInsetMap: () => {
      const hadActiveIndication = hasActiveGeoIndication(s);
      const wasEnabled = s.insetMap.enabled;
      s.insetMap.enabled = !wasEnabled;

      if (!wasEnabled && s.insetMap.size === DEFAULT_STATE.insetMap.size) {
        const fmt = getFormatState();
        const tokens = resolveLayoutSizingTokens(
          getFormatLayoutSizingContext(fmt)
        );
        s.insetMap.size = tokens.geoIndications.insetSize;
      }

      resetPagePanWhenLastIndicationIsDisabled(hadActiveIndication, s);
    },
    toggleScaleExpanded: () => {
      s.scale.expanded = !s.scale.expanded;
    },
    setScaleForm: (form: ScaleForm) => {
      s.scale.form = form;
    },
    setScaleLineWidth: (lineWidth: number) => {
      s.scale.lineWidth = clampNumber(
        lineWidth,
        SCALE_LINE_WIDTH_LIMITS.min,
        SCALE_LINE_WIDTH_LIMITS.max,
        s.scale.lineWidth
      );
    },
    setScaleUnits: (units: DistanceUnit) => {
      if (units === s.scale.units) {
        return;
      }

      if (s.scale.distance > 0) {
        s.scale.distance = clampScaleDistance(
          normalizeScaleDistanceValue(
            convertDistanceValue(s.scale.distance, s.scale.units, units)
          ),
          units,
          s.scale.distance,
          getCurrentScaleDistanceContext()
        );
      }

      s.scale.units = units;
    },
    setScaleColor: (colorState: ColorState) => {
      s.scale.color = colorState;
    },
    setScaleColorFromHex: (hex: string) => {
      s.scale.color = hexToHsl(hex);
    },
    setScaleFontFamily: (fontFamily: string) => {
      if (isAvailableFont(fontFamily)) {
        s.scale.fontFamily = fontFamily;
      }
    },
    setScaleFontSize: (fontSize: number) => {
      s.scale.fontSize = clampFontSize(fontSize, s.scale.fontSize);
    },
    setOrientationStyle: (style: OrientationIndicatorStyle) => {
      s.orientation.style = style;
    },
    setOrientationSize: (size: number) => {
      s.orientation.size = clampNumber(size, 5, 30, s.orientation.size);
    },
    setOrientationOpacity: (opacity: number) => {
      s.orientation.opacity = clampNumber(
        Math.round(opacity),
        0,
        100,
        s.orientation.opacity
      );
    },
    setScaleOpacity: (opacity: number) => {
      s.scale.opacity = clampNumber(
        Math.round(opacity),
        0,
        100,
        s.scale.opacity
      );
    },
    setOrientationColor: (colorState: ColorState) => {
      s.orientation.color = colorState;
    },
    setOrientationColorFromHex: (hex: string) => {
      s.orientation.color = hexToHsl(hex);
    },
    setInsetMapBackground: (updates) => {
      const current = s.insetMap.background;
      s.insetMap.background = {
        enabled: updates.enabled ?? current.enabled,
        color: updates.color
          ? normalizeColorState(updates.color, current.color)
          : current.color,
        opacity: clampNumber(
          Math.round(updates.opacity ?? current.opacity),
          0,
          100,
          current.opacity
        ),
        shadow: updates.shadow ?? current.shadow
      };
    },
    setInsetMapSize: (size: number) => {
      s.insetMap.size = clampNumber(
        size,
        INSET_MAP_SIZE_LIMITS[s.insetMap.type].min,
        INSET_MAP_SIZE_LIMITS[s.insetMap.type].max,
        s.insetMap.size
      );
    },
    setInsetMapWindowLabel: (label: string) => {
      s.insetMap.windowLabel = label.slice(
        0,
        INSET_MAP_WINDOW_LABEL_MAX_LENGTH
      );
    },
    setInsetMapWindowColor: (colorState: ColorState) => {
      s.insetMap.windowColor = colorState;
    },
    setInsetMapWindowColorFromHex: (hex: string) => {
      s.insetMap.windowColor = hexToHsl(hex);
    },
    setInsetMapContinentColor: (colorState: ColorState) => {
      s.insetMap.continentColor = colorState;
    },
    setInsetMapContinentColorFromHex: (hex: string) => {
      s.insetMap.continentColor = hexToHsl(hex);
    },
    setInsetMapSeaColor: (colorState: ColorState) => {
      s.insetMap.seaColor = colorState;
    },
    setInsetMapSphereColor: (colorState: ColorState) => {
      s.insetMap.sphereColor = colorState;
    },
    setInsetMapSeaColorFromHex: (hex: string) => {
      s.insetMap.seaColor = hexToHsl(hex);
    },
    setInsetMapZoom: (zoom: number) => {
      s.insetMap.zoom = clampNumber(zoom, 0, 100, s.insetMap.zoom);
    },
    setInsetMapCenterLongitude: (longitude: number) => {
      s.insetMap.centerLongitude = clampNumber(
        longitude,
        -180,
        180,
        s.insetMap.centerLongitude
      );
    },
    setInsetMapCenterLatitude: (latitude: number) => {
      s.insetMap.centerLatitude = clampNumber(
        latitude,
        -90,
        90,
        s.insetMap.centerLatitude
      );
    },
    setScaleDragPosition: (pos: DragPosition | null) => {
      s.scale.dragPosition = pos;
    },
    setOrientationDragPosition: (pos: DragPosition | null) => {
      s.orientation.dragPosition = pos;
    },
    setInsetMapDragPosition: (pos: DragPosition | null) => {
      s.insetMap.dragPosition = pos;
    }
  }),
  { key: 'geoIndications' }
);

export const geoIndicationsState = createReadonlyStateFacade(state);
export const geoIndicationsActions = actions;
