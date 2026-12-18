<script lang="ts">
  import SimpleRadio from './simple-radio.svelte';
  import { Earth } from 'carbon-icons-svelte';
  import { SkeletonPlaceholder } from 'carbon-components-svelte';
  import clsx from 'clsx';
  import type { Snippet } from 'svelte';
  import { KEY } from '../constants/dom.constants';
  import { overflowTitle } from '../utils/overflow-title';

  interface ProjectCardProps {
    title: string;
    subtitle: string;
    thumbnail?: string;
    selected?: boolean;
    disabled?: boolean;
    variant?: 'default' | 'blue' | 'gray';
    onclick?: () => void;
    footer?: Snippet;
    /** Controls of the card (a menu…), kept outside its button. */
    actions?: Snippet;
  }

  let {
    title,
    subtitle,
    thumbnail,
    selected = false,
    disabled = false,
    variant = 'default',
    onclick,
    footer,
    actions
  }: ProjectCardProps = $props();

  let thumbnailLoaded = $state(false);
  let thumbnailFailed = $state(false);

  const showThumbnail = $derived(Boolean(thumbnail) && !thumbnailFailed);

  function handleCardClick() {
    if (!disabled && onclick) {
      onclick();
    }
  }

  function handleKeyDown(event: KeyboardEvent) {
    if ((event.key === KEY.ENTER || event.key === KEY.SPACE) && !disabled) {
      event.preventDefault();
      handleCardClick();
    }
  }

  const isBlueVariant = $derived(variant === 'blue');
  const isGrayVariant = $derived(variant === 'gray');
  const isDefaultVariant = $derived(variant === 'default');

  const cardClasses = $derived(
    clsx('kh-card flex flex-col justify-between', {
      'border-2 border-dark-gray': selected && (disabled || isGrayVariant),
      'border-2 border-blue': selected && !disabled && isBlueVariant,
      'border-2 border-pale-blue': selected && !disabled && isDefaultVariant,
      'border border-medium-gray': !selected && (disabled || isGrayVariant),
      'border border-medium-blue': !selected && !disabled && isBlueVariant,
      'border border-pale-blue': !selected && !disabled && isDefaultVariant,
      'opacity-50': disabled,
      'cursor-pointer': !disabled
    })
  );

  const topSectionClasses = $derived(
    clsx('p-5 centered-flex-col top-section flex-1', {
      'variant-gray': isGrayVariant,
      'color-text-01': disabled || isGrayVariant,
      'color-blue': !disabled && (isBlueVariant || isDefaultVariant)
    })
  );

  const bottomSectionClasses = $derived(
    clsx('p-5 bottom-section', {
      'variant-gray': isGrayVariant,
      'bg-light-gray color-text-01': disabled || isGrayVariant,
      'bg-pale-blue color-dark-blue':
        !disabled && (isBlueVariant || isDefaultVariant)
    })
  );

  const getColorValue = (normalColor: string, disabledColor: string) =>
    disabled ? disabledColor : normalColor;

  const CSS_COLORS = {
    darkGray: 'var(--cds-dark-gray)',
    blue: 'var(--cds-blue)',
    textGray: 'var(--cds-text-gray)',
    darkBlue: 'var(--cds-dark-blue)',
    text01: 'var(--cds-text-primary)',
    white: 'white'
  } as const;

  const iconColor = $derived(
    getColorValue(
      isGrayVariant ? CSS_COLORS.text01 : CSS_COLORS.blue,
      CSS_COLORS.darkGray
    )
  );

  const calendarColor = $derived(
    getColorValue(
      isGrayVariant ? CSS_COLORS.text01 : CSS_COLORS.darkBlue,
      CSS_COLORS.textGray
    )
  );

  const iconHoverColor = CSS_COLORS.white;
  const calendarHoverColor = CSS_COLORS.white;
</script>

<div
  class={cardClasses}
  style="--icon-color: {iconColor}; --calendar-color: {calendarColor}; --icon-hover-color: {iconHoverColor}; --calendar-hover-color: {calendarHoverColor};"
>
  <div class={topSectionClasses} class:has-thumbnail={showThumbnail}>
    {#if showThumbnail}
      {#if !thumbnailLoaded}
        <div class="thumbnail-skeleton">
          <SkeletonPlaceholder style="width: 100%; height: 100%;" />
        </div>
      {/if}
      <img
        class="thumbnail-image"
        class:is-loaded={thumbnailLoaded}
        src={thumbnail}
        alt=""
        loading="lazy"
        decoding="async"
        onload={() => (thumbnailLoaded = true)}
        onerror={() => (thumbnailFailed = true)}
      />
    {:else}
      <Earth
        size={32}
        style="color: var(--icon-color); fill: var(--icon-color);"
      />

      <h4 class="mt-2 preview-ratio">16:9</h4>

      <span class="text-sm preview-subtitle">{subtitle}</span>
    {/if}
  </div>

  <div class={bottomSectionClasses}>
    <div class="flex items-start justify-between">
      <!-- The title is the card's button: its overlay covers the card, and
           the actions stay separate controls above it. -->
      <h6 class="flex-1 pr-2 title-text" use:overflowTitle={title}>
        <span
          class="card-action"
          role="button"
          tabindex={disabled ? -1 : 0}
          aria-disabled={disabled}
          onclick={handleCardClick}
          onkeydown={handleKeyDown}
        >
          {title}
        </span>
      </h6>

      <div class="ml-2 radio-button-wrapper">
        <SimpleRadio
          checked={selected}
          disabled={disabled}
          labelText={title}
          hideLabel
          decorative
        />
      </div>
    </div>

    <div class="mt-3 card-footer">
      <div class="card-footer-content">
        {@render footer?.()}
      </div>
      {#if actions}
        <div class="card-actions">
          {@render actions()}
        </div>
      {/if}
    </div>
  </div>
</div>

<style>
  .kh-card {
    position: relative;
    min-width: 180px;
    width: 180px;
    box-sizing: border-box;
    overflow: hidden;
  }

  .top-section {
    position: relative;
    aspect-ratio: 16 / 9;
    box-sizing: border-box;
    flex: 0 0 auto;
    overflow: hidden;
  }

  .top-section.has-thumbnail {
    padding: 0;
    background: #ffffff;
  }

  .top-section.variant-gray:not(.has-thumbnail),
  .bottom-section.variant-gray {
    background-color: var(--khartis-control-surface-background, #f4f4f4);
    color: var(--cds-text-primary, var(--cds-text-primary, #161616));
  }

  .bottom-section.variant-gray :global(.text-grey) {
    color: var(--cds-text-secondary, #525252);
  }

  .thumbnail-skeleton {
    position: absolute;
    inset: 0;
  }

  .thumbnail-image {
    width: 100%;
    height: 100%;
    object-fit: contain;
    background: #ffffff;
    display: block;
    opacity: 0;
    transition: opacity 0.2s ease-in-out;
  }

  .thumbnail-image.is-loaded {
    opacity: 1;
  }

  /* Two lines kept even for a short title, so that cards share a height. */
  .title-text {
    min-height: 2lh;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    overflow-wrap: break-word;
    min-width: 0;
  }

  .radio-button-wrapper {
    flex-shrink: 0;
  }

  .kh-card:hover:not(.opacity-50) .top-section:not(.has-thumbnail) {
    background-color: var(--cds-medium-blue);
  }

  .kh-card:hover:not(.opacity-50)
    .top-section.variant-gray:not(.has-thumbnail) {
    background-color: var(--cds-layer-hover-01, #e8e8e8);
  }

  .kh-card:hover:not(.opacity-50) .bottom-section {
    background-color: var(--cds-medium-blue);
  }

  .kh-card:hover:not(.opacity-50) .bottom-section.variant-gray {
    background-color: var(--cds-layer-hover-01, #e8e8e8);
  }

  .kh-card:hover:not(.opacity-50) {
    --icon-color: var(--icon-hover-color);
    --calendar-color: var(--calendar-hover-color);
  }

  .kh-card:has(.card-action:focus-visible) {
    outline: 2px solid var(--cds-focus);
    outline-offset: -2px;
  }

  .card-action {
    outline: none;
  }

  .card-action::after {
    content: '';
    position: absolute;
    inset: 0;
  }

  .card-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
  }

  .card-footer-content {
    flex: 1 1 auto;
    min-width: 0;
  }

  .card-actions {
    position: relative;
    z-index: 1;
    flex-shrink: 0;
  }

  .text-sm {
    font-size: 0.875rem;
  }

  .preview-ratio {
    margin-bottom: 0;
    line-height: 1.25rem;
  }

  .preview-subtitle {
    max-width: 100%;
    overflow: hidden;
    text-align: center;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .opacity-50 {
    opacity: 0.5;
  }
</style>
