import { SvelteMap } from 'svelte/reactivity';
import type {
  LongFormatLabels,
  LongFormatMetadataSource,
  LongFormatProfile
} from '$lib/features/duckdb';
import type { LongFormatColumnRole } from '../services/long-format-roles';

export type LongFormatStatus = 'detected' | 'reshaped';

export interface LongFormatState {
  /** Table the detection ran on; a new table means a new detection. */
  tableName: string;
  status: LongFormatStatus;
  roles: Record<string, LongFormatColumnRole>;
  level: string | null;
  profile: LongFormatProfile | null;
  /** Long rows kept once the dataset holds one row per entity. */
  sourceTableName: string | null;
  extractedColumns: string[];
  /** Optional labels file joined to the codes. */
  metadata: LongFormatMetadataSource | null;
  metadataDatasetId: string | null;
  labels: LongFormatLabels;
}

const NO_LABELS: LongFormatLabels = { variables: {}, modalities: {} };

// Session only: the prototype does not persist the reshape, so a reload
// brings the long table back.
const states = new SvelteMap<string, LongFormatState>();

function update(datasetId: string, patch: Partial<LongFormatState>): void {
  const current = states.get(datasetId);
  if (!current) return;
  states.set(datasetId, { ...current, ...patch });
}

export const longFormatStore = {
  get(datasetId: string | undefined): LongFormatState | undefined {
    return datasetId ? states.get(datasetId) : undefined;
  },

  isAwaitingReshape(datasetId: string | undefined): boolean {
    return this.get(datasetId)?.status === 'detected';
  },

  setDetected(
    datasetId: string,
    tableName: string,
    roles: Record<string, LongFormatColumnRole>
  ): void {
    states.set(datasetId, {
      tableName,
      status: 'detected',
      roles,
      level: null,
      profile: null,
      sourceTableName: null,
      extractedColumns: [],
      metadata: null,
      metadataDatasetId: null,
      labels: NO_LABELS
    });
  },

  setRole(datasetId: string, column: string, role: LongFormatColumnRole): void {
    const current = states.get(datasetId);
    if (!current) return;
    const roles = { ...current.roles };
    // Entity, level and value are held by one column at most.
    if (role === 'entity' || role === 'level' || role === 'value') {
      for (const [name, existing] of Object.entries(roles)) {
        if (existing === role) roles[name] = 'dimension';
      }
    }
    roles[column] = role;
    update(datasetId, { roles, profile: null, level: null });
  },

  setProfile(datasetId: string, profile: LongFormatProfile): void {
    const current = states.get(datasetId);
    if (!current) return;
    const level =
      current.level ??
      (profile.levels.length > 0 ? profile.levels[0].value : null);
    update(datasetId, { profile, level });
  },

  setMetadata(
    datasetId: string,
    metadataDatasetId: string | null,
    metadata: LongFormatMetadataSource | null,
    labels: LongFormatLabels | null
  ): void {
    update(datasetId, {
      metadataDatasetId,
      metadata,
      labels: labels ?? NO_LABELS
    });
  },

  setLevel(datasetId: string, level: string | null): void {
    update(datasetId, { level });
  },

  setReshaped(datasetId: string, sourceTableName: string): void {
    update(datasetId, { status: 'reshaped', sourceTableName });
  },

  addExtractedColumns(datasetId: string, columns: string[]): void {
    const current = states.get(datasetId);
    if (!current) return;
    update(datasetId, {
      extractedColumns: [...current.extractedColumns, ...columns]
    });
  },

  forget(datasetId: string): void {
    states.delete(datasetId);
  }
};
