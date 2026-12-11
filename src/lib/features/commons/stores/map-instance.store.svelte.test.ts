import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Map as MapLibreMap } from 'maplibre-gl';
import {
  DEFAULT_MAP_BASE_ZOOM,
  MAX_MAP_ZOOM_PERCENT,
  MIN_MAP_ZOOM_PERCENT,
  ORTHOGRAPHIC_MAP_BASE_ZOOM,
  resolveMapZoomBounds,
  resolveMapZoomLevel,
  resolveOrthographicZoomBounds,
  resolveOrthographicZoomLevel
} from '$lib/features/map/utils/map-zoom.utils';
import {
  injectProjectionContext,
  mapInstanceStore
} from './map-instance.store.svelte';

const mocks = vi.hoisted(() => ({
  registerMock: vi.fn(),
  notifyChangeMock: vi.fn(),
  getBboxCenterMock: vi.fn<() => [number, number]>(() => [0, 0]),
  getMaxScaleMock: vi.fn(() => 1),
  projectionStoreMock: {
    referenceBbox: null as [number, number, number, number] | null,
    canvasSize: { width: 800, height: 600 },
    fitPaddingPx: 0,
    renderScale: 1,
    isProjectedCoordinates: false
  }
}));

vi.mock('$lib/features/project-management/core', () => ({
  persistenceRegistry: {
    register: mocks.registerMock,
    notifyChange: mocks.notifyChangeMock
  }
}));

vi.mock('$lib/features/map/stores/projection.store.svelte', () => ({
  projectionStore: mocks.projectionStoreMock
}));

vi.mock('$lib/features/map/core/projscreen', () => ({
  get_bbox_center: mocks.getBboxCenterMock,
  get_max_scale: mocks.getMaxScaleMock
}));

const mapViewStatePersistenceEntry = mocks.registerMock.mock.calls.find(
  ([entry]) => entry?.key === 'mapViewState'
)?.[0] as { serialize: () => unknown } | undefined;

interface MockMapState {
  currentZoom: number;
  minZoom: number;
  maxZoom: number;
}

function createMapMock(initialZoom = DEFAULT_MAP_BASE_ZOOM) {
  const state: MockMapState = {
    currentZoom: initialZoom,
    minZoom: Number.NEGATIVE_INFINITY,
    maxZoom: Number.POSITIVE_INFINITY
  };

  const map = {
    getZoom: vi.fn(() => state.currentZoom),
    setZoom: vi.fn((zoom: number) => {
      state.currentZoom = Math.max(
        state.minZoom,
        Math.min(state.maxZoom, zoom)
      );
    }),
    setMinZoom: vi.fn((zoom: number) => {
      state.minZoom = zoom;
      state.currentZoom = Math.max(state.currentZoom, state.minZoom);
    }),
    setMaxZoom: vi.fn((zoom: number) => {
      state.maxZoom = zoom;
      state.currentZoom = Math.min(state.currentZoom, state.maxZoom);
    }),
    jumpTo: vi.fn(({ center }: { center?: [number, number] }) => {
      if (!center) return;
    }),
    getCanvas: vi.fn(() => null),
    getBounds: vi.fn(() => ({
      getNorth: () => 0,
      getSouth: () => 0,
      getEast: () => 0,
      getWest: () => 0
    })),
    getCenter: vi.fn(() => ({ lng: 0, lat: 0 }))
  };

  return {
    map: map as unknown as MapLibreMap,
    state
  };
}

function createDeckMock() {
  const deck = {
    setProps: vi.fn()
  };

  return {
    deck,
    setPropsMock: deck.setProps
  };
}

describe('mapInstanceStore map zoom bounds', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projectionStoreMock.referenceBbox = null;
    mocks.projectionStoreMock.canvasSize = { width: 800, height: 600 };
    mocks.projectionStoreMock.fitPaddingPx = 0;
    mocks.projectionStoreMock.renderScale = 1;
    mocks.projectionStoreMock.isProjectedCoordinates = false;
    mocks.getBboxCenterMock.mockReturnValue([0, 0]);
    mocks.getMaxScaleMock.mockReturnValue(1);
    injectProjectionContext(() => ({
      referenceBbox: mocks.projectionStoreMock.referenceBbox,
      canvasSize: mocks.projectionStoreMock.canvasSize,
      fitPaddingPx: mocks.projectionStoreMock.fitPaddingPx,
      renderScale: mocks.projectionStoreMock.renderScale,
      isProjectedCoordinates: mocks.projectionStoreMock.isProjectedCoordinates
    }));
    mapInstanceStore.reset();
  });

  it('updates native MapLibre min/max zoom when the base zoom changes', () => {
    const mapMock = createMapMock(4.8);
    mapInstanceStore.setMapInstance(mapMock.map);

    vi.clearAllMocks();
    mapInstanceStore.setBaseZoomLevel(4.8);

    const bounds = resolveMapZoomBounds(4.8);

    expect(mapMock.state.minZoom).toBeCloseTo(bounds.minZoom, 10);
    expect(mapMock.state.maxZoom).toBeCloseTo(bounds.maxZoom, 10);
    expect(mapMock.state.currentZoom).toBeCloseTo(4.8, 10);
    expect(mapInstanceStore.zoomLevel).toBe(100);
  });

  it('clamps direct map zoom assignments to the configured UI range', () => {
    const mapMock = createMapMock();
    mapInstanceStore.setMapInstance(mapMock.map);

    vi.clearAllMocks();
    mapInstanceStore.setZoom(resolveMapZoomLevel(DEFAULT_MAP_BASE_ZOOM, 9000));

    expect(mapMock.state.currentZoom).toBeCloseTo(
      resolveMapZoomLevel(DEFAULT_MAP_BASE_ZOOM, MAX_MAP_ZOOM_PERCENT),
      10
    );
  });

  it('clamps direct orthographic zoom assignments to the configured UI range', () => {
    const { deck } = createDeckMock();
    const maxZoom = resolveOrthographicZoomLevel(MAX_MAP_ZOOM_PERCENT);

    mapInstanceStore.setDeckInstance(deck as never);
    mapInstanceStore.setMapLoaded(true);
    mapInstanceStore.setZoom(resolveOrthographicZoomLevel(9000));

    expect(mapInstanceStore.deckViewState.zoom).toBeCloseTo(maxZoom, 10);
    expect(mapInstanceStore.zoomLevel).toBe(MAX_MAP_ZOOM_PERCENT);
  });

  it('converts orthographic zoom percents against neutral Deck zoom', () => {
    const { deck } = createDeckMock();

    mapInstanceStore.setDeckInstance(deck as never);
    mapInstanceStore.setMapLoaded(true);
    mapInstanceStore.setZoomPercent(200);

    expect(mapInstanceStore.deckViewState.zoom).toBeCloseTo(
      resolveOrthographicZoomLevel(200),
      10
    );
    expect(mapInstanceStore.zoomLevel).toBe(200);
  });

  it('derives visible bounds from the orthographic Deck view state', () => {
    const { deck } = createDeckMock();

    mocks.projectionStoreMock.referenceBbox = [-200, -100, 200, 100];
    mocks.projectionStoreMock.canvasSize = { width: 800, height: 600 };
    mocks.getBboxCenterMock.mockReturnValue([0, 0]);
    mocks.getMaxScaleMock.mockReturnValue(2);

    mapInstanceStore.setDeckInstance(deck as never);
    mapInstanceStore.setMapLoaded(true);
    mapInstanceStore.updateDeckViewState({
      target: [20, -10, 0],
      zoom: 1
    });

    expect(mapInstanceStore.getMapBounds()).toEqual({
      north: 70,
      south: -80,
      east: 110,
      west: -90
    });
  });

  it('derives orthographic Deck bounds even when a MapLibre instance is present', () => {
    const mapMock = createMapMock();
    const { deck } = createDeckMock();

    mocks.projectionStoreMock.referenceBbox = [-200, -100, 200, 100];
    mocks.projectionStoreMock.canvasSize = { width: 800, height: 600 };
    mocks.getBboxCenterMock.mockReturnValue([0, 0]);
    mocks.getMaxScaleMock.mockReturnValue(2);

    mapInstanceStore.setMapInstance(mapMock.map);
    mapInstanceStore.setDeckInstance(deck as never);
    mapInstanceStore.setMapLoaded(true);
    mapInstanceStore.updateDeckViewState({
      target: [20, -10, 0],
      zoom: 1
    });

    expect(mapInstanceStore.getMapBounds()).toEqual({
      north: 0,
      south: 0,
      east: 0,
      west: 0
    });
    expect(mapInstanceStore.getDeckMapBounds()).toEqual({
      north: 70,
      south: -80,
      east: 110,
      west: -90
    });
  });

  it('keeps visible bounds independent of the page zoom', () => {
    const { deck } = createDeckMock();

    mocks.projectionStoreMock.referenceBbox = [-200, -100, 200, 100];
    mocks.projectionStoreMock.canvasSize = { width: 800, height: 600 };
    mocks.getBboxCenterMock.mockReturnValue([0, 0]);
    mocks.getMaxScaleMock.mockReturnValue(2);

    mapInstanceStore.setDeckInstance(deck as never);
    mapInstanceStore.setMapLoaded(true);

    // Zooming the page doubles the render scale, and the Deck target follows
    // it because the view state lives in scaled device pixels. The framing has
    // not moved, so the visible extent must come back identical.
    mocks.projectionStoreMock.renderScale = 1;
    mapInstanceStore.updateDeckViewState({ target: [20, -10, 0], zoom: 1 });
    const atPageZoom100 = mapInstanceStore.getDeckMapBounds();

    mocks.projectionStoreMock.renderScale = 2;
    mapInstanceStore.updateDeckViewState({ target: [40, -20, 0], zoom: 1 });
    const atPageZoom200 = mapInstanceStore.getDeckMapBounds();

    expect(atPageZoom200).toEqual(atPageZoom100);
  });

  it('keeps orthographic auto-fit at neutral zoom after MapLibre base zoom changes', () => {
    const { deck, setPropsMock } = createDeckMock();
    const zoomBounds = resolveOrthographicZoomBounds();

    mapInstanceStore.setDeckInstance(deck as never);
    mapInstanceStore.setMapLoaded(true);
    mapInstanceStore.setBaseZoomLevel(4.8);

    mapInstanceStore.fitToOrthographicBounds('dataset');

    expect(mapInstanceStore.deckViewState.zoom).toBe(
      ORTHOGRAPHIC_MAP_BASE_ZOOM
    );
    expect(mapInstanceStore.zoomLevel).toBe(100);
    expect(setPropsMock).toHaveBeenLastCalledWith({
      viewState: {
        main: {
          target: [0, 0, 0],
          zoom: ORTHOGRAPHIC_MAP_BASE_ZOOM,
          minZoom: zoomBounds.minZoom,
          maxZoom: zoomBounds.maxZoom
        }
      },
      initialViewState: {
        main: {
          target: [0, 0, 0],
          zoom: ORTHOGRAPHIC_MAP_BASE_ZOOM,
          minZoom: zoomBounds.minZoom,
          maxZoom: zoomBounds.maxZoom
        }
      }
    });
  });

  it('stops zooming in once the map hits the supported max percent', () => {
    const mapMock = createMapMock(
      resolveMapZoomLevel(DEFAULT_MAP_BASE_ZOOM, MAX_MAP_ZOOM_PERCENT)
    );
    mapInstanceStore.setMapInstance(mapMock.map);

    vi.clearAllMocks();
    mapInstanceStore.zoomIn();

    expect(mapMock.state.currentZoom).toBeCloseTo(
      resolveMapZoomLevel(DEFAULT_MAP_BASE_ZOOM, MAX_MAP_ZOOM_PERCENT),
      10
    );
  });

  it('stops zooming out once the map hits the supported min percent', () => {
    const mapMock = createMapMock(
      resolveMapZoomLevel(DEFAULT_MAP_BASE_ZOOM, MIN_MAP_ZOOM_PERCENT)
    );
    mapInstanceStore.setMapInstance(mapMock.map);

    vi.clearAllMocks();
    mapInstanceStore.zoomOut();

    expect(mapMock.state.currentZoom).toBeCloseTo(
      resolveMapZoomBounds(DEFAULT_MAP_BASE_ZOOM).minZoom,
      10
    );
  });

  it('marks maplibre centering as a manual viewport change', () => {
    const mapMock = createMapMock();
    mapInstanceStore.setMapInstance(mapMock.map);

    vi.clearAllMocks();
    mapInstanceStore.centerOnDataPoint(2.35, 48.86);

    expect(mapMock.map.jumpTo).toHaveBeenCalledWith({
      center: [2.35, 48.86]
    });
    expect(mapInstanceStore.viewportFitMode).toBe('manual');
    expect(mocks.notifyChangeMock).toHaveBeenCalledWith('mapViewState');
  });

  it('serializes the current maplibre viewport through the registry payload', () => {
    const mapMock = createMapMock(5.25);
    (
      mapMock.map as unknown as {
        getCenter: () => { lng: number; lat: number };
      }
    ).getCenter = vi.fn(() => ({ lng: 2.35, lat: 48.86 }));
    mapInstanceStore.setMapInstance(mapMock.map);
    mapInstanceStore.setMapLoaded(true);
    mapInstanceStore.setBaseZoomLevel(4.8);

    expect(mapViewStatePersistenceEntry?.serialize()).toEqual({
      zoom: 5.25,
      center: [2.35, 48.86],
      baseZoom: 4.8,
      renderScale: 1
    });
  });

  it('applies a restored maplibre viewport without going through auto-fit', () => {
    const mapMock = createMapMock();
    mapInstanceStore.setMapInstance(mapMock.map);
    mapInstanceStore.setMapLoaded(true);
    mapInstanceStore.restoreFromSerialized({
      zoom: 6,
      center: [2.35, 48.86],
      baseZoom: 5.1
    });

    expect(mapInstanceStore.hasPendingMapLibreRestore).toBe(true);
    expect(mapInstanceStore.applyPendingMapLibreRestore()).toBe(true);
    expect(mapMock.map.jumpTo).toHaveBeenCalledWith({
      center: [2.35, 48.86],
      zoom: 6
    });
    expect(mapInstanceStore.hasPendingMapLibreRestore).toBe(false);
    expect(mapInstanceStore.baseZoomLevel).toBe(5.1);
    expect(mapInstanceStore.viewportFitMode).toBe('manual');
  });

  it('should show the saved extent when the page is displayed at another scale', () => {
    const mapMock = createMapMock();
    mapInstanceStore.setMapInstance(mapMock.map);
    mapInstanceStore.setMapLoaded(true);
    mocks.projectionStoreMock.renderScale = 1.5;
    mapInstanceStore.restoreFromSerialized({
      zoom: 11,
      center: [10, 53.5],
      baseZoom: 9.5,
      renderScale: 3
    });

    expect(mapInstanceStore.applyPendingMapLibreRestore()).toBe(true);
    expect(mapMock.map.jumpTo).toHaveBeenCalledWith({
      center: [10, 53.5],
      zoom: 10
    });
    expect(mapInstanceStore.baseZoomLevel).toBe(8.5);
  });

  it('should keep the opened project view when the previous map moves before the restore', () => {
    const mapMock = createMapMock(3);
    mapInstanceStore.setMapInstance(mapMock.map);
    mapInstanceStore.setMapLoaded(true);
    const restoredView = {
      zoom: 13.4,
      center: [2.36, 48.83] as [number, number],
      baseZoom: 13.1
    };
    mapInstanceStore.restoreFromSerialized(restoredView);

    // `moveend` of the previous project's map, resized as the page changes.
    mapInstanceStore.persistCurrentMapLibreViewState();

    expect(mapInstanceStore.hasPendingMapLibreRestore).toBe(true);
    expect(mapViewStatePersistenceEntry?.serialize()).toEqual(restoredView);
    expect(mapInstanceStore.applyPendingMapLibreRestore()).toBe(true);
    expect(mapMock.map.jumpTo).toHaveBeenCalledWith({
      center: [2.36, 48.83],
      zoom: 13.4
    });
  });

  it('does not serialize a fallback orthographic viewport before projection bounds exist', () => {
    expect(mapViewStatePersistenceEntry?.serialize()).toBeNull();
  });

  it('waits for projection bounds before applying a restored orthographic view', () => {
    const { deck, setPropsMock } = createDeckMock();
    const zoomBounds = resolveOrthographicZoomBounds();

    mapInstanceStore.setDeckInstance(deck as never);
    mapInstanceStore.setMapLoaded(true);
    mapInstanceStore.restoreFromSerialized({
      zoom: 2,
      target: [10, 20, 0]
    });

    mapInstanceStore.fitToOrthographicBounds();

    expect(setPropsMock).not.toHaveBeenCalled();
    expect(mocks.notifyChangeMock).not.toHaveBeenCalled();

    mocks.projectionStoreMock.referenceBbox = [0, 0, 100, 100];
    mocks.getBboxCenterMock.mockReturnValue([50, 50]);
    mocks.getMaxScaleMock.mockReturnValue(2);

    mapInstanceStore.fitToOrthographicBounds();

    expect(setPropsMock).toHaveBeenCalledWith({
      viewState: {
        main: {
          target: [-80, -60, 0],
          zoom: 2,
          minZoom: zoomBounds.minZoom,
          maxZoom: zoomBounds.maxZoom
        }
      },
      initialViewState: {
        main: {
          target: [-80, -60, 0],
          zoom: 2,
          minZoom: zoomBounds.minZoom,
          maxZoom: zoomBounds.maxZoom
        }
      }
    });
    expect(mocks.notifyChangeMock).toHaveBeenCalledWith('mapViewState');
  });

  it('restores the view center relative to the reference extent when the map is drawn at another size', () => {
    const { deck, setPropsMock } = createDeckMock();

    mapInstanceStore.setDeckInstance(deck as never);
    mapInstanceStore.setMapLoaded(true);
    // Saved in a larger cell: its absolute target no longer matches this extent.
    mapInstanceStore.restoreFromSerialized({
      zoom: 2,
      target: [418, 215, 0],
      targetRatio: [0.1, -0.2]
    });
    mocks.projectionStoreMock.referenceBbox = [0, 0, 100, 100];
    mocks.getBboxCenterMock.mockReturnValue([50, 50]);
    mocks.getMaxScaleMock.mockReturnValue(2);

    mapInstanceStore.fitToOrthographicBounds();

    expect(setPropsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        viewState: {
          main: expect.objectContaining({ target: [20, -40, 0], zoom: 2 })
        }
      })
    );
    expect(mapViewStatePersistenceEntry?.serialize()).toMatchObject({
      zoom: 2,
      targetRatio: [0.1, -0.2]
    });
  });

  it('should reopen an automatic view at its base zoom as 100 % when it was saved automatic', () => {
    const { deck } = createDeckMock();
    const saved = {
      zoom: 0.5,
      target: [60, 50, 0] as [number, number, number],
      targetRatio: [0.1, 0] as [number, number],
      baseZoom: 0.5,
      baseTargetRatio: [0.1, 0] as [number, number],
      auto: true
    };

    mapInstanceStore.setDeckInstance(deck as never);
    mapInstanceStore.setMapLoaded(true);
    mapInstanceStore.restoreFromSerialized(saved);
    mocks.projectionStoreMock.referenceBbox = [0, 0, 100, 100];
    mocks.getBboxCenterMock.mockReturnValue([50, 50]);
    mapInstanceStore.fitToOrthographicBounds();

    expect(mapInstanceStore.isViewportAutoFitManaged).toBe(true);
    expect(mapInstanceStore.hasPendingOrthographicRestore).toBe(false);
    expect(mapInstanceStore.zoomLevel).toBe(100);
    expect(mapViewStatePersistenceEntry?.serialize()).toMatchObject({
      zoom: 0.5,
      baseZoom: 0.5,
      baseTargetRatio: [0.1, 0],
      auto: true
    });

    mapInstanceStore.restoreFromSerialized({ zoom: 0.5, target: [60, 50, 0] });
    mapInstanceStore.fitToOrthographicBounds();

    expect(mapInstanceStore.isViewportAutoFitManaged).toBe(false);
    expect(mapInstanceStore.zoomLevel).toBeGreaterThan(100);
  });

  it('drops an implausible restored orthographic target and recenters the view', () => {
    const { deck, setPropsMock } = createDeckMock();
    const zoomBounds = resolveOrthographicZoomBounds();

    mapInstanceStore.setDeckInstance(deck as never);
    mapInstanceStore.setMapLoaded(true);
    mocks.projectionStoreMock.referenceBbox = [200, 100, 600, 400];
    mocks.getBboxCenterMock.mockReturnValue([400, 250]);
    mapInstanceStore.restoreFromSerialized({
      zoom: 0,
      target: [0, 0, 0]
    });

    mapInstanceStore.fitToOrthographicBounds();

    expect(setPropsMock).toHaveBeenCalledWith({
      viewState: {
        main: {
          target: [0, 0, 0],
          zoom: ORTHOGRAPHIC_MAP_BASE_ZOOM,
          minZoom: zoomBounds.minZoom,
          maxZoom: zoomBounds.maxZoom
        }
      },
      initialViewState: {
        main: {
          target: [0, 0, 0],
          zoom: ORTHOGRAPHIC_MAP_BASE_ZOOM,
          minZoom: zoomBounds.minZoom,
          maxZoom: zoomBounds.maxZoom
        }
      }
    });
    expect(mocks.notifyChangeMock).toHaveBeenCalledWith('mapViewState');
  });
});

describe('mapInstanceStore orthographic data anchoring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projectionStoreMock.referenceBbox = [-200, -100, 200, 100];
    mocks.projectionStoreMock.canvasSize = { width: 800, height: 600 };
    mocks.projectionStoreMock.fitPaddingPx = 0;
    mocks.projectionStoreMock.isProjectedCoordinates = false;
    mocks.getBboxCenterMock.mockReturnValue([0, 0]);
    mocks.getMaxScaleMock.mockReturnValue(2);
    injectProjectionContext(() => ({
      referenceBbox: mocks.projectionStoreMock.referenceBbox,
      canvasSize: mocks.projectionStoreMock.canvasSize,
      fitPaddingPx: mocks.projectionStoreMock.fitPaddingPx,
      isProjectedCoordinates: mocks.projectionStoreMock.isProjectedCoordinates
    }));
    mapInstanceStore.reset();
  });

  it('returns null without a deck reference', () => {
    expect(mapInstanceStore.projectDataToViewportPx(0, 0)).toBeNull();
    expect(mapInstanceStore.unprojectViewportPxToData(400, 300)).toBeNull();
  });

  it('projects a data point to a viewport pixel and inverts it back', () => {
    const { deck } = createDeckMock();
    mapInstanceStore.setDeckInstance(deck as never);
    mapInstanceStore.setMapLoaded(true);
    mapInstanceStore.updateDeckViewState({ target: [20, -10, 0], zoom: 1 });

    // world = [2*x, 2*y]; center = (400, 300); zoomScale = 2; flipY:false →
    // world +y points UP the screen.
    expect(mapInstanceStore.projectDataToViewportPx(0, 0)).toEqual({
      x: (2 * 0 - 20) * 2 + 400,
      y: 300 - (2 * 0 + 10) * 2
    });

    // The visible-bounds center maps to the canvas center.
    expect(mapInstanceStore.projectDataToViewportPx(10, -5)).toEqual({
      x: 400,
      y: 300
    });

    const inverted = mapInstanceStore.unprojectViewportPxToData(400, 300);
    expect(inverted?.x).toBeCloseTo(10, 10);
    expect(inverted?.y).toBeCloseTo(-5, 10);
  });

  it('moves the projected pixel when the deck view state zooms', () => {
    const { deck } = createDeckMock();
    mapInstanceStore.setDeckInstance(deck as never);
    mapInstanceStore.setMapLoaded(true);

    mapInstanceStore.updateDeckViewState({ target: [0, 0, 0], zoom: 1 });
    const atZoom1 = mapInstanceStore.projectDataToViewportPx(50, 0);

    mapInstanceStore.updateDeckViewState({ target: [0, 0, 0], zoom: 2 });
    const atZoom2 = mapInstanceStore.projectDataToViewportPx(50, 0);

    expect(atZoom1).not.toBeNull();
    expect(atZoom2).not.toBeNull();
    // Same anchor, deeper zoom → further from the unchanged viewport center.
    const offsetAtZoom1 = Math.abs((atZoom1?.x ?? 0) - 400);
    const offsetAtZoom2 = Math.abs((atZoom2?.x ?? 0) - 400);
    expect(offsetAtZoom2).toBeGreaterThan(offsetAtZoom1);
  });
});
