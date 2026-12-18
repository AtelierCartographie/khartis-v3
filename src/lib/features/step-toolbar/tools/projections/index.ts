export {
  projectionActions,
  getProjectionState,
  listCatalogueProjectionIds,
  listReferenceBasemapProjections,
  selectReferenceBasemapProjection
} from './projection.store.svelte';
export type { ProjectionState } from '../../types/projections.types';
export { buildProjectionRenderKey } from './projection-render-key';
export {
  buildMapGeoreference,
  getCurrentProjectionContext,
  resolveCurrentProjection,
  describeMapGeoreferenceAvailability,
  formatGeoreferenceReadme,
  getMapGeoreferenceAvailability,
  resolveMapVectorCrs,
  type MapVectorCrs,
  type MapSeam,
  type MapGeoreference,
  type MapGeoreferenceAvailability
} from './projection-georeference.utils';
