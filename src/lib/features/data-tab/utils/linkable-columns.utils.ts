import { INTERNAL_COLUMN } from '$lib/features/commons/constants/data.constants';

/**
 * The columns the geolocation step offers to name the entities, in its
 * order: the position in this list is the step's `linkedVariable`.
 */
export function listLinkableColumnNames(
  columns: readonly { name: string }[]
): string[] {
  return columns
    .filter(
      (column) =>
        column.name !== INTERNAL_COLUMN.GEOMETRY &&
        column.name !== INTERNAL_COLUMN.ID
    )
    .map((column) => column.name);
}
