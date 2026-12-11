import type { LongFormatRoles } from '$lib/features/duckdb';

export type LongFormatColumnRole =
  | 'entity'
  | 'entityLabel'
  | 'level'
  | 'dimension'
  | 'value'
  | 'attribute'
  | 'constant';

export interface LongFormatColumnInput {
  name: string;
  numeric: boolean;
  distinct: number;
}

export interface LongFormatGuess {
  isLong: boolean;
  roles: Record<string, LongFormatColumnRole>;
}

const MAX_DIMENSION_MODALITIES = 1000;
const MIN_ROWS_PER_ENTITY = 2;
const MIN_LABELLED_ENTITIES = 20;

// SDMX (INSEE Melodi, Eurostat, OECD) and the usual spellings elsewhere.
const VALUE_NAMES = ['obs_value', 'value', 'valeur', 'val', 'values'];
const ENTITY_NAMES = [
  'geo',
  'ref_area',
  'codgeo',
  'geo_code',
  'geo_id',
  'country_code',
  'country code',
  'countrycode',
  'iso3',
  'iso3c',
  'iso_code',
  'nuts_id',
  'code_insee'
];
const LEVEL_NAMES = [
  'geo_object',
  'geo_level',
  'nivgeo',
  'niveau_geo',
  'level',
  'typgeo'
];
const ATTRIBUTE_NAMES = [
  'obs_status',
  'obs_flag',
  'obs_conf',
  'conf_status',
  'unit_mult',
  'decimals',
  'flag',
  'flags',
  'status'
];

function nameIn(name: string, list: readonly string[]): boolean {
  return list.includes(name.trim().toLowerCase());
}

/**
 * Guesses the part each column plays in a long table from column statistics.
 * The user confirms or corrects the guess before anything is reshaped.
 */
export function guessLongFormatRoles(
  columns: readonly LongFormatColumnInput[],
  rowCount: number
): LongFormatGuess {
  const roles: Record<string, LongFormatColumnRole> = {};
  const pending: LongFormatColumnInput[] = [];

  for (const column of columns) {
    if (column.distinct <= 1) {
      roles[column.name] = 'constant';
    } else if (nameIn(column.name, ATTRIBUTE_NAMES)) {
      roles[column.name] = 'attribute';
    } else {
      pending.push(column);
    }
  }

  const value =
    pending.find((c) => nameIn(c.name, VALUE_NAMES)) ??
    pending.filter((c) => c.numeric).sort((a, b) => b.distinct - a.distinct)[0];
  if (value) roles[value.name] = 'value';

  const candidates = pending.filter((c) => c !== value);
  const entity =
    candidates.find((c) => nameIn(c.name, ENTITY_NAMES)) ??
    candidates
      .filter((c) => !c.numeric)
      .sort((a, b) => b.distinct - a.distinct)[0];
  if (entity) roles[entity.name] = 'entity';

  for (const column of candidates) {
    if (column === entity) continue;
    if (nameIn(column.name, LEVEL_NAMES)) {
      roles[column.name] = 'level';
    } else if (
      entity &&
      !column.numeric &&
      column.distinct >= entity.distinct * 0.8 &&
      column.distinct <= entity.distinct * 1.2 &&
      entity.distinct >= MIN_LABELLED_ENTITIES
    ) {
      roles[column.name] = 'entityLabel';
    } else if (column.distinct <= MAX_DIMENSION_MODALITIES) {
      roles[column.name] = 'dimension';
    } else {
      roles[column.name] = 'attribute';
    }
  }

  const dimensionCount = Object.values(roles).filter(
    (role) => role === 'dimension'
  ).length;
  const isLong = Boolean(
    entity &&
    value &&
    dimensionCount > 0 &&
    entity.distinct > 0 &&
    rowCount / entity.distinct >= MIN_ROWS_PER_ENTITY
  );

  return { isLong, roles };
}

export function toLongFormatRoles(
  roles: Record<string, LongFormatColumnRole>
): LongFormatRoles | null {
  const entries = Object.entries(roles);
  const entity = entries.find(([, role]) => role === 'entity')?.[0];
  const value = entries.find(([, role]) => role === 'value')?.[0];
  if (!entity || !value) return null;
  return {
    entity,
    value,
    level: entries.find(([, role]) => role === 'level')?.[0] ?? null,
    dimensions: entries
      .filter(([, role]) => role === 'dimension')
      .map(([name]) => name)
  };
}

export interface LongFormatMetadataColumns {
  variable: string;
  variableLabel: string;
  modality: string;
  modalityLabel: string;
  level: string | null;
}

/**
 * Recognises a SDMX labels file, such as the `_metadata.csv` INSEE Melodi
 * ships next to its data: one row per (variable, modality) with their labels.
 */
export function detectMetadataColumns(
  columnNames: readonly string[]
): LongFormatMetadataColumns | null {
  const find = (name: string) =>
    columnNames.find((column) => column.trim().toUpperCase() === name);
  const variable = find('COD_VAR');
  const variableLabel = find('LIB_VAR');
  const modality = find('COD_MOD');
  const modalityLabel = find('LIB_MOD');
  if (!variable || !variableLabel || !modality || !modalityLabel) return null;
  return {
    variable,
    variableLabel,
    modality,
    modalityLabel,
    level: find('GEO_OBJECT') ?? null
  };
}
