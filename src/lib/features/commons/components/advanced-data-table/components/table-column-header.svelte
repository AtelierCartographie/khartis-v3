<script lang="ts">
  import { type AnalysisResult, RefineOperation } from '$lib/features/duckdb';
  import VariableBadge from '$lib/features/commons/components/variable-badge.svelte';
  import {
    VARIABLE_BADGE_STYLES,
    type VariableBadgeType
  } from '$lib/features/commons/types/variable-badge.types';
  import * as m from '$lib/paraglide/messages';
  import {
    formatDataDate,
    formatValue,
    isSingularCount,
    resolveLocale
  } from '$lib/features/commons/utils/format.utils';
  import CaretDown from 'carbon-icons-svelte/lib/CaretDown.svelte';
  import CaretUp from 'carbon-icons-svelte/lib/CaretUp.svelte';
  import OverflowMenuVertical from 'carbon-icons-svelte/lib/OverflowMenuVertical.svelte';
  import WarningAlt from 'carbon-icons-svelte/lib/WarningAlt.svelte';
  import DataTable from 'carbon-icons-svelte/lib/DataTable.svelte';
  import { isTextLikeColumnType } from '$lib/features/commons/utils/html-like-text.utils';
  import { GEOID_SCORE_THRESHOLD } from '../column-type-styles';
  import { isYearColumn } from '$lib/features/commons/utils/semio-detector.utils';
  import { clickOutside } from '$lib/features/commons/utils/click-outside';
  import { KEY } from '$lib/features/commons/constants/dom.constants';
  import type { ColumnInfo, ColumnType } from '../types';
  import Portal from './portal.svelte';
  import TooltipBubble from '$lib/features/commons/components/carbon/tooltip-bubble.svelte';
  import { tick } from 'svelte';

  interface Props {
    column: ColumnInfo;
    analysis?: AnalysisResult;
    /** Analysis of the filtered rows, read by the summary plot. */
    summaryAnalysis?: AnalysisResult;
    sortColumn: string | null;
    sortOrder: 'ASC' | 'DESC' | null;
    showSummaryPlots: boolean;
    isEditMode: boolean;
    isHidden?: boolean;
    /** File the column was joined from, for a column an enrichment added. */
    origin?: string;
    /** Shown instead of the column name, for a column Khartis wrote. */
    displayName?: string;
    onSort: (column: string, order: 'ASC' | 'DESC') => void;
    onRefine: (columnName: string, operation: RefineOperation) => void;
    onRename?: (columnName: string) => void;
    onChangeType?: (columnName: string, newType: ColumnType) => void;
    onHide?: (columnName: string) => void;
    onDelete?: (columnName: string) => void;
  }

  const {
    column,
    analysis,
    summaryAnalysis,
    sortColumn,
    sortOrder,
    showSummaryPlots,
    isEditMode,
    isHidden = false,
    origin,
    displayName,
    onSort,
    onRefine,
    onRename,
    onChangeType,
    onHide,
    onDelete
  }: Props = $props();

  // Summary plots use the app locale, not the browser default.
  const numberLocale = $derived(resolveLocale());
  const isYear = $derived(isYearColumn(analysis));

  const typeOptions: { value: ColumnType; label: string }[] = $derived([
    { value: 'text', label: m.column_type_text() },
    { value: 'number', label: m.column_type_number() },
    { value: 'date', label: m.column_type_date() }
  ]);

  // The refine operations rewrite text: they mean nothing on numbers or dates.
  const canRefine = $derived(isTextLikeColumnType(column.type));

  const refineOptions: { value: RefineOperation; label: string }[] = $derived([
    {
      value: RefineOperation.UPPERCASE,
      label: m.column_refine_uppercase()
    },
    {
      value: RefineOperation.LOWERCASE,
      label: m.column_refine_lowercase()
    },
    { value: RefineOperation.TRIM, label: m.column_refine_trim() },
    {
      value: RefineOperation.TRIM_ALL,
      label: m.column_refine_trim_all()
    }
  ]);

  let activeSubmenu = $state<'type' | 'refine' | null>(null);
  let typeSubmenuTriggerRef = $state<HTMLElement | null>(null);
  let refineSubmenuTriggerRef = $state<HTMLElement | null>(null);
  let submenuPosition = $state({ top: 0, left: 0 });

  interface NumericBin {
    bin: number | null;
    count: number;
  }
  interface CategoryItem {
    category: string | null;
    count: number;
    percent: number;
    /** Set on the bar that groups the least frequent categories. */
    otherCategories: number | null;
  }
  interface HistogramLike {
    toArray(): unknown[];
    numRows: number;
  }
  function isHistogramLike(value: unknown): value is HistogramLike {
    return (
      typeof value === 'object' &&
      value !== null &&
      typeof (value as HistogramLike).toArray === 'function'
    );
  }

  // Normalize DuckDB BIGINT counts before numeric arithmetic.
  function toNum(value: unknown): number {
    return typeof value === 'bigint' ? Number(value) : (value as number);
  }

  type HistogramData =
    | {
        kind: 'categorical';
        items: CategoryItem[];
        isAllUnique: boolean;
        uniques: number;
      }
    | {
        kind: 'numeric';
        bins: NumericBin[];
        maxCount: number;
        nullCount: number;
        min: number | Date | undefined;
        max: number | Date | undefined;
        isDate: boolean;
      }
    | {
        kind: 'geographic';
        uniques: number;
        nulls: number;
        duplicates: number;
      };

  const isGeoid = $derived(
    analysis?.semioType === 'geoid' &&
      (analysis?.semioScore ?? 0) >= GEOID_SCORE_THRESHOLD
  );

  const plotAnalysis = $derived(summaryAnalysis ?? analysis);

  const histogramData: HistogramData | null = $derived.by(() => {
    const summary = plotAnalysis;
    if (!showSummaryPlots || !summary) return null;

    if (isGeoid) {
      return {
        kind: 'geographic' as const,
        uniques: toNum(summary.uniques ?? 0),
        nulls: toNum(summary.nulls ?? 0),
        duplicates: toNum(summary.duplicates ?? 0)
      };
    }

    if (!summary.histogram || !isHistogramLike(summary.histogram)) return null;

    const typeSimple = summary.type_simple;

    if (typeSimple === 'string') {
      const items = (
        summary.histogram.toArray() as Array<
          Omit<CategoryItem, 'otherCategories'> & { other_categories?: unknown }
        >
      ).map((item) => ({
        category: item.category,
        count: toNum(item.count),
        percent: item.percent,
        otherCategories:
          item.other_categories == null ? null : toNum(item.other_categories)
      }));
      const isAllUnique = items.length === 1 && items[0]?.category === 'unique';
      return {
        kind: 'categorical' as const,
        items,
        isAllUnique,
        uniques: toNum(summary.uniques ?? 0)
      };
    }

    if (typeSimple === 'numeric' || typeSimple === 'date') {
      const allBins = summary.histogram.toArray() as NumericBin[];
      const nullBin = allBins.find((b) => b.bin === null);
      const bins = allBins
        .filter((b) => b.bin !== null)
        .map((b) => ({ bin: b.bin, count: toNum(b.count) }));
      const nullCount = toNum(nullBin?.count ?? summary.nulls ?? 0);
      // Include nulls in the histogram domain so bar heights stay comparable.
      const maxCount = Math.max(...bins.map((b) => b.count), nullCount, 1);
      return {
        kind: 'numeric' as const,
        bins,
        maxCount,
        nullCount,
        min: summary.min as number | Date | undefined,
        max: summary.max as number | Date | undefined,
        isDate: typeSimple === 'date'
      };
    }

    return null;
  });

  const badgeType: VariableBadgeType = $derived.by(() => {
    const isGeoid =
      analysis?.semioType === 'geoid' &&
      (analysis?.semioScore ?? 0) >= GEOID_SCORE_THRESHOLD;
    if (isGeoid) return 'geo-ref';

    const typeSimple = analysis?.type_simple;
    if (typeSimple === 'numeric') return 'numeric';
    if (typeSimple === 'boolean') return 'boolean';
    if (typeSimple === 'date') return 'date';
    return 'string';
  });

  // The header tooltip names the column in full and sums its type up.
  const valueType = $derived.by((): VariableBadgeType => {
    const typeSimple = analysis?.type_simple;
    if (typeSimple === 'numeric') return 'numeric';
    if (typeSimple === 'date') return 'date';
    if (typeSimple === 'boolean') return 'boolean';
    return 'string';
  });
  const valueTypeLabel = $derived(
    valueType === 'numeric'
      ? m.column_type_number()
      : valueType === 'date'
        ? m.column_type_date()
        : valueType === 'boolean'
          ? m.column_type_boolean()
          : m.column_type_text()
  );
  const valueTypeStyle = $derived(VARIABLE_BADGE_STYLES[valueType]);

  const typeTooltipMessage = $derived.by(() => {
    const typeSimple = analysis?.type_simple;
    if (typeSimple === 'numeric') return m.column_type_numeric_tooltip();
    if (typeSimple === 'boolean') return m.column_type_boolean();
    if (typeSimple === 'date') return m.column_type_date_tooltip();
    if (typeSimple === 'string') return m.column_type_text_tooltip();
    return m.column_type_text_tooltip();
  });

  interface ColumnWarning {
    type: 'nulls' | 'duplicates' | 'low_uniques';
    message: string;
    severity: 'warning' | 'info';
  }

  const columnWarnings = $derived.by((): ColumnWarning[] => {
    if (!analysis) return [];
    const warnings: ColumnWarning[] = [];

    const shareNulls = analysis.share_nulls as number | undefined;
    const nulls = analysis.nulls as number | undefined;

    if (shareNulls !== undefined && shareNulls > 0.5) {
      warnings.push({
        type: 'nulls',
        message: m.column_warning_nulls_detailed({
          percent: Math.round(shareNulls * 100),
          count: formatValue(nulls ?? 0)
        }),
        severity: 'warning'
      });
    }

    return warnings;
  });

  let menuOpen = $state(false);
  let menuButton = $state<HTMLButtonElement | null>(null);
  let menuElement = $state<HTMLElement | null>(null);
  let typeSubmenuElement = $state<HTMLElement | null>(null);
  let refineSubmenuElement = $state<HTMLElement | null>(null);
  let menuPosition = $state({ top: 0, left: 0 });

  type ColumnSubmenu = 'type' | 'refine';
  const COLUMN_MENU_FOCUSABLE_SELECTOR = 'button:not([disabled])';

  let warningTooltipOpen = $state(false);
  let warningBadgeRef = $state<HTMLElement | null>(null);
  let warningTooltipPosition = $state({ top: 0, left: 0 });

  let originTooltipOpen = $state(false);
  let originBadgeRef = $state<HTMLElement | null>(null);

  let typeTooltipOpen = $state(false);
  let pillRef = $state<HTMLButtonElement | undefined>(undefined);
  let typeTooltipPosition = $state({ top: 0, left: 0 });

  type TooltipPosition = { top: number; left: number };
  type TooltipController = {
    isOpen: () => boolean;
    setOpen: (open: boolean) => void;
    setPosition: (position: TooltipPosition) => void;
    getAnchor: () => HTMLElement | null | undefined;
  };

  function getTooltipPosition(anchor: HTMLElement): TooltipPosition {
    const rect = anchor.getBoundingClientRect();
    return {
      top: rect.bottom + 4,
      left: rect.left + rect.width / 2
    };
  }

  function showTooltip(tooltip: TooltipController): void {
    const anchor = tooltip.getAnchor();
    if (anchor) {
      tooltip.setPosition(getTooltipPosition(anchor));
    }
    tooltip.setOpen(true);
  }

  function hideTooltip(tooltip: TooltipController): void {
    tooltip.setOpen(false);
  }

  function toggleTooltip(tooltip: TooltipController): void {
    if (tooltip.isOpen()) {
      hideTooltip(tooltip);
    } else {
      showTooltip(tooltip);
    }
  }

  const warningTooltip = {
    isOpen: () => warningTooltipOpen,
    setOpen: (open) => {
      warningTooltipOpen = open;
    },
    setPosition: (position) => {
      warningTooltipPosition = position;
    },
    getAnchor: () => warningBadgeRef
  } satisfies TooltipController;

  const typeTooltip = {
    isOpen: () => typeTooltipOpen,
    setOpen: (open) => {
      typeTooltipOpen = open;
    },
    setPosition: (position) => {
      typeTooltipPosition = position;
    },
    getAnchor: () => pillRef
  } satisfies TooltipController;

  // `unique` is the categorical SQL sentinel for values occurring once.
  function catColor(item: CategoryItem): string {
    const { category } = item;
    if (item.otherCategories !== null) return '#6f6f6f';
    if (category === null) return '#ff832b';
    if (category === 'unique') return '#005d5d';
    return '#9f1853';
  }

  function uniqueValuesLabel(count: number): string {
    return (
      isSingularCount(count)
        ? m.summary_plot_unique_values_one
        : m.summary_plot_unique_values
    )({ count: formatValue(count) });
  }

  function otherCategoriesLabel(count: number): string {
    return m.summary_plot_other_categories({ count: formatValue(count) });
  }

  function catLabel(item: CategoryItem): string {
    if (item.otherCategories !== null) {
      return otherCategoriesLabel(item.otherCategories);
    }
    if (item.category === null) return '⌀';
    if (item.category === 'unique') return uniqueValuesLabel(item.count);
    return item.category;
  }

  function catTooltipText(item: CategoryItem): string {
    if (item.category === 'unique') return uniqueValuesLabel(item.count);
    const name =
      item.otherCategories !== null
        ? otherCategoriesLabel(item.otherCategories)
        : (item.category ?? m.column_null_label());
    return `${item.count.toLocaleString(numberLocale)} – ${name}`;
  }

  let catTooltipOpen = $state(false);
  let catTooltipContent = $state('');
  let catTooltipPosition = $state({ top: 0, left: 0 });
  let catTooltipAnchor: HTMLElement | null = null;

  const catTooltip = {
    isOpen: () => catTooltipOpen,
    setOpen: (open) => {
      catTooltipOpen = open;
    },
    setPosition: (position) => {
      catTooltipPosition = position;
    },
    getAnchor: () => catTooltipAnchor
  } satisfies TooltipController;

  function showCatTooltip(event: MouseEvent, content: string) {
    catTooltipAnchor = event.currentTarget as HTMLElement;
    catTooltipContent = content;
    showTooltip(catTooltip);
  }

  function getMenuItems(container: HTMLElement | null): HTMLElement[] {
    if (!container) return [];

    return Array.from(
      container.querySelectorAll<HTMLElement>(COLUMN_MENU_FOCUSABLE_SELECTOR)
    ).filter((element) => element.getClientRects().length > 0);
  }

  function moveMenuFocus(container: HTMLElement | null, direction: 1 | -1) {
    const items = getMenuItems(container);
    if (items.length === 0) return;

    const currentIndex = items.indexOf(document.activeElement as HTMLElement);
    const nextIndex =
      currentIndex === -1
        ? direction === 1
          ? 0
          : items.length - 1
        : (currentIndex + direction + items.length) % items.length;

    items[nextIndex]?.focus();
  }

  async function focusFirstMenuItem(getContainer: () => HTMLElement | null) {
    await tick();
    getMenuItems(getContainer())[0]?.focus();
  }

  async function focusMenuButton() {
    await tick();
    menuButton?.focus();
  }

  function getSubmenuElement(submenu: ColumnSubmenu): HTMLElement | null {
    return submenu === 'type' ? typeSubmenuElement : refineSubmenuElement;
  }

  function getSubmenuTrigger(submenu: ColumnSubmenu): HTMLElement | null {
    return submenu === 'type' ? typeSubmenuTriggerRef : refineSubmenuTriggerRef;
  }

  function focusSubmenuTrigger(submenu: ColumnSubmenu) {
    getSubmenuTrigger(submenu)?.focus();
  }

  function toggleMenu() {
    if (menuOpen) {
      closeMenu();
    } else {
      if (menuButton) {
        const rect = menuButton.getBoundingClientRect();
        menuPosition = {
          top: rect.bottom + 2,
          left: rect.right
        };
      }
      menuOpen = true;
      void focusFirstMenuItem(() => menuElement);
    }
  }

  function closeMenu(restoreFocus = false) {
    menuOpen = false;
    activeSubmenu = null;
    if (restoreFocus) {
      void focusMenuButton();
    }
  }

  // Hovering or focusing any other item of the menu closes the open submenu.
  function closeSubmenuOutside(target: EventTarget | null) {
    if (!activeSubmenu || !(target instanceof Element)) return;
    const item = target.closest('.menu-item');
    if (!item || item === getSubmenuTrigger(activeSubmenu)) return;
    activeSubmenu = null;
  }

  function fitSubmenuInViewport(
    trigger: HTMLElement | null,
    submenuElement: HTMLElement | null
  ) {
    if (!trigger || !submenuElement) return;
    const rect = trigger.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = submenuElement;
    const overflowsRight = rect.right + width > window.innerWidth;
    submenuPosition = {
      top: Math.max(0, Math.min(rect.top, window.innerHeight - height)),
      left: overflowsRight ? Math.max(0, rect.left - width) : rect.right
    };
  }

  async function openSubmenu(
    submenu: ColumnSubmenu,
    trigger: HTMLElement | null,
    options: { focusFirst?: boolean } = {}
  ) {
    if (trigger) {
      const rect = trigger.getBoundingClientRect();
      submenuPosition = { top: rect.top, left: rect.right };
    }

    activeSubmenu = submenu;
    await tick();
    fitSubmenuInViewport(trigger, getSubmenuElement(submenu));

    if (options.focusFirst) {
      await focusFirstMenuItem(() => getSubmenuElement(submenu));
    }
  }

  function handleMenuKeydown(event: KeyboardEvent) {
    if (event.key === KEY.ESCAPE) {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }

    if (event.key === KEY.ARROW_DOWN) {
      event.preventDefault();
      moveMenuFocus(menuElement, 1);
      return;
    }

    if (event.key === KEY.ARROW_UP) {
      event.preventDefault();
      moveMenuFocus(menuElement, -1);
      return;
    }

    if (event.key === KEY.HOME) {
      event.preventDefault();
      getMenuItems(menuElement)[0]?.focus();
      return;
    }

    if (event.key === KEY.END) {
      event.preventDefault();
      getMenuItems(menuElement).at(-1)?.focus();
    }
  }

  function handleSubmenuTriggerKeydown(
    event: KeyboardEvent,
    submenu: ColumnSubmenu,
    trigger: HTMLElement | null
  ) {
    if (
      event.key !== KEY.ARROW_RIGHT &&
      event.key !== KEY.ENTER &&
      event.key !== KEY.SPACE
    ) {
      return;
    }

    event.preventDefault();
    void openSubmenu(submenu, trigger, { focusFirst: true });
  }

  function handleSubmenuKeydown(event: KeyboardEvent, submenu: ColumnSubmenu) {
    if (event.key === KEY.ESCAPE) {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }

    if (event.key === KEY.ARROW_LEFT) {
      event.preventDefault();
      activeSubmenu = null;
      void tick().then(() => focusSubmenuTrigger(submenu));
      return;
    }

    if (event.key === KEY.ARROW_DOWN) {
      event.preventDefault();
      moveMenuFocus(getSubmenuElement(submenu), 1);
      return;
    }

    if (event.key === KEY.ARROW_UP) {
      event.preventDefault();
      moveMenuFocus(getSubmenuElement(submenu), -1);
      return;
    }

    if (event.key === KEY.HOME) {
      event.preventDefault();
      getMenuItems(getSubmenuElement(submenu))[0]?.focus();
      return;
    }

    if (event.key === KEY.END) {
      event.preventDefault();
      getMenuItems(getSubmenuElement(submenu)).at(-1)?.focus();
    }
  }

  function handleMenuOutsideClick(event: CustomEvent) {
    const target = event.detail?.originalEvent?.target as Node | undefined;
    if (target && menuButton?.contains(target)) return;
    closeMenu();
  }

  function handleMenuAction(action: () => void) {
    action();
    closeMenu();
  }
</script>

<th scope="col">
  <div class="col-header">
    <div class="col-title-row">
      <VariableBadge
        label={displayName ?? column.name}
        type={badgeType}
        bind:element={pillRef}
        onmouseenter={() => showTooltip(typeTooltip)}
        onmouseleave={() => hideTooltip(typeTooltip)}
        onfocus={() => showTooltip(typeTooltip)}
        onblur={() => hideTooltip(typeTooltip)}
        ariaLabel={m.column_type_badge_label({
          column: displayName ?? column.name,
          type: typeTooltipMessage
        })}
      />
      {#if typeTooltipOpen}
        <Portal>
          <div
            class="simple-tooltip"
            style="top: {typeTooltipPosition.top}px; left: {typeTooltipPosition.left}px;"
            role="tooltip"
          >
            <div class="simple-tooltip-arrow"></div>
            <span class="tooltip-column-name">
              {displayName ?? column.name}
            </span>
            <span
              class="tooltip-column-type"
              style:color={valueTypeStyle.color}
              style:background-color={valueTypeStyle.bgColor}
              style:border-color={valueTypeStyle.borderColor}
            >
              {valueTypeLabel}
            </span>
          </div>
        </Portal>
      {/if}

      {#if origin}
        <button
          type="button"
          class="origin-badge"
          bind:this={originBadgeRef}
          onclick={() => (originTooltipOpen = !originTooltipOpen)}
          onmouseenter={() => (originTooltipOpen = true)}
          onmouseleave={() => (originTooltipOpen = false)}
          onfocus={() => (originTooltipOpen = true)}
          onblur={() => (originTooltipOpen = false)}
          aria-label={m.column_origin_label({ file: origin })}
        >
          <DataTable size={16} />
        </button>
        {#if originTooltipOpen}
          <TooltipBubble
            text={m.column_origin_label({ file: origin })}
            trigger={originBadgeRef}
          />
        {/if}
      {/if}

      {#if columnWarnings.length > 0}
        <button
          type="button"
          class="warning-badge"
          bind:this={warningBadgeRef}
          onclick={() => toggleTooltip(warningTooltip)}
          onmouseenter={() => showTooltip(warningTooltip)}
          onmouseleave={() => hideTooltip(warningTooltip)}
          onfocus={() => showTooltip(warningTooltip)}
          onblur={() => hideTooltip(warningTooltip)}
          aria-label={m.column_warning_label()}
          aria-describedby="warning-tooltip-{column.name}"
        >
          <WarningAlt size={16} />
        </button>
        {#if warningTooltipOpen}
          <Portal>
            <div
              id="warning-tooltip-{column.name}"
              class="warning-tooltip"
              style="top: {warningTooltipPosition.top}px; left: {warningTooltipPosition.left}px;"
              role="tooltip"
            >
              <div class="warning-tooltip-arrow"></div>
              {#each columnWarnings as warning, i (i)}
                <div class="warning-tooltip-item">
                  <WarningAlt size={16} />
                  <span>{warning.message}</span>
                </div>
              {/each}
            </div>
          </Portal>
        {/if}
      {/if}

      {#if isEditMode}
        <div class="col-actions" class:menu-open={menuOpen}>
          <button
            type="button"
            class="menu-trigger"
            bind:this={menuButton}
            onclick={toggleMenu}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label={m.column_menu_options({ column: column.name })}
          >
            <OverflowMenuVertical size={16} />
          </button>
          {#if menuOpen}
            <Portal>
              <div
                class="dropdown-menu"
                bind:this={menuElement}
                style="top: {menuPosition.top}px; left: {menuPosition.left}px;"
                role="menu"
                aria-label={m.column_menu_options({ column: column.name })}
                tabindex="-1"
                use:clickOutside={{
                  enabled: menuOpen,
                  excludeSelectors: ['#khartis-color-picker-dropdown']
                }}
                onoutsideclick={handleMenuOutsideClick}
                onkeydown={handleMenuKeydown}
                onmouseover={(event: MouseEvent) =>
                  closeSubmenuOutside(event.target)}
                onfocusin={(event: FocusEvent) =>
                  closeSubmenuOutside(event.target)}
              >
                {#if onChangeType}
                  <button
                    type="button"
                    class="menu-item submenu-trigger"
                    role="menuitem"
                    aria-haspopup="menu"
                    aria-expanded={activeSubmenu === 'type'}
                    bind:this={typeSubmenuTriggerRef}
                    onclick={() =>
                      void openSubmenu('type', typeSubmenuTriggerRef, {
                        focusFirst: true
                      })}
                    onkeydown={(event: KeyboardEvent) =>
                      handleSubmenuTriggerKeydown(
                        event,
                        'type',
                        typeSubmenuTriggerRef
                      )}
                    onmouseenter={() =>
                      void openSubmenu('type', typeSubmenuTriggerRef)}
                  >
                    {m.column_type_change()}
                    <span class="submenu-arrow">&#9654;</span>
                  </button>
                {/if}

                {#if canRefine}
                  <button
                    type="button"
                    class="menu-item submenu-trigger"
                    role="menuitem"
                    aria-haspopup="menu"
                    aria-expanded={activeSubmenu === 'refine'}
                    bind:this={refineSubmenuTriggerRef}
                    onclick={() =>
                      void openSubmenu('refine', refineSubmenuTriggerRef, {
                        focusFirst: true
                      })}
                    onkeydown={(event: KeyboardEvent) =>
                      handleSubmenuTriggerKeydown(
                        event,
                        'refine',
                        refineSubmenuTriggerRef
                      )}
                    onmouseenter={() =>
                      void openSubmenu('refine', refineSubmenuTriggerRef)}
                  >
                    {m.column_refine_label()}
                    <span class="submenu-arrow">&#9654;</span>
                  </button>
                {/if}

                <div class="menu-divider"></div>

                {#if onRename}
                  <button
                    type="button"
                    class="menu-item"
                    role="menuitem"
                    onclick={() =>
                      handleMenuAction(() => onRename(column.name))}
                  >
                    {m.column_rename_action()}
                  </button>
                {/if}

                {#if onHide}
                  <button
                    type="button"
                    class="menu-item"
                    role="menuitem"
                    onclick={() => handleMenuAction(() => onHide(column.name))}
                  >
                    {isHidden ? m.column_show() : m.column_hide()}
                  </button>
                {/if}

                <div class="menu-divider"></div>

                {#if onDelete}
                  <button
                    type="button"
                    class="menu-item menu-item-danger"
                    role="menuitem"
                    onclick={() =>
                      handleMenuAction(() => onDelete(column.name))}
                  >
                    {m.column_delete_action()}
                  </button>
                {/if}
              </div>
            </Portal>
          {/if}
          {#if activeSubmenu === 'type' && onChangeType}
            <Portal>
              <div
                class="dropdown-menu submenu-portal"
                bind:this={typeSubmenuElement}
                style="top: {submenuPosition.top}px; left: {submenuPosition.left}px;"
                role="menu"
                aria-label={m.column_type_change()}
                tabindex="-1"
                onmouseenter={() => (activeSubmenu = 'type')}
                onmouseleave={() => (activeSubmenu = null)}
                onkeydown={(event: KeyboardEvent) =>
                  handleSubmenuKeydown(event, 'type')}
              >
                {#each typeOptions as option (option.value)}
                  <button
                    type="button"
                    class="menu-item"
                    role="menuitem"
                    onclick={() =>
                      handleMenuAction(() =>
                        onChangeType(column.name, option.value)
                      )}
                  >
                    {option.label}
                  </button>
                {/each}
              </div>
            </Portal>
          {/if}
          {#if activeSubmenu === 'refine' && canRefine}
            <Portal>
              <div
                class="dropdown-menu submenu-portal"
                bind:this={refineSubmenuElement}
                style="top: {submenuPosition.top}px; left: {submenuPosition.left}px;"
                role="menu"
                aria-label={m.column_refine_label()}
                tabindex="-1"
                onmouseenter={() => (activeSubmenu = 'refine')}
                onmouseleave={() => (activeSubmenu = null)}
                onkeydown={(event: KeyboardEvent) =>
                  handleSubmenuKeydown(event, 'refine')}
              >
                {#each refineOptions as option (option.value)}
                  <button
                    type="button"
                    class="menu-item"
                    role="menuitem"
                    onclick={() =>
                      handleMenuAction(() =>
                        onRefine(column.name, option.value)
                      )}
                  >
                    {option.label}
                  </button>
                {/each}
              </div>
            </Portal>
          {/if}
        </div>
      {/if}
    </div>
    <div class="sort-row">
      <button
        type="button"
        class="sort-btn"
        class:active={sortColumn === column.name && sortOrder === 'ASC'}
        onclick={() => onSort(column.name, 'ASC')}
        title={m.column_sort_asc()}
        aria-label={`${m.column_sort_asc()} : ${column.name}`}
      >
        <CaretUp size={16} />
      </button>
      <button
        type="button"
        class="sort-btn"
        class:active={sortColumn === column.name && sortOrder === 'DESC'}
        onclick={() => onSort(column.name, 'DESC')}
        title={m.column_sort_desc()}
        aria-label={`${m.column_sort_desc()} : ${column.name}`}
      >
        <CaretDown size={16} />
      </button>
    </div>
    {#if showSummaryPlots && analysis}
      <div class="summary-plot-wrapper">
        <div class="summary-plot">
          {#if histogramData?.kind === 'geographic'}
            {#if histogramData.nulls > 0 || histogramData.duplicates > 0}
              <div class="hist-warnings">
                {#if histogramData.nulls > 0}
                  <div class="hist-warning-line">
                    <span class="hist-warning-icon">
                      <WarningAlt size={16} />
                    </span>
                    <span>
                      {(isSingularCount(histogramData.nulls)
                        ? m.column_warning_nulls_one
                        : m.column_warning_nulls)({
                        count: formatValue(histogramData.nulls)
                      })}
                    </span>
                  </div>
                {/if}
                {#if histogramData.duplicates > 0}
                  <div class="hist-warning-line hist-warning-line-plain">
                    <span>
                      {(isSingularCount(histogramData.duplicates)
                        ? m.column_warning_duplicates_one
                        : m.column_warning_duplicates)({
                        count: formatValue(histogramData.duplicates)
                      })}
                    </span>
                  </div>
                {/if}
              </div>
            {:else}
              <div class="hist-unique-area">
                <div class="hist-unique-bar">
                  <span class="hist-unique-text">
                    {uniqueValuesLabel(histogramData.uniques)}
                  </span>
                </div>
              </div>
              <div class="hist-spacer"></div>
            {/if}
          {:else if columnWarnings.length > 0 && (!histogramData || (histogramData.kind === 'categorical' && histogramData.isAllUnique))}
            <div class="hist-warnings">
              {#each columnWarnings as warning, index (warning.message + index)}
                <div class="hist-warning-line">
                  <span class="hist-warning-icon">
                    <WarningAlt size={16} />
                  </span>
                  <span>{warning.message}</span>
                </div>
              {/each}
            </div>
          {:else if histogramData?.kind === 'categorical'}
            {#if histogramData.isAllUnique}
              <div class="hist-unique-area">
                <div class="hist-unique-bar">
                  <span class="hist-unique-text">
                    {uniqueValuesLabel(histogramData.uniques)}
                  </span>
                </div>
              </div>
              <div class="hist-spacer"></div>
            {:else}
              <div class="hist-cat-bars">
                {#each histogramData.items as item, i (item.otherCategories !== null ? `other-${i}` : (item.category ?? `null-${i}`))}
                  <div
                    class="hist-cat-bar"
                    class:first={i === 0}
                    class:last={i === histogramData.items.length - 1}
                    style="flex-grow: {item.count}; background-color: {catColor(
                      item
                    )};"
                    role="img"
                    aria-label={catTooltipText(item)}
                    onmouseenter={(e: MouseEvent) =>
                      showCatTooltip(e, catTooltipText(item))}
                    onmouseleave={() => hideTooltip(catTooltip)}
                  >
                    <span class="hist-cat-label">{catLabel(item)}</span>
                  </div>
                {/each}
              </div>
              <div class="hist-footer">
                {(isSingularCount(histogramData.uniques)
                  ? m.summary_plot_categories_one
                  : m.summary_plot_categories)({
                  count: formatValue(histogramData.uniques)
                })}
              </div>
            {/if}
          {:else if histogramData?.kind === 'numeric'}
            <div class="hist-num-area">
              <div class="hist-num-bars">
                {#each histogramData.bins as bin ((bin.bin as unknown) instanceof Date ? (bin.bin as unknown as Date).getTime() : bin.bin)}
                  <div
                    class="hist-num-bar"
                    style="height: {(bin.count / histogramData.maxCount) *
                      100}%"
                    title={bin.count?.toLocaleString(numberLocale)}
                  ></div>
                {/each}
              </div>
              {#if histogramData.nullCount > 0}
                <div class="hist-null-section">
                  <div
                    class="hist-null-bar"
                    style="height: {(histogramData.nullCount /
                      histogramData.maxCount) *
                      100}%"
                    title="{histogramData.nullCount.toLocaleString(
                      numberLocale
                    )} {m.column_null_label()}"
                  ></div>
                </div>
              {/if}
            </div>
            <div class="hist-num-footer">
              <div class="hist-num-labels">
                <span class="hist-num-label">
                  {histogramData.isDate
                    ? histogramData.min
                      ? formatDataDate(histogramData.min as Date, numberLocale)
                      : ''
                    : ((histogramData.min as number)?.toLocaleString(
                        numberLocale,
                        { useGrouping: !isYear }
                      ) ?? '')}
                </span>
                <span class="hist-num-label">
                  {histogramData.isDate
                    ? histogramData.max
                      ? formatDataDate(histogramData.max as Date, numberLocale)
                      : ''
                    : ((histogramData.max as number)?.toLocaleString(
                        numberLocale,
                        { useGrouping: !isYear }
                      ) ?? '')}
                </span>
              </div>
              {#if histogramData.nullCount > 0}
                <span class="hist-null-footer-label">⌀</span>
              {/if}
            </div>
          {:else}
            <div class="hist-empty">
              {(isSingularCount(toNum(plotAnalysis?.uniques ?? 0))
                ? m.column_unique_count_one
                : m.column_unique_count)({
                count: formatValue(toNum(plotAnalysis?.uniques ?? 0))
              })}
            </div>
          {/if}
        </div>
      </div>
    {/if}
  </div>
  {#if catTooltipOpen}
    <Portal>
      <div
        class="simple-tooltip cat-tooltip"
        style="top: {catTooltipPosition.top}px; left: {catTooltipPosition.left}px;"
        role="tooltip"
      >
        <div class="simple-tooltip-arrow"></div>
        {catTooltipContent}
      </div>
    </Portal>
  {/if}
</th>

<style>
  th {
    text-align: left;
    vertical-align: top;
    padding: 7px 8px 0;
    border-bottom: 1px solid var(--cds-border-subtle-01, #c6c6c6);
    min-width: 128px;
    background-color: var(--khartis-data-table-header-background);
  }

  th:hover {
    background-color: var(--khartis-data-table-header-hover-background);
  }

  .col-header {
    display: flex;
    flex-direction: column;
    gap: 0;
  }

  /* As tall as the column menu, so a column without one (the joined entity)
     keeps its badge on the same line as the others. */
  .col-title-row {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    min-height: var(--kh-size-xs);
  }

  .col-title-row :global(.variable-badge) {
    min-width: 0;
    flex: 1 1 auto;
  }

  .col-actions {
    display: flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
    margin-left: auto;
    opacity: 0;
    transition: opacity 0.1s ease;
  }

  th:hover .col-actions,
  .col-actions.menu-open {
    opacity: 1;
  }

  .menu-trigger {
    display: flex;
    align-items: center;
    justify-content: center;
    width: var(--kh-size-xs);
    height: var(--kh-size-xs);
    padding: 0;
    border: none;
    background: transparent;
    color: var(--cds-text-secondary, #525252);
    cursor: pointer;
    border-radius: 2px;
  }

  .menu-trigger:hover {
    background-color: var(--cds-layer-hover-01);
    color: var(--cds-text-primary, #161616);
  }

  .menu-trigger:focus-visible,
  :global(.dropdown-menu .menu-item:focus-visible) {
    outline: 2px solid var(--cds-focus, #0f62fe);
    outline-offset: -2px;
  }

  :global(.dropdown-menu) {
    position: fixed;
    transform: translateX(-100%);
    min-width: 180px;
    background-color: var(--cds-layer-01, #f4f4f4);
    border: 1px solid var(--cds-border-subtle-00, #e0e0e0);
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.3);
    z-index: var(--z-notification);
    max-height: 400px;
    overflow-y: auto;
  }

  :global(.dropdown-menu .menu-item) {
    display: block;
    width: 100%;
    padding: 8px 16px;
    border: none;
    background: transparent;
    color: var(--cds-text-primary, #161616);
    font-size: 14px;
    text-align: left;
    cursor: pointer;
  }

  :global(.dropdown-menu .menu-item:hover) {
    background-color: var(--cds-layer-hover-01);
  }

  :global(.dropdown-menu .menu-item:focus-visible) {
    background-color: var(--cds-layer-hover-01);
  }

  :global(.dropdown-menu .menu-item-indent) {
    padding-left: 24px;
  }

  :global(.dropdown-menu .menu-item-danger) {
    color: var(--cds-support-error);
  }

  :global(.dropdown-menu .menu-item-danger:hover) {
    background-color: var(--cds-support-error);
    color: var(--cds-text-on-color, #fff);
  }

  :global(.dropdown-menu .menu-divider) {
    height: 1px;
    background-color: var(--cds-layer-accent-01, #e0e0e0);
    margin: 4px 0;
  }

  :global(.dropdown-menu .menu-label) {
    display: block;
    padding: 8px 16px 4px;
    font-size: 12px;
    color: var(--cds-text-secondary, #525252);
    font-weight: 600;
  }

  :global(.dropdown-menu .menu-item-with-icon) {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  :global(.dropdown-menu .submenu-trigger) {
    position: relative;
    cursor: pointer;
  }

  :global(.dropdown-menu .submenu-arrow) {
    margin-left: auto;
    font-size: 10px;
    color: var(--cds-text-secondary, #525252);
  }

  :global(.submenu-portal) {
    transform: none;
    min-width: 140px;
  }

  .sort-row {
    display: flex;
    justify-content: flex-start;
    align-items: center;
    gap: 0;
    margin-top: 2px;
    margin-bottom: 0;
  }

  .sort-btn {
    border: none;
    background: none;
    padding: 4px;
    margin: 0;
    color: var(--cds-text-placeholder, #8d8d8d);
    cursor: pointer;
    line-height: 0;
    opacity: 0.35;
    transition: all 0.15s;
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: 24px;
    min-height: var(--kh-size-xs);
  }

  .sort-btn:hover {
    opacity: 0.8;
    color: var(--cds-text-primary, #161616);
  }

  .sort-btn.active {
    color: var(--cds-text-inverse, #ffffff);
    background-color: var(--cds-background-brand, #0f62fe);
    border-radius: 999px;
    box-shadow: inset 0 0 0 1px rgba(15, 98, 254, 0.85);
    opacity: 1;
  }

  .sort-btn.active:hover {
    color: var(--cds-text-inverse, #ffffff);
    background-color: var(--cds-button-primary-hover, #0353e9);
  }

  .summary-plot-wrapper {
    margin: 0 -8px;
    padding: 13px 8px 12px;
    background-color: var(--khartis-data-table-header-background);
  }

  .summary-plot {
    height: 38px;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  /* Match histogram footer height so unique-values align to the X-axis. */
  .hist-unique-area {
    flex: 1;
    display: flex;
    min-height: 0;
  }

  .hist-spacer {
    height: 14px;
    flex-shrink: 0;
  }

  .hist-unique-bar {
    flex: 1;
    background-color: #005d5d;
    border-radius: 4px;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 4px 8px;
    min-height: 20px;
  }

  .hist-unique-text {
    color: #ffffff;
    font-family: 'IBM Plex Sans', sans-serif;
    font-size: 12px;
    font-weight: 400;
    letter-spacing: 0.32px;
    line-height: 16px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .hist-cat-bars {
    flex: 1;
    display: flex;
    gap: 1px;
    align-items: stretch;
    padding: 0 2px;
    min-height: 0;
  }

  .hist-cat-bar {
    /* Inline flex-grow makes widths proportional to category counts. */
    flex: 1 1 0;
    display: flex;
    align-items: center;
    overflow: hidden;
    min-width: 1px;
  }

  .hist-cat-bar.first {
    border-radius: 4px 0 0 4px;
  }

  .hist-cat-bar.last {
    border-radius: 0 4px 4px 0;
  }

  .hist-cat-bar.first.last {
    border-radius: 4px;
  }

  .hist-cat-label {
    color: #ffffff;
    font-family: 'IBM Plex Sans', sans-serif;
    font-size: 12px;
    font-weight: 400;
    line-height: 16px;
    letter-spacing: 0.32px;
    white-space: nowrap;
    overflow: hidden;
    /* Keep the label start visible; the full label is available in the tooltip. */
    text-overflow: clip;
    text-align: left;
    padding-left: 4px;
  }

  .hist-footer {
    font-family: 'IBM Plex Sans', sans-serif;
    font-size: 11px;
    color: var(--cds-text-secondary, #525252);
    line-height: 14px;
    letter-spacing: 0.32px;
    flex-shrink: 0;
  }

  .hist-num-area {
    flex: 1;
    display: flex;
    gap: 4px;
    min-height: 0;
  }

  .hist-num-bars {
    flex: 1;
    display: flex;
    align-items: flex-end;
    gap: 1px;
    padding: 0 2px;
    border-bottom: 1px solid var(--cds-border-strong-01, #8d8d8d);
  }

  .hist-num-bar {
    flex: 1 0 0;
    background-color: #6929c4;
    min-width: 0;
    min-height: 1px;
  }

  .hist-null-section {
    display: flex;
    align-items: flex-end;
    width: 12px;
    flex-shrink: 0;
    padding: 0 2px;
    border-bottom: 1px solid var(--cds-border-strong-01, #8d8d8d);
  }

  .hist-null-bar {
    width: 100%;
    background-color: #ff832b;
    min-height: 1px;
  }

  .hist-num-footer {
    display: flex;
    gap: 4px;
    padding-top: 0;
    flex-shrink: 0;
  }

  .hist-num-labels {
    flex: 1;
    display: flex;
    justify-content: space-between;
    min-width: 0;
  }

  .hist-num-label {
    font-family: 'IBM Plex Sans', sans-serif;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    line-height: 14px;
    letter-spacing: 0.32px;
    color: var(--cds-text-secondary, #525252);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .hist-null-footer-label {
    width: 12px;
    text-align: center;
    font-size: 11px;
    line-height: 14px;
    color: #ff832b;
    flex-shrink: 0;
  }

  .hist-warnings {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 2px;
    min-height: 0;
  }

  .hist-warning-line {
    display: flex;
    align-items: center;
    gap: 4px;
    color: #ff832b;
    font-family: 'IBM Plex Sans', sans-serif;
    font-size: 12px;
    line-height: 16px;
    letter-spacing: 0.32px;
    white-space: nowrap;
    overflow: hidden;
  }

  .hist-warning-line-plain {
    gap: 0;
  }

  .hist-warning-icon {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    transform: scale(0.75);
    transform-origin: center;
  }

  .hist-warning-line span {
    color: #ff832b;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .hist-empty {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    font-family: 'IBM Plex Sans', sans-serif;
    font-size: 12px;
    line-height: 16px;
    color: var(--cds-text-secondary, #525252);
  }

  .origin-badge {
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--cds-icon-secondary, #525252);
    cursor: pointer;
    flex-shrink: 0;
    background: none;
    border: none;
    padding: 1px;
    border-radius: 2px;
  }

  .origin-badge:hover,
  .origin-badge:focus-visible {
    color: var(--cds-icon-primary, #161616);
    background-color: var(--cds-layer-hover-01);
  }

  .warning-badge {
    display: flex;
    align-items: center;
    justify-content: center;
    color: #ff832b;
    cursor: pointer;
    flex-shrink: 0;
    background: none;
    border: none;
    padding: 1px;
    border-radius: 2px;
  }

  .warning-badge:hover,
  .warning-badge:focus {
    color: var(--cds-support-error);
    background-color: var(--cds-layer-hover-01);
    outline: none;
  }

  :global(.warning-tooltip) {
    position: fixed;
    transform: translateX(-50%);
    background-color: var(--cds-background, #393939);
    color: var(--cds-background-inverse, #fff);
    padding: 8px 12px;
    border-radius: 4px;
    font-size: 12px;
    z-index: var(--z-popover);
    max-width: 280px;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.25);
  }

  :global(.warning-tooltip-arrow) {
    position: absolute;
    top: -6px;
    left: 50%;
    transform: translateX(-50%);
    width: 0;
    height: 0;
    border-left: 6px solid transparent;
    border-right: 6px solid transparent;
    border-bottom: 6px solid var(--cds-background, #393939);
  }

  :global(.warning-tooltip-item) {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    padding: 4px 0;
    color: #ff832b;
  }

  :global(.warning-tooltip-item span) {
    color: var(--cds-background-inverse, #fff);
    line-height: 1.4;
  }

  :global(.warning-tooltip-item + .warning-tooltip-item) {
    border-top: 1px solid rgba(255, 255, 255, 0.1);
    margin-top: 4px;
  }

  :global(.simple-tooltip) {
    position: fixed;
    transform: translateX(-50%);
    background-color: var(--cds-background, #393939);
    color: var(--cds-background-inverse, #fff);
    padding: 6px 10px;
    border-radius: 4px;
    font-size: 11px;
    z-index: var(--z-popover);
    max-width: 220px;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
    white-space: nowrap;
  }

  :global(.simple-tooltip-arrow) {
    position: absolute;
    top: -5px;
    left: 50%;
    transform: translateX(-50%);
    width: 0;
    height: 0;
    border-left: 5px solid transparent;
    border-right: 5px solid transparent;
    border-bottom: 5px solid var(--cds-background, #393939);
  }

  /* Category names can be long, so this tooltip wraps. */
  :global(.cat-tooltip) {
    white-space: normal;
    max-width: 240px;
    text-align: left;
  }

  .tooltip-column-name {
    display: block;
    overflow-wrap: anywhere;
  }

  .tooltip-column-type {
    display: inline-block;
    margin-top: var(--cds-spacing-02);
    padding: 0 var(--cds-spacing-02);
    border: 1px solid;
    border-radius: 2px;
    font-size: 0.75rem;
    line-height: 1rem;
  }
</style>
