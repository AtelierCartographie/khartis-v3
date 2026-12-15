import { m } from '$lib/paraglide/messages';
import { formatValue, isSingularCount } from './format.utils';

/**
 * `translateWithId` for Carbon ListBox (Dropdown, ComboBox) and NumberInput,
 * whose accessible names otherwise default to English.
 */
export function translateCarbonId(id: string): string {
  switch (id) {
    case 'open':
      return m.a11y_open_menu();
    case 'close':
      return m.a11y_close_menu();
    case 'clearSelection':
      return m.a11y_clear_selection();
    case 'clearAll':
      return m.a11y_clear_all_selections();
    case 'increment':
      return m.a11y_increment_number();
    case 'decrement':
      return m.a11y_decrement_number();
    default:
      return id;
  }
}

/**
 * Texts Carbon's ComboBox shows (`emptyText`) or announces to screen readers,
 * which otherwise default to English. Spread on every ComboBox.
 */
export function getComboBoxTexts(): {
  emptyText: string;
  filterResultsText: (count: number) => string;
  selectionClearedText: string;
} {
  return {
    emptyText: m.search_no_results(),
    filterResultsText: (count) =>
      count === 0
        ? m.search_no_results()
        : (isSingularCount(count)
            ? m.a11y_results_available_one
            : m.a11y_results_available)({ count: formatValue(count) }),
    selectionClearedText: m.a11y_selection_cleared()
  };
}
