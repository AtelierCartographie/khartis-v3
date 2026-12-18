import {
  INTERNAL_COLUMN,
  JOINED_BASEMAP_COLUMNS
} from '$lib/features/commons/constants/data.constants';

/**
 * The columns the geolocation step offers to name the entities, in its
 * order: the position in this list is the step's `linkedVariable`. A column
 * the basemap join wrote is no link to it.
 */
export function listLinkableColumnNames(
  columns: readonly { name: string }[]
): string[] {
  return columns
    .filter(
      (column) =>
        column.name !== INTERNAL_COLUMN.GEOMETRY &&
        column.name !== INTERNAL_COLUMN.ID &&
        !JOINED_BASEMAP_COLUMNS.includes(column.name)
    )
    .map((column) => column.name);
}
