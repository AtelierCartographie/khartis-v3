import {
  DistanceUnit,
  InsetMapType,
  OrientationIndicatorStyle,
  ScaleForm
} from '$lib/features/commons/constants/ui.constants';

export interface ColorState {
  hue: number;
  saturation: number;
  lightness: number;
}

export interface DragPosition {
  x: number;
  y: number;
}

export interface GeoIndicationsState {
  visible: boolean;
  scale: {
    enabled: boolean;
    form: ScaleForm;
    lineWidth: number;
    /** 0 to 100. */
    opacity: number;
    distance: number;
    // When true, distance is re-suggested whenever projection/zoom/center
    // changes — releases stale auto-suggestions from previous sessions when
    // they no longer match the current view. Flips to false the moment the
    // user types a value in the input.
    autoTuned: boolean;
    units: DistanceUnit;
    color: ColorState;
    fontFamily: string;
    fontSize: number;
    expanded: boolean;
    dragPosition: DragPosition | null;
  };
  orientation: {
    enabled: boolean;
    style: OrientationIndicatorStyle;
    size: number;
    color: ColorState;
    /** 0 to 100. */
    opacity: number;
    dragPosition: DragPosition | null;
  };
  insetMap: {
    enabled: boolean;
    type: InsetMapType;
    size: number;
    /** Name written beside the extent; empty draws nothing. */
    windowLabel: string;
    windowColor: ColorState;
    continentColor: ColorState;
    seaColor: ColorState;
    /** Outline of the globe and its graticules. */
    sphereColor: ColorState;
    background: {
      enabled: boolean;
      color: ColorState;
      /** 0 to 100. */
      opacity: number;
      shadow: boolean;
    };
    useBasemapColors: boolean;
    zoom: number;
    centerLongitude: number;
    centerLatitude: number;
    dragPosition: DragPosition | null;
  };
}
