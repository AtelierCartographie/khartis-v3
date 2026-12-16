<script lang="ts">
  import {
    DistanceUnit,
    layoutDropShadow,
    LegendPosition,
    OrientationIndicatorStyle,
    ScaleForm
  } from '$lib/features/commons/constants/ui.constants';
  import { StylingTools } from '$lib/features/commons/types/global';
  import {
    globalActions,
    globalState
  } from '$lib/features/commons/stores/global.svelte';
  import { mapInstanceStore } from '$lib/features/commons/stores/map-instance.store.svelte';
  import { basemapStyleStore } from '$lib/features/commons/stores/basemap-style.store.svelte';
  import { osmBasemapStore } from '../stores/osm-basemap.store.svelte';
  import { projectionStore } from '../stores/projection.store.svelte';
  import { pageItemObstaclesStore } from '../stores/page-item-obstacles.store.svelte';
  import { hslToHex } from '$lib/features/commons/utils/color-utils';
  import { LogCategory, logger } from '$lib/features/commons/utils/logger';
  import {
    PRINT_STANDARD_TOKENS,
    resolveLayoutSizingTokens
  } from '$lib/features/commons/utils/layout-sizing.utils';
  import { measureTextWidth } from '$lib/features/commons/utils/text-measure.utils';
  import {
    clampFontSize,
    resolveFontFamilyStack
  } from '$lib/features/step-toolbar/fonts.constants';
  import { EVENT, KEY } from '$lib/features/commons/constants/dom.constants';
  import {
    PAGE_GRID_SIZE_PX,
    PAGE_SNAP_STEP_PX,
    remapAreaPointToResizedPage,
    snapAreaPointWithinPage
  } from '$lib/features/commons/utils/page-grid.utils';
  import {
    clampScaleDistance,
    formatScaleDistance,
    geoIndicationsActions,
    geoIndicationsState,
    getCurrentScaleDistanceContext,
    getInsetMapFrameOutline,
    getInsetMapGeographicBounds,
    getNorthBearingAtCenter,
    getScaleDistanceLimit,
    getScaleMetersPerPixel,
    getSuggestedScaleDistance,
    INSET_MAP_SIZE_LIMITS,
    isInsetMapAvailableForViewport,
    requestGeoIndicationFocus,
    SCALE_MAX_WIDTH_PX,
    toDistanceMeters
  } from '$lib/features/step-toolbar/tools/geo-indications';
  import {
    getFormatLayoutSizingContext,
    getFormatState,
    getLastPageResize,
    type PageResize
  } from '$lib/features/step-toolbar/tools/format';
  import { onDestroy, tick, untrack } from 'svelte';
  import type { GeoPermissibleObjects, GeoProjection } from 'd3-geo';
  import * as d3geo from 'd3-geo';
  import type {
    Feature,
    FeatureCollection,
    GeoJsonProperties,
    LineString,
    MultiPolygon,
    Polygon,
    Position
  } from 'geojson';
  import { activateStylingToolFromMap } from '../utils/styling-tool-activation.utils';
  import {
    getElementCenteringDelta,
    getFocusViewportElement
  } from '../utils/focus-viewport.utils';
  import {
    areDraggablePageItemPointsEqual,
    createDraggablePageItemController
  } from '../utils/use-draggable-page-item';
  import { getKeyboardMoveDelta } from '../utils/keyboard-position.utils';
  import { getLegendState } from '$lib/features/step-toolbar/tools/legend';
  import * as m from '$lib/paraglide/messages';
  import { GEOJSON_TYPE } from '$lib/features/commons/constants';
  import { loadWorldLandGeometry } from '$lib/features/commons/utils/world-land-geometry';
  import {
    getDefaultGeoIndicationStyle,
    resolveAnchoredBox,
    resolveDefaultGeoIndicationAnchors,
    resolveDefaultGeoIndicationSide,
    type GeoIndicationAnchor,
    type GeoIndicationFigure,
    type GeoIndicationsLayout
  } from '../utils/geo-indications-default-placement.utils';
  import type { PageItemBox } from '../stores/page-item-obstacles.store.svelte';

  // In the 40 × 50 viewBox of the indicator, so the letter keeps its
  // proportion to the arrow or the rose whatever their size.
  const NORTH_LETTER_SIZE = 15;

  let {
    interactive = true,
    hidden = false
  }: { interactive?: boolean; hidden?: boolean } = $props();

  const MM_TO_PAGE_PX = 72 / 25.4;
  const SCALE_PADDING = 6;
  const SCALE_SEGMENT_COUNT = 4;
  const SCALE_BAR_THICKNESS = 8;
  const SCALE_SVG_BOTTOM_PADDING = 2;
  // Slightly high glyph-width estimate avoids clipping fully derived scale labels.
  const SCALE_CHAR_WIDTH_RATIO = 0.62;
  const SCALE_SEGMENTS = Array.from(
    { length: SCALE_SEGMENT_COUNT },
    (_, index) => index
  );
  const INSET_MAP_PADDING = 4;
  const INSET_MAP_WORLD_SPAN_EPSILON = 359.5;
  const INSET_EXTENT_POINT_RADIUS = 2.5;
  const INSET_EXTENT_MIN_SIZE = 8;
  const INSET_OUTLINE_MIN_POINTS = 4;
  const INSET_POINT_BOUNDS_EPSILON = 0.000001;
  const INSET_WINDOW_STROKE_MIN = 1.2;
  const INSET_WINDOW_STROKE_MAX = 3;
  const INSET_LAND_STROKE_MIN = 0.35;
  const INSET_LAND_STROKE_MAX = 0.8;
  const ORIENTATION_MIN_SIZE_PX = 14;
  const ORIENTATION_MAX_SIZE_PX = 84;
  const GEO_INDICATION_DRAG_THRESHOLD_PX = 3;
  const GEO_INDICATION_CLICK_SUPPRESSION_MS = 120;

  type WorldFeatureCollection = FeatureCollection<
    Polygon | MultiPolygon,
    GeoJsonProperties
  >;
  type InsetViewportFeature = Feature<
    Polygon | MultiPolygon | LineString,
    GeoJsonProperties
  >;
  type MapBounds = {
    north: number;
    south: number;
    east: number;
    west: number;
    longitudeSpan: number;
  };
  type InsetDimensions = { width: number; height: number };
  type InsetViewportPoint = { x: number; y: number; radius: number };
  type InsetRenderState = {
    spherePath: string;
    graticulePath: string;
    landPaths: string[];
    viewportPath: string | null;
    viewportPoint: InsetViewportPoint | null;
    /** Box of the drawn extent, outline or point, in inset pixels. */
    extentBox: { x0: number; y0: number; x1: number; y1: number } | null;
    landStrokeWidth: number;
    windowStrokeWidth: number;
  };

  const SPHERE_HALF_AREA_STERADIANS = 2 * Math.PI;
  const WORLD_SPHERE: GeoPermissibleObjects = { type: 'Sphere' };
  const INSET_GRATICULE = d3geo.geoGraticule().step([20, 20])();
  const EMPTY_GEOJSON_PROPERTIES: GeoJsonProperties = {};
  const componentId = $props.id();
  const insetClipId = `inset-geo-${componentId}`;

  let worldFeatures = $state<WorldFeatureCollection | null>(null);
  let mapViewRevision = $state(0);
  let worldFeaturesLoadStarted = false;
  let worldFeaturesLoadGeneration = 0;

  async function loadWorldFeatures(generation: number): Promise<void> {
    try {
      const geometry = await loadWorldLandGeometry();
      if (generation === worldFeaturesLoadGeneration && geometry) {
        worldFeatures = toWorldFeatureCollection(geometry.land);
      }
    } catch (error) {
      if (generation === worldFeaturesLoadGeneration) {
        logger.error(
          'Failed to load inset world basemap',
          LogCategory.MAP,
          error
        );
        worldFeatures = null;
      }
    }
  }

  $effect(() => {
    const map = mapInstanceStore.map;
    if (!map) {
      return;
    }

    const refresh = () => {
      mapViewRevision += 1;
    };

    map.on('move', refresh);
    map.on('zoom', refresh);
    map.on('resize', refresh);

    return () => {
      map.off('move', refresh);
      map.off('zoom', refresh);
      map.off('resize', refresh);
    };
  });

  const scaleColor = $derived(
    hslToHex(
      geoIndicationsState.scale.color.hue,
      geoIndicationsState.scale.color.saturation,
      geoIndicationsState.scale.color.lightness
    )
  );
  const scaleFontFamily = $derived(
    resolveFontFamilyStack(geoIndicationsState.scale.fontFamily)
  );
  const scaleFontSize = $derived(
    clampFontSize(
      geoIndicationsState.scale.fontSize,
      PRINT_STANDARD_TOKENS.geoIndications.scaleFontSize
    )
  );
  const orientationFontFamily = $derived(scaleFontFamily);

  const orientationColor = $derived(
    hslToHex(
      geoIndicationsState.orientation.color.hue,
      geoIndicationsState.orientation.color.saturation,
      geoIndicationsState.orientation.color.lightness
    )
  );
  const formatState = $derived(getFormatState());
  const legendState = $derived(getLegendState());

  function toFiniteNumber(value: unknown, fallback: number): number {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
    return fallback;
  }

  function toWorldFeatureCollection(
    payload: unknown
  ): WorldFeatureCollection | null {
    if (!payload || typeof payload !== 'object') {
      return null;
    }

    const maybeCollection = payload as {
      type?: unknown;
      features?: unknown;
    };

    if (
      maybeCollection.type !== GEOJSON_TYPE.FEATURE_COLLECTION ||
      !Array.isArray(maybeCollection.features)
    ) {
      return null;
    }

    const collection = payload as WorldFeatureCollection;
    return {
      ...collection,
      features: collection.features.map(rewindFeatureForSphericalClip)
    };
  }

  /**
   * d3-geo's spherical clip reads a counterclockwise exterior ring — the
   * GeoJSON RFC 7946 winding of the catalog basemaps — as the complement of the
   * polygon, so each country would paint the whole visible hemisphere.
   */
  function rewindFeatureForSphericalClip(
    feature: WorldFeatureCollection['features'][number]
  ): WorldFeatureCollection['features'][number] {
    const { geometry } = feature;
    if (!geometry) {
      return feature;
    }

    if (geometry.type === GEOJSON_TYPE.POLYGON) {
      const rewound = rewindPolygonRings(geometry.coordinates);
      return rewound === geometry.coordinates
        ? feature
        : { ...feature, geometry: { ...geometry, coordinates: rewound } };
    }

    if (geometry.type === GEOJSON_TYPE.MULTI_POLYGON) {
      let didRewind = false;
      const coordinates = geometry.coordinates.map((rings) => {
        const rewound = rewindPolygonRings(rings);
        if (rewound !== rings) {
          didRewind = true;
        }
        return rewound;
      });

      return didRewind
        ? { ...feature, geometry: { ...geometry, coordinates } }
        : feature;
    }

    return feature;
  }

  function rewindPolygonRings(rings: Position[][]): Position[][] {
    const area = d3geo.geoArea({
      type: GEOJSON_TYPE.POLYGON,
      coordinates: rings
    });

    return area > SPHERE_HALF_AREA_STERADIANS
      ? rings.map((ring) => [...ring].reverse())
      : rings;
  }

  function normalizeLongitude(longitude: number): number {
    const normalized = ((((longitude + 180) % 360) + 360) % 360) - 180;
    return normalized === -180 && longitude > 0 ? 180 : normalized;
  }

  function getMapFramingContext() {
    return {
      isProjectedCoordinates: projectionStore.isProjectedCoordinates,
      projection: projectionStore.renderProjection
    };
  }

  function getCurrentFrameOutline(): Position[] | null {
    return getInsetMapFrameOutline(
      mapInstanceStore.getMapBounds(),
      getMapFramingContext()
    );
  }

  function getCurrentMapBounds(): MapBounds | null {
    const mapBounds = mapInstanceStore.getMapBounds();
    const bounds = getInsetMapGeographicBounds(
      mapBounds,
      getMapFramingContext()
    );
    if (!bounds) {
      return null;
    }

    const rawNorth = toFiniteNumber(bounds.north, 90);
    const rawSouth = toFiniteNumber(bounds.south, -90);
    const north = clamp(rawNorth, -90, 90);
    const south = clamp(rawSouth, -90, 90);
    const rawEast = toFiniteNumber(bounds.east, 180);
    const rawWest = toFiniteNumber(bounds.west, -180);

    if (north <= south) {
      const centerLatitude = clamp((rawNorth + rawSouth) / 2, -90, 90);
      const centerLongitude = normalizeLongitude((rawEast + rawWest) / 2);
      return {
        north: clamp(centerLatitude + INSET_POINT_BOUNDS_EPSILON, -90, 90),
        south: clamp(centerLatitude - INSET_POINT_BOUNDS_EPSILON, -90, 90),
        east: normalizeLongitude(centerLongitude + INSET_POINT_BOUNDS_EPSILON),
        west: normalizeLongitude(centerLongitude - INSET_POINT_BOUNDS_EPSILON),
        longitudeSpan: INSET_POINT_BOUNDS_EPSILON * 2
      };
    }

    const longitudeSpan = Math.abs(rawEast - rawWest);
    if (!Number.isFinite(longitudeSpan)) {
      return null;
    }

    if (longitudeSpan >= INSET_MAP_WORLD_SPAN_EPSILON) {
      return {
        north,
        south,
        east: 180,
        west: -180,
        longitudeSpan: 360
      };
    }

    return {
      north,
      south,
      east: normalizeLongitude(rawEast),
      west: normalizeLongitude(rawWest),
      longitudeSpan
    };
  }

  function buildViewportFeature(
    bounds: MapBounds,
    outline: Position[] | null
  ): InsetViewportFeature {
    if (outline && outline.length >= INSET_OUTLINE_MIN_POINTS) {
      return {
        type: GEOJSON_TYPE.FEATURE,
        properties: EMPTY_GEOJSON_PROPERTIES,
        geometry: {
          type: GEOJSON_TYPE.LINE_STRING,
          coordinates: [...outline, outline[0]]
        }
      };
    }

    if (bounds.east >= bounds.west) {
      return {
        type: GEOJSON_TYPE.FEATURE,
        properties: EMPTY_GEOJSON_PROPERTIES,
        geometry: {
          type: GEOJSON_TYPE.POLYGON,
          coordinates: [
            [
              [bounds.west, bounds.north],
              [bounds.east, bounds.north],
              [bounds.east, bounds.south],
              [bounds.west, bounds.south],
              [bounds.west, bounds.north]
            ]
          ]
        }
      };
    }

    return {
      type: GEOJSON_TYPE.FEATURE,
      properties: EMPTY_GEOJSON_PROPERTIES,
      geometry: {
        type: GEOJSON_TYPE.MULTI_POLYGON,
        coordinates: [
          [
            [
              [bounds.west, bounds.north],
              [180, bounds.north],
              [180, bounds.south],
              [bounds.west, bounds.south],
              [bounds.west, bounds.north]
            ]
          ],
          [
            [
              [-180, bounds.north],
              [bounds.east, bounds.north],
              [bounds.east, bounds.south],
              [-180, bounds.south],
              [-180, bounds.north]
            ]
          ]
        ]
      }
    };
  }

  function getBoundsCenter(bounds: MapBounds): [number, number] {
    const halfLongitudeSpan = bounds.longitudeSpan / 2;
    const longitude =
      bounds.east >= bounds.west
        ? (bounds.west + bounds.east) / 2
        : normalizeLongitude(bounds.west + halfLongitudeSpan);

    return [normalizeLongitude(longitude), (bounds.north + bounds.south) / 2];
  }

  function getProjectedPoint(
    projection: GeoProjection,
    bounds: MapBounds
  ): InsetViewportPoint | null {
    const projected = projection(getBoundsCenter(bounds));
    if (!projected) {
      return null;
    }

    const [x, y] = projected;
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return null;
    }

    return {
      x,
      y,
      radius: INSET_EXTENT_POINT_RADIUS
    };
  }

  function createInsetProjection(
    dimensions: InsetDimensions,
    bounds: MapBounds | null
  ): GeoProjection {
    const [rotationLng, rotationLat] = bounds
      ? getBoundsCenter(bounds)
      : [0, 0];
    const extent: [[number, number], [number, number]] = [
      [INSET_MAP_PADDING, INSET_MAP_PADDING],
      [
        dimensions.width - INSET_MAP_PADDING,
        dimensions.height - INSET_MAP_PADDING
      ]
    ];

    const projection = d3geo
      .geoOrthographic()
      .rotate([-rotationLng, -rotationLat])
      .clipAngle(90);

    // The whole sphere fits the frame, so its outline stays in view.
    projection.fitExtent(extent, WORLD_SPHERE);

    return projection;
  }

  const isScaleAvailable = $derived(
    !basemapStyleStore.requiresMapLibre && !osmBasemapStore.isActive
  );

  const scaleDistanceLimit = $derived.by(() => {
    const _revision = mapViewRevision;
    const _zoomLevel = mapInstanceStore.zoomLevel;
    void _revision;
    void _zoomLevel;

    return getScaleDistanceLimit(
      geoIndicationsState.scale.units,
      getCurrentScaleDistanceContext()
    );
  });

  const effectiveScaleDistance = $derived.by(() => {
    const _revision = mapViewRevision;
    const _zoomLevel = mapInstanceStore.zoomLevel;
    void _revision;
    void _zoomLevel;

    const distance = toFiniteNumber(geoIndicationsState.scale.distance, 0);
    if (distance > 0) {
      return clampScaleDistance(
        distance,
        geoIndicationsState.scale.units,
        distance,
        getCurrentScaleDistanceContext()
      );
    }

    return (
      getSuggestedScaleDistance(
        geoIndicationsState.scale.units,
        getCurrentScaleDistanceContext()
      ) ?? 1
    );
  });

  $effect(() => {
    const _revision = mapViewRevision;
    void _revision;

    if (!geoIndicationsState.scale.enabled || !isScaleAvailable) {
      return;
    }

    const currentDistance = toFiniteNumber(
      geoIndicationsState.scale.distance,
      0
    );
    // Keep auto-tuned distances synced until the user overrides the value.
    if (currentDistance <= 0 || geoIndicationsState.scale.autoTuned) {
      const suggested = getSuggestedScaleDistance(
        geoIndicationsState.scale.units,
        getCurrentScaleDistanceContext()
      );
      // Persist only valid measurements; basemap-load transitions can be bogus.
      if (suggested === null) {
        return;
      }
      if (suggested === currentDistance) {
        return;
      }
      geoIndicationsActions.setSuggestedScaleDistance(suggested);
      return;
    }

    const clampedDistance = clampScaleDistance(
      currentDistance,
      geoIndicationsState.scale.units,
      currentDistance,
      getCurrentScaleDistanceContext()
    );
    if (clampedDistance === currentDistance) {
      return;
    }

    geoIndicationsActions.setSuggestedScaleDistance(clampedDistance);
  });

  const scaleWidth = $derived.by(() => {
    const _revision = mapViewRevision;
    const _zoomLevel = mapInstanceStore.zoomLevel;
    void _revision;
    void _zoomLevel;

    const distanceMeters = toDistanceMeters(
      effectiveScaleDistance,
      geoIndicationsState.scale.units
    );
    const metersPerPixel = getScaleMetersPerPixel(
      getCurrentScaleDistanceContext(),
      false
    );
    if (metersPerPixel !== null && metersPerPixel > 0) {
      return clamp(distanceMeters / metersPerPixel, 8, SCALE_MAX_WIDTH_PX);
    }

    return clamp(
      (effectiveScaleDistance / scaleDistanceLimit) * SCALE_MAX_WIDTH_PX,
      8,
      SCALE_MAX_WIDTH_PX
    );
  });

  const scaleLabel = $derived.by(() => {
    const units = geoIndicationsState.scale.units;
    const unitLabel =
      units === DistanceUnit.KILOMETERS ? m.scale_unit_km() : m.scale_unit_mi();
    return `${formatScaleDistance(effectiveScaleDistance)} ${unitLabel}`;
  });
  const scaleRenderedWidth = $derived(Math.max(8, Math.round(scaleWidth)));
  const scaleSegmentWidth = $derived.by(() =>
    Math.max(2, Math.round(scaleRenderedWidth / SCALE_SEGMENT_COUNT))
  );
  const scaleBarWidth = $derived(scaleSegmentWidth * SCALE_SEGMENT_COUNT);
  // Widen the SVG to the larger of the bar and estimated label width.
  const scaleLabelWidth = $derived(
    Math.ceil(scaleLabel.length * scaleFontSize * SCALE_CHAR_WIDTH_RATIO)
  );
  const scaleContentWidth = $derived(Math.max(scaleBarWidth, scaleLabelWidth));
  const scaleSvgWidth = $derived(scaleContentWidth + SCALE_PADDING * 2);
  const scaleBarStartX = $derived(
    SCALE_PADDING + (scaleContentWidth - scaleBarWidth) / 2
  );
  const scaleLabelX = $derived(scaleSvgWidth / 2);

  // Vertical layout follows font size so large labels stay inside the SVG.
  const scaleLabelBaselineY = $derived(scaleFontSize);
  const scaleLabelGap = $derived(Math.max(4, Math.round(scaleFontSize * 0.35)));
  const scaleBarTopY = $derived(scaleLabelBaselineY + scaleLabelGap);
  const scaleLineY = $derived(scaleBarTopY + SCALE_BAR_THICKNESS / 2);
  const scaleSvgHeight = $derived(
    scaleBarTopY + SCALE_BAR_THICKNESS + SCALE_SVG_BOTTOM_PADDING
  );

  const orientationSize = $derived.by(() => {
    const rawSize = toFiniteNumber(geoIndicationsState.orientation.size, 10);
    const sizeInPx = rawSize * MM_TO_PAGE_PX;
    return Math.round(
      clamp(sizeInPx, ORIENTATION_MIN_SIZE_PX, ORIENTATION_MAX_SIZE_PX)
    );
  });

  // North orientation follows the current framing and projection like the scale bar.
  const orientationAngle = $derived.by(() => {
    const _revision = mapViewRevision;
    const _zoomLevel = mapInstanceStore.zoomLevel;
    void _revision;
    void _zoomLevel;

    return getNorthBearingAtCenter(getCurrentScaleDistanceContext()) ?? 0;
  });

  const insetDimensions = $derived.by(() => {
    const requestedSize = toFiniteNumber(
      geoIndicationsState.insetMap.size,
      160
    );
    const size = clamp(
      requestedSize,
      INSET_MAP_SIZE_LIMITS[geoIndicationsState.insetMap.type].min,
      INSET_MAP_SIZE_LIMITS[geoIndicationsState.insetMap.type].max
    );

    return { width: Math.round(size), height: Math.round(size) };
  });

  const insetContinentColor = $derived.by(() => {
    return hslToHex(
      geoIndicationsState.insetMap.continentColor.hue,
      geoIndicationsState.insetMap.continentColor.saturation,
      geoIndicationsState.insetMap.continentColor.lightness
    );
  });

  const insetSphereColor = $derived(
    hslToHex(
      geoIndicationsState.insetMap.sphereColor.hue,
      geoIndicationsState.insetMap.sphereColor.saturation,
      geoIndicationsState.insetMap.sphereColor.lightness
    )
  );
  const insetSeaColor = $derived.by(() => {
    return hslToHex(
      geoIndicationsState.insetMap.seaColor.hue,
      geoIndicationsState.insetMap.seaColor.saturation,
      geoIndicationsState.insetMap.seaColor.lightness
    );
  });

  const insetWindowColor = $derived(
    hslToHex(
      geoIndicationsState.insetMap.windowColor.hue,
      geoIndicationsState.insetMap.windowColor.saturation,
      geoIndicationsState.insetMap.windowColor.lightness
    )
  );

  const hasVisibleLegend = $derived(
    legendState.visible && legendState.items.some((item) => item.visible)
  );
  const defaultSide = $derived(
    resolveDefaultGeoIndicationSide({
      legendVisible: hasVisibleLegend,
      legendPosition: legendState.position ?? LegendPosition.TOP_RIGHT,
      legendDragged: legendState.dragPosition !== null
    })
  );
  // Figures are laid out in page units and CSS-scaled with the page zoom,
  // like the legend; drag positions are logical page coordinates.
  function buildGeoIndicationStyle(
    dragPosition: { x: number; y: number } | null,
    anchor: GeoIndicationAnchor | undefined
  ): string {
    const scale = getPageScale();
    const pageScaleStyle = `transform: scale(${scale});`;

    if (dragPosition) {
      return `left: ${dragPosition.x * scale}px; top: ${dragPosition.y * scale}px; bottom: auto; right: auto; ${pageScaleStyle} transform-origin: top left;`;
    }

    const defaultAnchor = anchor ?? {
      side: defaultSide,
      offset: 0,
      bottom: 0
    };
    return `${getDefaultGeoIndicationStyle(defaultAnchor, scale)} ${pageScaleStyle}`;
  }

  const insetBackgroundStyle = $derived.by(() => {
    const { enabled, color, opacity, shadow } =
      geoIndicationsState.insetMap.background;
    if (!enabled) {
      return 'background: transparent; box-shadow: none;';
    }

    return `background: hsl(${color.hue} ${color.saturation}% ${color.lightness}% / ${opacity / 100}); box-shadow: ${shadow ? layoutDropShadow(opacity / 100) : 'none'};`;
  });

  function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
  }

  const insetRenderState = $derived.by(() => {
    const _revision = mapViewRevision;
    const _deckViewState = mapInstanceStore.deckViewState;
    const _zoomLevel = mapInstanceStore.zoomLevel;
    void _revision;
    void _deckViewState;
    void _zoomLevel;

    const dimensions = insetDimensions;
    const mapBounds = getCurrentMapBounds();
    const projection = createInsetProjection(dimensions, mapBounds);
    const path = d3geo.geoPath(projection);
    const spherePath = path(WORLD_SPHERE) ?? '';
    const graticulePath = path(INSET_GRATICULE) ?? '';
    const landPaths = (worldFeatures?.features ?? [])
      .map((feature) => path(feature))
      .filter((candidate): candidate is string => Boolean(candidate));

    const viewportFeature = mapBounds
      ? buildViewportFeature(mapBounds, getCurrentFrameOutline())
      : null;
    const viewportProjectedBounds = viewportFeature
      ? path.bounds(viewportFeature)
      : null;
    const viewportWidth = viewportProjectedBounds
      ? viewportProjectedBounds[1][0] - viewportProjectedBounds[0][0]
      : 0;
    const viewportHeight = viewportProjectedBounds
      ? viewportProjectedBounds[1][1] - viewportProjectedBounds[0][1]
      : 0;
    // Only a framing too small in both directions is unreadable as an
    // outline; a flat or narrow one still says where the map looks.
    const shouldRenderViewportPoint =
      !!mapBounds &&
      (!Number.isFinite(viewportWidth) ||
        !Number.isFinite(viewportHeight) ||
        (viewportWidth < INSET_EXTENT_MIN_SIZE &&
          viewportHeight < INSET_EXTENT_MIN_SIZE));
    const viewportPath =
      viewportFeature && !shouldRenderViewportPoint
        ? path(viewportFeature)
        : null;
    const viewportPoint =
      shouldRenderViewportPoint && mapBounds
        ? getProjectedPoint(projection, mapBounds)
        : null;
    const landStrokeWidth = clamp(
      Math.min(dimensions.width, dimensions.height) * 0.0035,
      INSET_LAND_STROKE_MIN,
      INSET_LAND_STROKE_MAX
    );
    const windowStrokeWidth = clamp(
      Math.min(dimensions.width, dimensions.height) * 0.017,
      INSET_WINDOW_STROKE_MIN,
      INSET_WINDOW_STROKE_MAX
    );

    const extentBox = viewportPoint
      ? {
          x0: viewportPoint.x - viewportPoint.radius,
          y0: viewportPoint.y - viewportPoint.radius,
          x1: viewportPoint.x + viewportPoint.radius,
          y1: viewportPoint.y + viewportPoint.radius
        }
      : viewportPath && viewportProjectedBounds
        ? {
            x0: viewportProjectedBounds[0][0],
            y0: viewportProjectedBounds[0][1],
            x1: viewportProjectedBounds[1][0],
            y1: viewportProjectedBounds[1][1]
          }
        : null;

    return {
      spherePath,
      graticulePath,
      landPaths,
      viewportPath,
      viewportPoint,
      extentBox,
      landStrokeWidth,
      windowStrokeWidth
    } satisfies InsetRenderState;
  });

  const insetExtentLabelFontFamily = $derived(
    resolveFontFamilyStack(legendState.style.fontFamily)
  );
  const insetExtentLabelFontSize = $derived(
    clampFontSize(
      legendState.style.fontSize,
      resolveLayoutSizingTokens(getFormatLayoutSizingContext(formatState))
        .legend.fontSize
    )
  );
  const insetExtentLabelColor = $derived(
    hslToHex(
      legendState.style.textColor.hue,
      legendState.style.textColor.saturation,
      legendState.style.textColor.lightness
    )
  );

  // Beside the extent, on the side where the name fits, else centred under
  // or over it. The lines align on the extent side: the anchor does it.
  const insetExtentLabel = $derived.by(() => {
    const label = geoIndicationsState.insetMap.windowLabel.trim();
    const box = insetRenderState.extentBox;
    if (!label || !box) return null;

    const { width, height } = insetDimensions;
    const fontSize = insetExtentLabelFontSize;
    const gap = Math.max(3, Math.round(fontSize * 0.35));
    const lines = label.split(/\r?\n/).map((line) => line.trim());
    const lineHeight = fontSize * 1.2;
    const textWidth = Math.max(
      ...lines.map((line) =>
        measureTextWidth(line, fontSize, insetExtentLabelFontFamily, '400')
      )
    );
    const halfLine = (lines.length * lineHeight) / 2;
    const firstLineDy = (-(lines.length - 1) * lineHeight) / 2;
    const y = clamp(
      (box.y0 + box.y1) / 2,
      INSET_MAP_PADDING + halfLine,
      height - INSET_MAP_PADDING - halfLine
    );

    if (box.x1 + gap + textWidth <= width - INSET_MAP_PADDING) {
      const x = box.x1 + gap;
      return { x, y, anchor: 'start' as const, lines, lineHeight, firstLineDy };
    }
    if (box.x0 - gap - textWidth >= INSET_MAP_PADDING) {
      const x = box.x0 - gap;
      return { x, y, anchor: 'end' as const, lines, lineHeight, firstLineDy };
    }

    const x =
      textWidth >= width - INSET_MAP_PADDING * 2
        ? width / 2
        : clamp(
            (box.x0 + box.x1) / 2,
            INSET_MAP_PADDING + textWidth / 2,
            width - INSET_MAP_PADDING - textWidth / 2
          );
    const below = box.y1 + gap + halfLine;
    return {
      x,
      y:
        below + halfLine <= height - INSET_MAP_PADDING
          ? below
          : Math.max(INSET_MAP_PADDING + halfLine, box.y0 - gap - halfLine),
      anchor: 'middle' as const,
      lines,
      lineHeight,
      firstLineDy
    };
  });

  const insetMapAvailable = $derived.by(() => {
    const _revision = mapViewRevision;
    const _deckViewState = mapInstanceStore.deckViewState;
    const _zoomLevel = mapInstanceStore.zoomLevel;
    void _revision;
    void _deckViewState;
    void _zoomLevel;

    return isInsetMapAvailableForViewport(mapInstanceStore.getMapBounds(), {
      isProjectedCoordinates: projectionStore.isProjectedCoordinates,
      projection: projectionStore.renderProjection
    });
  });

  $effect(() => {
    if (
      !geoIndicationsState.visible ||
      !geoIndicationsState.insetMap.enabled ||
      !insetMapAvailable ||
      worldFeatures ||
      worldFeaturesLoadStarted
    ) {
      return;
    }

    worldFeaturesLoadStarted = true;
    const generation = ++worldFeaturesLoadGeneration;
    untrack(() => {
      void loadWorldFeatures(generation);
    });
  });

  type DragTarget = 'scale' | 'orientation' | 'inset';

  let overlayElement = $state<HTMLDivElement | null>(null);
  let scaleElement = $state<HTMLDivElement | null>(null);
  let orientationElement = $state<HTMLDivElement | null>(null);
  let insetMapElement = $state<HTMLDivElement | null>(null);
  let currentDrag = $state<DragTarget | null>(null);
  let dragStartClientX = 0;
  let dragStartClientY = 0;
  let currentDragMoved = false;
  let suppressedClickGeoTarget: DragTarget | null = null;
  let suppressedClickTimeoutId: ReturnType<typeof setTimeout> | null = null;
  let centeredGeoTarget = $state<DragTarget | null>(null);
  let previousScaleEnabled = $state<boolean | null>(null);
  let previousOrientationEnabled = $state<boolean | null>(null);
  let previousInsetMapEnabled = $state<boolean | null>(null);

  const isGeoIndicationsActive = $derived(
    globalState.selectedTool === StylingTools.GeoIndications
  );

  function getPageScale(): number {
    return Math.max(globalState.zoom.pageZoomScale, 0.1);
  }

  function getKeyboardMoveStep(): number {
    return formatState.gridEnabled ? PAGE_SNAP_STEP_PX : 1;
  }

  function getKeyboardFastMoveStep(): number {
    return formatState.gridEnabled ? PAGE_GRID_SIZE_PX * 5 : 10;
  }

  function getOverlaySize(): { width: number; height: number } | null {
    if (!overlayElement) {
      return null;
    }

    // The overlay sits on the map area. Its DOM size follows a resize
    // observer, so it lags one layout behind a page format change.
    const { margins } = formatState;
    return {
      width: Math.max(0, formatState.width - margins.left - margins.right),
      height: Math.max(0, formatState.height - margins.top - margins.bottom)
    };
  }

  function getViewportElement(): HTMLElement | null {
    return getFocusViewportElement(overlayElement);
  }

  function getDragElement(target: DragTarget): HTMLDivElement | null {
    if (target === 'scale') {
      return scaleElement;
    }

    if (target === 'orientation') {
      return orientationElement;
    }

    return insetMapElement;
  }

  function getKeyboardDragPosition(
    target: DragTarget
  ): { x: number; y: number } | null {
    const dragPosition = getDragPosition(target);
    if (dragPosition) {
      return dragPosition;
    }

    const dragElement = getDragElement(target);
    if (!overlayElement || !dragElement) {
      return null;
    }

    const scale = getPageScale();
    const overlayRect = overlayElement.getBoundingClientRect();
    const elementRect = dragElement.getBoundingClientRect();

    return {
      x: (elementRect.left - overlayRect.left) / scale,
      y: (elementRect.top - overlayRect.top) / scale
    };
  }

  function centerGeoTargetInViewport(target: DragTarget): void {
    const delta = getElementCenteringDelta(
      getViewportElement(),
      getDragElement(target)
    );

    if (!delta) {
      return;
    }

    if (Math.abs(delta.x) < 0.5 && Math.abs(delta.y) < 0.5) {
      return;
    }

    globalActions.centerPageBy(delta.x, delta.y);
  }

  function getDragPosition(
    target: DragTarget
  ): { x: number; y: number } | null {
    if (target === 'scale') {
      return geoIndicationsState.scale.dragPosition;
    }

    if (target === 'orientation') {
      return geoIndicationsState.orientation.dragPosition;
    }

    return geoIndicationsState.insetMap.dragPosition;
  }

  function setDragPosition(
    target: DragTarget,
    position: { x: number; y: number } | null
  ): void {
    if (target === 'scale') {
      geoIndicationsActions.setScaleDragPosition(position);
      return;
    }

    if (target === 'orientation') {
      geoIndicationsActions.setOrientationDragPosition(position);
      return;
    }

    geoIndicationsActions.setInsetMapDragPosition(position);
  }

  function normalizeDragPosition(
    target: DragTarget,
    position: { x: number; y: number },
    snapEnabled = formatState.gridEnabled
  ): { x: number; y: number } {
    const overlaySize = getOverlaySize();
    const dragElement = getDragElement(target);

    if (!overlaySize || !dragElement) {
      return position;
    }

    return snapAreaPointWithinPage(
      position,
      { width: dragElement.offsetWidth, height: dragElement.offsetHeight },
      { width: formatState.width, height: formatState.height },
      { x: formatState.margins.left, y: formatState.margins.top },
      snapEnabled
    );
  }

  function normalizeStoredDragPosition(
    target: DragTarget,
    snapEnabled = formatState.gridEnabled
  ): void {
    if (currentDrag === target || (target === 'inset' && insetResize)) {
      return;
    }

    const dragPosition = getDragPosition(target);
    if (!dragPosition) {
      return;
    }

    const normalizedPosition = normalizeDragPosition(
      target,
      dragPosition,
      snapEnabled
    );

    if (!areDraggablePageItemPointsEqual(normalizedPosition, dragPosition)) {
      setDragPosition(target, normalizedPosition);
    }
  }

  let handledPageResizeId = untrack(() => getLastPageResize()?.id ?? 0);

  // Declared before the re-clamping effects so they clamp the remapped
  // position.
  function remapStoredDragPositions(pageResize: PageResize): void {
    const { margins } = formatState;

    for (const target of ['scale', 'orientation', 'inset'] as const) {
      const dragPosition = getDragPosition(target);
      const element = getDragElement(target);
      if (!dragPosition || !element || currentDrag === target) {
        continue;
      }

      setDragPosition(
        target,
        remapAreaPointToResizedPage(
          dragPosition,
          { width: element.offsetWidth, height: element.offsetHeight },
          pageResize.from,
          pageResize.to,
          { x: margins.left, y: margins.top }
        )
      );
    }
  }

  $effect(() => {
    const pageResize = getLastPageResize();
    if (!pageResize || pageResize.id === handledPageResizeId) {
      return;
    }

    handledPageResizeId = pageResize.id;
    untrack(() => remapStoredDragPositions(pageResize));
  });

  $effect(() => {
    void formatState.width;
    void formatState.height;
    void formatState.margins.top;
    void formatState.margins.right;
    void formatState.margins.bottom;
    void formatState.margins.left;
    void geoIndicationsState.scale.form;
    void geoIndicationsState.scale.fontSize;
    void geoIndicationsState.scale.dragPosition;

    normalizeStoredDragPosition(
      'scale',
      untrack(() => formatState.gridEnabled)
    );
  });

  $effect(() => {
    void formatState.width;
    void formatState.height;
    void formatState.margins.top;
    void formatState.margins.right;
    void formatState.margins.bottom;
    void formatState.margins.left;
    void geoIndicationsState.orientation.size;
    void geoIndicationsState.orientation.style;
    void geoIndicationsState.orientation.dragPosition;

    normalizeStoredDragPosition(
      'orientation',
      untrack(() => formatState.gridEnabled)
    );
  });

  $effect(() => {
    void formatState.width;
    void formatState.height;
    void formatState.margins.top;
    void formatState.margins.right;
    void formatState.margins.bottom;
    void formatState.margins.left;
    void geoIndicationsState.insetMap.size;
    void geoIndicationsState.insetMap.type;
    void geoIndicationsState.insetMap.dragPosition;

    normalizeStoredDragPosition(
      'inset',
      untrack(() => formatState.gridEnabled)
    );
  });

  function clearSuppressedGeoIndicationsClick(): void {
    if (suppressedClickTimeoutId) {
      clearTimeout(suppressedClickTimeoutId);
      suppressedClickTimeoutId = null;
    }

    suppressedClickGeoTarget = null;
  }

  function suppressNextGeoIndicationsClick(target: DragTarget): void {
    clearSuppressedGeoIndicationsClick();
    suppressedClickGeoTarget = target;
    suppressedClickTimeoutId = setTimeout(() => {
      suppressedClickTimeoutId = null;
      suppressedClickGeoTarget = null;
    }, GEO_INDICATION_CLICK_SUPPRESSION_MS);
  }

  function suppressCurrentGeoIndicationsClickAfterDrag(): void {
    const completedDrag = currentDrag;
    const shouldSuppressClick = currentDragMoved;

    if (completedDrag && shouldSuppressClick) {
      suppressNextGeoIndicationsClick(completedDrag);
    }
  }

  function trackGeoIndicationsDragMove(event: PointerEvent): void {
    if (!currentDrag) {
      return;
    }

    const pointerDistance = Math.hypot(
      event.clientX - dragStartClientX,
      event.clientY - dragStartClientY
    );

    if (
      !currentDragMoved &&
      pointerDistance >= GEO_INDICATION_DRAG_THRESHOLD_PX
    ) {
      currentDragMoved = true;
    }
  }

  const geoIndicationsDragController = createDraggablePageItemController({
    getPageFrame: () => ({
      width: formatState.width,
      height: formatState.height,
      margins: formatState.margins,
      offset: { x: formatState.margins.left, y: formatState.margins.top }
    }),
    getOverlayElement: () => overlayElement,
    getPageScale,
    getCurrentPosition: () =>
      currentDrag ? getDragPosition(currentDrag) : null,
    normalizePosition: (position) =>
      currentDrag ? normalizeDragPosition(currentDrag, position) : position,
    setPosition: (position) => {
      if (currentDrag) {
        setDragPosition(currentDrag, position);
      }
    },
    onDraggingChange: (active) => {
      if (active) {
        return;
      }

      currentDrag = null;
      currentDragMoved = false;
    },
    onPointerMove: trackGeoIndicationsDragMove,
    onPointerUp: suppressCurrentGeoIndicationsClickAfterDrag
  });

  function stopDragging(): void {
    geoIndicationsDragController.stop();
  }

  function startDrag(
    event: PointerEvent,
    target: DragTarget,
    element: HTMLDivElement | null
  ): void {
    if (!interactive || !overlayElement || !element) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    dragStartClientX = event.clientX;
    dragStartClientY = event.clientY;
    currentDragMoved = false;
    currentDrag = target;

    const started = geoIndicationsDragController.start({
      event,
      itemElement: element
    });

    if (!started) {
      currentDrag = null;
      currentDragMoved = false;
    }
  }

  function handleGeoIndicationsActivate(
    event: MouseEvent | KeyboardEvent,
    target: DragTarget
  ): void {
    event.stopPropagation();
    requestGeoIndicationFocus(target);
    activateStylingToolFromMap(StylingTools.GeoIndications);
  }

  function centerGeoTargetOnClick(target: DragTarget): void {
    centerGeoTargetInViewport(target);
  }

  function isCenteredGeoTargetVisible(target: DragTarget): boolean {
    if (!geoIndicationsState.visible) {
      return false;
    }

    if (target === 'scale') {
      return geoIndicationsState.scale.enabled;
    }

    if (target === 'orientation') {
      return geoIndicationsState.orientation.enabled;
    }

    return geoIndicationsState.insetMap.enabled;
  }

  function resetCenteredGeoTargetPan(): void {
    if (!centeredGeoTarget) {
      return;
    }

    centeredGeoTarget = null;
    globalActions.restorePagePan();
  }

  function handleGeoIndicationsClick(
    event: MouseEvent,
    target: DragTarget
  ): void {
    if (suppressedClickGeoTarget === target) {
      event.preventDefault();
      event.stopPropagation();
      clearSuppressedGeoIndicationsClick();
      return;
    }

    handleGeoIndicationsActivate(event, target);
    centeredGeoTarget = target;

    const currentTarget = event.currentTarget;
    if (currentTarget instanceof HTMLElement) {
      currentTarget.focus({ preventScroll: true });
    }

    void tick().then(() => {
      centerGeoTargetOnClick(target);
    });
  }

  // While the tool is open, focus moves into its panel: the page stays
  // centred until the tool closes.
  function handleGeoIndicationsBlur(target: DragTarget): void {
    if (centeredGeoTarget !== target || isGeoIndicationsActive) {
      return;
    }

    resetCenteredGeoTargetPan();
  }

  function moveGeoIndicationWithKeyboard(
    event: KeyboardEvent,
    target: DragTarget
  ): boolean {
    const delta = getKeyboardMoveDelta(
      event,
      getKeyboardMoveStep(),
      getKeyboardFastMoveStep()
    );
    if (!delta) {
      return false;
    }

    const currentPosition = getKeyboardDragPosition(target);
    if (!currentPosition) {
      return false;
    }

    event.preventDefault();
    handleGeoIndicationsActivate(event, target);
    setDragPosition(
      target,
      normalizeDragPosition(target, {
        x: currentPosition.x + delta.x,
        y: currentPosition.y + delta.y
      })
    );
    return true;
  }

  function handleGeoIndicationsKeyDown(
    event: KeyboardEvent,
    target: DragTarget
  ): void {
    if (moveGeoIndicationWithKeyboard(event, target)) {
      return;
    }

    if (event.key !== KEY.ENTER && event.key !== KEY.SPACE) {
      return;
    }

    event.preventDefault();
    handleGeoIndicationsActivate(event, target);
    centeredGeoTarget = target;
    void tick().then(() => {
      centerGeoTargetOnClick(target);
    });
  }

  $effect(() => {
    if (!centeredGeoTarget) {
      return;
    }

    if (hidden || !isCenteredGeoTargetVisible(centeredGeoTarget)) {
      resetCenteredGeoTargetPan();
      return;
    }

    if (!isGeoIndicationsActive) {
      resetCenteredGeoTargetPan();
    }
  });

  $effect(() => {
    const scaleEnabled = geoIndicationsState.scale.enabled;
    const orientationEnabled = geoIndicationsState.orientation.enabled;
    const insetMapEnabled = geoIndicationsState.insetMap.enabled;

    if (
      previousScaleEnabled === null ||
      previousOrientationEnabled === null ||
      previousInsetMapEnabled === null
    ) {
      previousScaleEnabled = scaleEnabled;
      previousOrientationEnabled = orientationEnabled;
      previousInsetMapEnabled = insetMapEnabled;
      return;
    }

    const shouldCenterScale = !previousScaleEnabled && scaleEnabled;
    const shouldCenterOrientation =
      !previousOrientationEnabled && orientationEnabled;
    const shouldCenterInsetMap = !previousInsetMapEnabled && insetMapEnabled;

    previousScaleEnabled = scaleEnabled;
    previousOrientationEnabled = orientationEnabled;
    previousInsetMapEnabled = insetMapEnabled;

    if (hidden || !interactive) {
      return;
    }

    const targetsToCenter: DragTarget[] = [];

    if (shouldCenterScale) {
      targetsToCenter.push('scale');
    }

    if (shouldCenterOrientation) {
      targetsToCenter.push('orientation');
    }

    if (shouldCenterInsetMap) {
      targetsToCenter.push('inset');
    }

    if (targetsToCenter.length === 0) {
      return;
    }

    void tick().then(() => {
      if (hidden || !interactive) {
        return;
      }

      for (const target of targetsToCenter) {
        if (isCenteredGeoTargetVisible(target)) {
          centerGeoTargetInViewport(target);
        }
      }
    });
  });

  type InsetResizeCorner = 'nw' | 'ne' | 'se' | 'sw';
  const INSET_RESIZE_CORNERS: InsetResizeCorner[] = ['nw', 'ne', 'se', 'sw'];

  let insetResize = $state<{
    corner: InsetResizeCorner;
    startClientX: number;
    startClientY: number;
    startSize: number;
    startPosition: { x: number; y: number };
    maxGrowth: number;
  } | null>(null);

  // The inset stays square: the corner follows the pointer along the diagonal
  // while the opposite corner stays where it is, and it grows no further than
  // the page edges on the dragged side.
  function handleInsetResizePointerDown(
    event: PointerEvent,
    corner: InsetResizeCorner
  ): void {
    if (!interactive || !overlayElement || !insetMapElement) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    const scale = getPageScale();
    const overlayRect = overlayElement.getBoundingClientRect();
    const panelRect = insetMapElement.getBoundingClientRect();
    const startPosition = geoIndicationsState.insetMap.dragPosition ?? {
      x: (panelRect.left - overlayRect.left) / scale,
      y: (panelRect.top - overlayRect.top) / scale
    };
    const pageX = startPosition.x + formatState.margins.left;
    const pageY = startPosition.y + formatState.margins.top;
    const panelSize = insetMapElement.offsetWidth;
    insetResize = {
      corner,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startSize: insetDimensions.width,
      startPosition,
      maxGrowth: Math.max(
        0,
        Math.min(
          corner.includes('w') ? pageX : formatState.width - pageX - panelSize,
          corner.includes('n') ? pageY : formatState.height - pageY - panelSize
        )
      )
    };
    window.addEventListener(EVENT.POINTERMOVE, handleInsetResizeMove);
    window.addEventListener(EVENT.POINTERUP, handleInsetResizeUp);
  }

  function handleInsetResizeMove(event: PointerEvent): void {
    if (!insetResize) {
      return;
    }

    const {
      corner,
      startClientX,
      startClientY,
      startSize,
      startPosition,
      maxGrowth
    } = insetResize;
    const scale = getPageScale();
    const dx = (event.clientX - startClientX) / scale;
    const dy = (event.clientY - startClientY) / scale;
    const growth =
      ((corner.includes('e') ? dx : -dx) + (corner.includes('s') ? dy : -dy)) /
      2;
    const limits = INSET_MAP_SIZE_LIMITS[geoIndicationsState.insetMap.type];
    const size = clamp(
      Math.round(startSize + growth),
      limits.min,
      Math.max(
        limits.min,
        Math.min(limits.max, Math.floor(startSize + maxGrowth))
      )
    );
    const delta = size - startSize;

    geoIndicationsActions.setInsetMapSize(size);
    geoIndicationsActions.setInsetMapDragPosition({
      x: startPosition.x - (corner.includes('w') ? delta : 0),
      y: startPosition.y - (corner.includes('n') ? delta : 0)
    });
  }

  function handleInsetResizeUp(): void {
    insetResize = null;
    window.removeEventListener(EVENT.POINTERMOVE, handleInsetResizeMove);
    window.removeEventListener(EVENT.POINTERUP, handleInsetResizeUp);
    normalizeStoredDragPosition('inset');
  }

  function handleScalePointerDown(event: PointerEvent): void {
    startDrag(event, 'scale', scaleElement);
  }

  function handleOrientationPointerDown(event: PointerEvent): void {
    startDrag(event, 'orientation', orientationElement);
  }

  function handleInsetMapPointerDown(event: PointerEvent): void {
    startDrag(event, 'inset', insetMapElement);
  }

  let figureSizeRevision = $state(0);

  $effect(() => {
    const figures = [scaleElement, orientationElement, insetMapElement].filter(
      (element): element is HTMLDivElement => Boolean(element)
    );
    if (figures.length === 0 || typeof ResizeObserver === 'undefined') {
      return;
    }

    const observer = new ResizeObserver(() => {
      figureSizeRevision += 1;
    });
    for (const figure of figures) {
      observer.observe(figure);
    }

    return () => observer.disconnect();
  });

  // MapLibre draws its scale and the basemap attribution in its control
  // corners, over the map: the default figures keep clear of each of them.
  let mapControlBoxes = $state.raw<PageItemBox[]>([]);

  $effect(() => {
    const map = mapInstanceStore.map;
    const overlay = overlayElement;
    const { top, right, bottom, left } = formatState.mapFrame;
    void [top, right, bottom, left];
    const scale = getPageScale();
    if (!map || !overlay) {
      mapControlBoxes = [];
      return;
    }

    const controls = Array.from(
      map
        .getContainer()
        .querySelectorAll<HTMLElement>(
          ['top-left', 'top-right', 'bottom-left', 'bottom-right']
            .map((corner) => `.maplibregl-ctrl-${corner} > .maplibregl-ctrl`)
            .join(', ')
        )
    );
    const measure = () => {
      const origin = overlay.getBoundingClientRect();
      mapControlBoxes = controls.flatMap((control) => {
        const rect = control.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0
          ? [
              [
                (rect.left - origin.left) / scale,
                (rect.top - origin.top) / scale,
                (rect.right - origin.left) / scale,
                (rect.bottom - origin.top) / scale
              ] as PageItemBox
            ]
          : [];
      });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      return;
    }

    const observer = new ResizeObserver(measure);
    for (const control of controls) {
      observer.observe(control);
    }
    observer.observe(overlay);
    return () => observer.disconnect();
  });

  // Figures the user has not moved take free space on the map, clear of the
  // legend, the page texts, the map controls and the figures that were moved.
  const defaultPlacement = $derived.by(() => {
    void figureSizeRevision;
    const { width, height, margins, mapFrame } = formatState;
    const area = {
      width: width - margins.left - margins.right,
      height: height - margins.top - margins.bottom
    };
    const frame: PageItemBox = [
      Math.max(0, mapFrame.left - margins.left),
      Math.max(0, mapFrame.top - margins.top),
      Math.min(area.width, width - mapFrame.right - margins.left),
      Math.min(area.height, height - mapFrame.bottom - margins.top)
    ];
    const obstacles: PageItemBox[] = [
      ...pageItemObstaclesStore.getBoxes(['legend', 'annotations'])
    ];
    const figures: GeoIndicationsLayout['figures'][number][] = [];
    const candidates: [
      GeoIndicationFigure,
      boolean,
      HTMLDivElement | null,
      { x: number; y: number } | null
    ][] = [
      [
        'scale',
        geoIndicationsState.scale.enabled && isScaleAvailable,
        scaleElement,
        geoIndicationsState.scale.dragPosition
      ],
      [
        'orientation',
        geoIndicationsState.orientation.enabled,
        orientationElement,
        geoIndicationsState.orientation.dragPosition
      ],
      [
        'inset',
        geoIndicationsState.insetMap.enabled && insetMapAvailable,
        insetMapElement,
        geoIndicationsState.insetMap.dragPosition
      ]
    ];

    for (const [id, shown, element, dragPosition] of candidates) {
      if (!geoIndicationsState.visible || !shown) {
        continue;
      }

      const size =
        element && element.offsetWidth > 0
          ? { width: element.offsetWidth, height: element.offsetHeight }
          : null;
      if (dragPosition) {
        if (size) {
          obstacles.push([
            dragPosition.x,
            dragPosition.y,
            dragPosition.x + size.width,
            dragPosition.y + size.height
          ]);
        }
        continue;
      }
      figures.push({ id, size });
    }

    return {
      area,
      anchors: resolveDefaultGeoIndicationAnchors({
        area,
        frame,
        figures,
        obstacles,
        mapControls: mapControlBoxes,
        preferredSide: defaultSide
      })
    };
  });

  const scaleStyle = $derived(
    buildGeoIndicationStyle(
      geoIndicationsState.scale.dragPosition,
      defaultPlacement.anchors.scale
    )
  );
  const orientationStyle = $derived(
    buildGeoIndicationStyle(
      geoIndicationsState.orientation.dragPosition,
      defaultPlacement.anchors.orientation
    )
  );
  const insetPanelStyle = $derived(
    buildGeoIndicationStyle(
      geoIndicationsState.insetMap.dragPosition,
      defaultPlacement.anchors.inset
    )
  );

  // Labels placed automatically keep clear of the scale, the orientation and
  // the inset map.
  $effect(() => {
    const { area, anchors } = defaultPlacement;
    const figures: [
      HTMLDivElement | null,
      { x: number; y: number } | null,
      GeoIndicationAnchor | undefined
    ][] = [
      [scaleElement, geoIndicationsState.scale.dragPosition, anchors.scale],
      [
        orientationElement,
        geoIndicationsState.orientation.dragPosition,
        anchors.orientation
      ],
      [
        insetMapElement,
        geoIndicationsState.insetMap.dragPosition,
        anchors.inset
      ]
    ];
    const boxes = figures.flatMap(([element, dragPosition, anchor]) => {
      if (!element || element.offsetWidth <= 0 || element.offsetHeight <= 0) {
        return [];
      }

      const size = { width: element.offsetWidth, height: element.offsetHeight };
      if (dragPosition) {
        return [
          [
            dragPosition.x,
            dragPosition.y,
            dragPosition.x + size.width,
            dragPosition.y + size.height
          ] as PageItemBox
        ];
      }
      return anchor ? [resolveAnchoredBox(anchor, size, area)] : [];
    });
    pageItemObstaclesStore.setBoxes('geo-indications', boxes);
  });

  onDestroy(() => {
    pageItemObstaclesStore.setBoxes('geo-indications', []);
    worldFeaturesLoadGeneration += 1;
    centeredGeoTarget = null;
    clearSuppressedGeoIndicationsClick();
    stopDragging();
    handleInsetResizeUp();
  });
</script>

<div
  class="geo-indications-overlay"
  class:hidden={hidden}
  class:non-interactive={!interactive}
  bind:this={overlayElement}
>
  {#if geoIndicationsState.visible && geoIndicationsState.scale.enabled && isScaleAvailable}
    <div
      bind:this={scaleElement}
      class="scale-bar"
      class:draggable={interactive}
      class:dragging={currentDrag === 'scale'}
      data-workspace-pan-ignore="true"
      style={scaleStyle}
      role="button"
      tabindex="0"
      aria-label={m.geo_scale_bar_aria()}
      onclick={(event: MouseEvent) => handleGeoIndicationsClick(event, 'scale')}
      onblur={() => handleGeoIndicationsBlur('scale')}
      onkeydown={(event: KeyboardEvent) =>
        handleGeoIndicationsKeyDown(event, 'scale')}
      onpointerdown={handleScalePointerDown}
    >
      <svg
        width={scaleSvgWidth}
        height={scaleSvgHeight}
        opacity={geoIndicationsState.scale.opacity / 100}
        aria-label={m.geo_scale_bar_aria()}
      >
        {#if geoIndicationsState.scale.form === ScaleForm.BOX}
          <text
            x={scaleLabelX}
            y={scaleLabelBaselineY}
            text-anchor="middle"
            fill={scaleColor}
            font-size={scaleFontSize}
            font-family={scaleFontFamily}
          >
            {scaleLabel}
          </text>
          {#each SCALE_SEGMENTS as segment (segment)}
            <rect
              x={scaleBarStartX + segment * scaleSegmentWidth}
              y={scaleBarTopY}
              width={scaleSegmentWidth}
              height={SCALE_BAR_THICKNESS}
              fill={segment % 2 === 0 ? scaleColor : 'transparent'}
              stroke={scaleColor}
              stroke-width="1.5"
            />
          {/each}
        {:else}
          <line
            x1={scaleBarStartX}
            y1={scaleLineY}
            x2={scaleBarStartX + scaleBarWidth}
            y2={scaleLineY}
            stroke={scaleColor}
            stroke-width={geoIndicationsState.scale.lineWidth}
          />
          <text
            x={scaleLabelX}
            y={scaleLabelBaselineY}
            text-anchor="middle"
            fill={scaleColor}
            font-size={scaleFontSize}
            font-family={scaleFontFamily}
          >
            {scaleLabel}
          </text>
        {/if}
      </svg>
    </div>
  {/if}

  {#if geoIndicationsState.visible && geoIndicationsState.orientation.enabled}
    <div
      bind:this={orientationElement}
      class="north-arrow"
      class:draggable={interactive}
      class:dragging={currentDrag === 'orientation'}
      data-workspace-pan-ignore="true"
      style={orientationStyle}
      role="button"
      tabindex="0"
      aria-label={m.geo_north_indicator_aria()}
      onclick={(event: MouseEvent) =>
        handleGeoIndicationsClick(event, 'orientation')}
      onblur={() => handleGeoIndicationsBlur('orientation')}
      onkeydown={(event: KeyboardEvent) =>
        handleGeoIndicationsKeyDown(event, 'orientation')}
      onpointerdown={handleOrientationPointerDown}
    >
      <svg
        width={orientationSize}
        height={orientationSize}
        viewBox="0 0 40 50"
        opacity={geoIndicationsState.orientation.opacity / 100}
        style="overflow: visible;"
        aria-label={m.geo_north_indicator_aria()}
      >
        <g transform={`rotate(${orientationAngle.toFixed(1)} 20 25)`}>
          {#if geoIndicationsState.orientation.style === OrientationIndicatorStyle.ARROW}
            <polygon
              points="20,17 30,47 20,40 10,47"
              fill={orientationColor}
              stroke={orientationColor}
              stroke-width="1"
            />
            <text
              x="20"
              y="14"
              text-anchor="middle"
              font-size={NORTH_LETTER_SIZE}
              font-weight="bold"
              fill={orientationColor}
              font-family={orientationFontFamily}
            >
              {m.orientation_north()}
            </text>
          {:else}
            <circle
              cx="20"
              cy="32"
              r="15"
              fill="none"
              stroke={orientationColor}
              stroke-width="2"
            />
            <polygon points="20,19 23,32 20,27 17,32" fill={orientationColor} />
            <polygon
              points="20,45 23,32 20,37 17,32"
              fill="none"
              stroke={orientationColor}
              stroke-width="1"
            />
            <line
              x1="7"
              y1="32"
              x2="33"
              y2="32"
              stroke={orientationColor}
              stroke-width="1"
            />
            <text
              x="20"
              y="14"
              text-anchor="middle"
              font-size={NORTH_LETTER_SIZE}
              font-weight="bold"
              fill={orientationColor}
              font-family={orientationFontFamily}
            >
              {m.orientation_north()}
            </text>
          {/if}
        </g>
      </svg>
    </div>
  {/if}

  {#if geoIndicationsState.visible && geoIndicationsState.insetMap.enabled && insetMapAvailable}
    <div
      bind:this={insetMapElement}
      class="inset-map-panel"
      class:draggable={interactive}
      class:dragging={currentDrag === 'inset'}
      class:resizing={insetResize !== null}
      class:tool-active={isGeoIndicationsActive}
      data-workspace-pan-ignore="true"
      style={`${insetPanelStyle} ${insetBackgroundStyle}`}
      style:--_handle-scale={1 / getPageScale()}
      role="button"
      tabindex="0"
      aria-label={m.geo_inset_map()}
      onclick={(event: MouseEvent) => handleGeoIndicationsClick(event, 'inset')}
      onblur={() => handleGeoIndicationsBlur('inset')}
      onkeydown={(event: KeyboardEvent) =>
        handleGeoIndicationsKeyDown(event, 'inset')}
      onpointerdown={handleInsetMapPointerDown}
    >
      <div
        class="inset-map inset-map-globe"
        style="width: {insetDimensions.width}px; height: {insetDimensions.height}px;"
      >
        <svg
          class="inset-map-svg"
          width={insetDimensions.width}
          height={insetDimensions.height}
          viewBox="0 0 {insetDimensions.width} {insetDimensions.height}"
        >
          <defs>
            <clipPath id={insetClipId}>
              <path
                d={insetRenderState.spherePath}
                fill="none"
                style="fill: none;"
              ></path>
            </clipPath>
          </defs>
          <path
            d={insetRenderState.spherePath}
            fill={insetSeaColor}
            style={`fill: ${insetSeaColor};`}
          ></path>
          <g clip-path={`url(#${insetClipId})`}>
            {#each insetRenderState.landPaths as landPath, index (index)}
              <path
                class="inset-land-path"
                d={landPath}
                fill={insetContinentColor}
                stroke={insetContinentColor}
                stroke-width={insetRenderState.landStrokeWidth}
                opacity="0.95"
                vector-effect="non-scaling-stroke"
                style={`fill: ${insetContinentColor}; stroke: ${insetContinentColor};`}
              ></path>
            {/each}
            {#if insetRenderState.graticulePath}
              <path
                class="inset-graticule-path"
                d={insetRenderState.graticulePath}
                fill="none"
                stroke={insetSphereColor}
                stroke-width="0.5"
                vector-effect="non-scaling-stroke"
                style={`fill: none; stroke: ${insetSphereColor}; stroke-width: 0.5; vector-effect: non-scaling-stroke;`}
              ></path>
            {/if}
          </g>
          <path
            class="inset-outline"
            d={insetRenderState.spherePath}
            fill="none"
            stroke={insetSphereColor}
            stroke-width="1"
            vector-effect="non-scaling-stroke"
            style={`fill: none; stroke: ${insetSphereColor}; stroke-width: 1; vector-effect: non-scaling-stroke;`}
          ></path>
          {#if insetRenderState.viewportPath}
            <path
              class="inset-extent-path"
              d={insetRenderState.viewportPath}
              fill="none"
              stroke={insetWindowColor}
              stroke-width={insetRenderState.windowStrokeWidth}
              stroke-linecap="round"
              stroke-linejoin="round"
              vector-effect="non-scaling-stroke"
              style={`fill: none; stroke: ${insetWindowColor};`}
            ></path>
          {:else if insetRenderState.viewportPoint}
            <circle
              class="inset-extent-point"
              cx={insetRenderState.viewportPoint.x}
              cy={insetRenderState.viewportPoint.y}
              r={insetRenderState.viewportPoint.radius}
              fill={insetWindowColor}
              stroke="none"
              style={`fill: ${insetWindowColor}; stroke: none;`}
            ></circle>
          {/if}
          {#if insetExtentLabel}
            <text
              class="inset-extent-label"
              x={insetExtentLabel.x}
              y={insetExtentLabel.y}
              text-anchor={insetExtentLabel.anchor}
              dominant-baseline="central"
              font-family={insetExtentLabelFontFamily}
              font-size={insetExtentLabelFontSize}
              fill={insetExtentLabelColor}
              style={`fill: ${insetExtentLabelColor};`}
            >
              {#each insetExtentLabel.lines as line, index (index)}
                <tspan
                  x={insetExtentLabel.x}
                  dy={index === 0
                    ? insetExtentLabel.firstLineDy
                    : insetExtentLabel.lineHeight}
                >
                  {line || '\u00a0'}
                </tspan>
              {/each}
            </text>
          {/if}
        </svg>
      </div>
      {#if interactive && !globalState.isMapExporting}
        {#each INSET_RESIZE_CORNERS as corner (corner)}
          <div
            class="inset-resize-handle inset-resize-{corner}"
            role="button"
            tabindex="-1"
            aria-label={m.geo_inset_map_resize_handle()}
            onpointerdown={(event: PointerEvent) =>
              handleInsetResizePointerDown(event, corner)}
            onclick={(event: MouseEvent) => event.stopPropagation()}
            onkeydown={(event: KeyboardEvent) => event.stopPropagation()}
          ></div>
        {/each}
      {/if}
    </div>
  {/if}
</div>

<style>
  .geo-indications-overlay {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
    z-index: var(--z-content);
  }

  .geo-indications-overlay.hidden {
    opacity: 0;
    visibility: hidden;
    pointer-events: none;
  }

  :global(.is-exporting-map) .geo-indications-overlay.hidden {
    opacity: 1;
    visibility: visible;
  }

  .scale-bar {
    position: absolute;
    bottom: 12px;
    left: 12px;
    padding: 4px;
    pointer-events: auto;
    cursor: pointer;
    touch-action: none;
    outline: none;
  }

  .geo-indications-overlay.non-interactive .scale-bar,
  .geo-indications-overlay.non-interactive .north-arrow,
  .geo-indications-overlay.non-interactive .inset-map-panel {
    pointer-events: none;
    cursor: default;
  }

  .north-arrow {
    position: absolute;
    top: 12px;
    right: 12px;
    padding: 4px;
    pointer-events: auto;
    cursor: pointer;
    touch-action: none;
    outline: none;
  }

  .inset-map-panel {
    position: absolute;
    bottom: 12px;
    right: 12px;
    padding: 4px;
    border-radius: 3px;
    pointer-events: auto;
    cursor: pointer;
    touch-action: none;
    outline: none;
  }

  .geo-indications-overlay:not(.non-interactive) .scale-bar:hover,
  .geo-indications-overlay:not(.non-interactive) .north-arrow:hover,
  .geo-indications-overlay:not(.non-interactive) .inset-map-panel:hover {
    outline: 1px dashed var(--cds-border-strong-02, #6f6f6f);
  }

  .scale-bar.draggable,
  .north-arrow.draggable,
  .inset-map-panel.draggable {
    cursor: grab;
  }

  .scale-bar.dragging,
  .north-arrow.dragging,
  .inset-map-panel.dragging {
    cursor: grabbing;
    user-select: none;
  }

  .inset-map {
    position: relative;
    overflow: hidden;
  }

  .inset-map-globe {
    border-radius: 50%;
  }

  .inset-map-svg {
    display: block;
    width: 100%;
    height: 100%;
  }

  .inset-land-path {
    opacity: 0.95;
    vector-effect: non-scaling-stroke;
  }

  .inset-graticule-path {
    stroke-width: 0.5;
    vector-effect: non-scaling-stroke;
  }

  .inset-extent-path {
    stroke-linecap: round;
    stroke-linejoin: round;
    vector-effect: non-scaling-stroke;
  }

  .inset-outline {
    fill: none;
    stroke-width: 1;
    vector-effect: non-scaling-stroke;
  }

  .inset-resize-handle {
    position: absolute;
    width: 8px;
    height: 8px;
    background: white;
    border: 2px solid var(--cds-background-brand, #0072c3);
    border-radius: 2px;
    transform: translate(-50%, -50%) scale(var(--_handle-scale, 1));
    opacity: 0;
  }

  .inset-map-panel:hover .inset-resize-handle,
  .inset-map-panel:focus-visible .inset-resize-handle,
  .inset-map-panel.resizing .inset-resize-handle,
  .inset-map-panel.tool-active .inset-resize-handle {
    opacity: 1;
  }

  .inset-resize-nw {
    left: 0;
    top: 0;
    cursor: nwse-resize;
  }

  .inset-resize-ne {
    left: 100%;
    top: 0;
    cursor: nesw-resize;
  }

  .inset-resize-se {
    left: 100%;
    top: 100%;
    cursor: nwse-resize;
  }

  .inset-resize-sw {
    left: 0;
    top: 100%;
    cursor: nesw-resize;
  }
</style>
