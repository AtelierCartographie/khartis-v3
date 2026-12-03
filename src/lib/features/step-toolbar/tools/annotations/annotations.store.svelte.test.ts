// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from 'vitest';
import { ANNOTATION_ROLE, SHAPE_TYPE } from '$lib/features/commons/constants';
import {
  AnnotationKind,
  DrawingType,
  FormatMode,
  PageModel
} from '$lib/features/commons/constants/ui.constants';
import { TextAlign } from '$lib/features/commons/types/enums';
import { formatActions } from '$lib/features/step-toolbar/tools/format/format.store.svelte';
import { basemapStyleStore } from '$lib/features/commons/stores/basemap-style.store.svelte';
import { BasemapStyle } from '$lib/features/map';
import { setLocale } from '$lib/paraglide/runtime.js';
import {
  annotationsActions,
  getAnnotationsState
} from './annotations.store.svelte';
import { stackBottomRightPageElements } from './annotations-page-layout.utils';
import { isPageElementPlaceholder } from './annotations-placeholders.utils';

describe('annotations store', () => {
  beforeEach(async () => {
    await Promise.resolve(setLocale('fr', { reload: false }));
    formatActions.reset();
    annotationsActions.reset();
  });

  it('credits the tiled basemap provider on the page element the export renders', () => {
    basemapStyleStore.setStyle(BasemapStyle.MONDE_COULEURS);
    annotationsActions.initPageElements({ withPlaceholders: true });

    const credited = getAnnotationsState().items.find(
      (item) => item.role === ANNOTATION_ROLE.BASEMAP_SOURCE
    );
    expect(credited?.content).toContain('OpenStreetMap');

    basemapStyleStore.setStyle(BasemapStyle.BLANK_WHITE);
    annotationsActions.reset();
    annotationsActions.initPageElements({ withPlaceholders: true });

    const blank = getAnnotationsState().items.find(
      (item) => item.role === ANNOTATION_ROLE.BASEMAP_SOURCE
    );
    expect(blank?.content).not.toContain('OpenStreetMap');
  });

  it('preserves manually moved page elements when the layout is redistributed', () => {
    annotationsActions.initPageElements({ withPlaceholders: true });

    const title = getAnnotationsState().items.find(
      (item) => item.role === ANNOTATION_ROLE.TITLE
    );

    expect(title).toBeDefined();
    if (!title) {
      return;
    }

    annotationsActions.moveAnnotation(title.id, { x: 120, y: 168 });
    annotationsActions.redistributePageElements({
      width: 1200,
      height: 900,
      margins: {
        top: 40,
        right: 40,
        bottom: 40,
        left: 40
      }
    });

    const movedTitle = getAnnotationsState().items.find(
      (item) => item.id === title.id
    );

    expect(movedTitle?.position).toEqual({ x: 120, y: 168 });
    expect(movedTitle?.positionMode).toBe('manual');
  });

  it('places the default page elements with more breathing room around the map frame', () => {
    annotationsActions.initPageElements({ withPlaceholders: true });

    const itemsByRole = new Map(
      getAnnotationsState()
        .items.filter((item) => item.role)
        .map((item) => [item.role, item])
    );

    // Snapped on the grid centred on the default page, which starts at 1, 3.
    expect(itemsByRole.get(ANNOTATION_ROLE.TITLE)?.position).toEqual({
      x: 45,
      y: 43
    });
    expect(itemsByRole.get(ANNOTATION_ROLE.SUBTITLE)?.position).toEqual({
      x: 45,
      y: 67
    });
    expect(itemsByRole.get(ANNOTATION_ROLE.SOURCE)?.position).toEqual({
      x: 365,
      y: 479
    });
    expect(itemsByRole.get(ANNOTATION_ROLE.CREDIT)?.position).toEqual({
      x: 365,
      y: 527
    });
    expect(itemsByRole.get(ANNOTATION_ROLE.SOURCE)?.style?.textAlign).toBe(
      TextAlign.Right
    );
    expect(
      itemsByRole.get(ANNOTATION_ROLE.BASEMAP_SOURCE)?.style?.textAlign
    ).toBe(TextAlign.Right);
    expect(itemsByRole.has(ANNOTATION_ROLE.SIGNATURE)).toBe(false);
    expect(itemsByRole.get(ANNOTATION_ROLE.CREDIT)?.style?.textAlign).toBe(
      TextAlign.Right
    );
    expect(itemsByRole.get(ANNOTATION_ROLE.TITLE)?.style?.textAlign).toBe(
      TextAlign.Left
    );
    expect(itemsByRole.get(ANNOTATION_ROLE.SUBTITLE)?.style?.textAlign).toBe(
      TextAlign.Left
    );
  });

  it('brings the page texts of older projects up to date and drops their untouched note', () => {
    const year = new Date().getFullYear();
    annotationsActions.setState({
      items: [
        {
          id: 'credit',
          type: AnnotationKind.TEXT,
          role: ANNOTATION_ROLE.CREDIT,
          content: 'Réalisé avec Khartis',
          position: { x: 572, y: 528 }
        },
        {
          id: 'note',
          type: AnnotationKind.TEXT,
          role: ANNOTATION_ROLE.SIGNATURE,
          content: 'Ajouter une note',
          position: { x: 572, y: 480 }
        },
        {
          id: 'written-note',
          type: AnnotationKind.TEXT,
          role: ANNOTATION_ROLE.SIGNATURE,
          content: 'Atelier de cartographie',
          position: { x: 572, y: 456 },
          positionMode: 'manual'
        }
      ]
    });

    annotationsActions.initPageElements({ withPlaceholders: true });

    const byId = new Map(getAnnotationsState().items.map((i) => [i.id, i]));
    expect(byId.has('note')).toBe(false);
    expect(byId.get('written-note')?.content).toBe('Atelier de cartographie');
    expect(byId.get('credit')?.content).toBe(
      `Ajouter l'auteur·rice, ${year}. Réalisé avec Khartis.`
    );
  });

  it('should not seed the page texts an older project already wrote as free texts', () => {
    annotationsActions.setState({
      items: [
        {
          id: 'title',
          type: AnnotationKind.TEXT,
          content: 'Paris : âge du bâti\ndans le 13e arrondissement',
          position: { x: 32, y: 24 },
          coordinateSpace: 'page',
          style: { fontSize: 14 }
        },
        {
          id: 'source',
          type: AnnotationKind.TEXT,
          content:
            'Sources : Apur, 2025. Fond de carte : Eurostat - GISCO, 2024.',
          position: { x: 32, y: 536 },
          coordinateSpace: 'page',
          style: { fontSize: 8 }
        },
        {
          id: 'credit',
          type: AnnotationKind.TEXT,
          content: 'Réalisation : Atelier de cartographie, 2026.',
          position: { x: 424, y: 556 },
          coordinateSpace: 'page',
          style: { fontSize: 8 }
        },
        {
          id: 'label',
          type: AnnotationKind.TEXT,
          content: 'Océan Atlantique',
          position: { x: 40, y: 300 },
          style: { fontSize: 14 }
        }
      ]
    });

    annotationsActions.initPageElements({ withPlaceholders: true });

    const roles = getAnnotationsState()
      .items.filter((item) => item.role)
      .map((item) => item.role);
    expect(roles).toEqual([]);
  });

  it('should seed only the page texts an older project did not write', () => {
    annotationsActions.setState({
      items: [
        {
          id: 'source',
          type: AnnotationKind.TEXT,
          content: 'Source: Eurostat, 2025.',
          position: { x: 32, y: 536 },
          coordinateSpace: 'page',
          style: { fontSize: 8 }
        }
      ]
    });

    annotationsActions.initPageElements({ withPlaceholders: true });

    const roles = getAnnotationsState()
      .items.filter((item) => item.role)
      .map((item) => item.role);
    expect(roles).toEqual([
      ANNOTATION_ROLE.TITLE,
      ANNOTATION_ROLE.SUBTITLE,
      ANNOTATION_ROLE.BASEMAP_SOURCE,
      ANNOTATION_ROLE.CREDIT
    ]);
  });

  it('turns the source placeholder into its lead-in once clicked', () => {
    annotationsActions.initPageElements({ withPlaceholders: true });

    const getSource = () =>
      getAnnotationsState().items.find(
        (item) => item.role === ANNOTATION_ROLE.SOURCE
      );
    const source = getSource();
    expect(source?.content).toBe('Ajouter une source');
    if (!source) {
      return;
    }

    annotationsActions.selectAnnotation(source.id);

    expect(getSource()?.content).toBe('Source\u00a0: ');
  });

  it('should ask for the basemap source and turn into its lead-in when clicked', () => {
    basemapStyleStore.setStyle(BasemapStyle.BLANK_WHITE);
    annotationsActions.initPageElements({ withPlaceholders: true });

    const getBasemapSource = () =>
      getAnnotationsState().items.find(
        (item) => item.role === ANNOTATION_ROLE.BASEMAP_SOURCE
      );
    const basemapSource = getBasemapSource();
    expect(basemapSource?.content).toBe(
      'Pr\u00e9ciser la source du fond de carte'
    );
    if (!basemapSource) {
      return;
    }
    expect(isPageElementPlaceholder(basemapSource)).toBe(true);

    annotationsActions.selectAnnotation(basemapSource.id);

    const leadIn = getBasemapSource();
    expect(leadIn?.content).toBe('Fond de carte\u00a0: ');
    expect(leadIn && isPageElementPlaceholder(leadIn)).toBe(true);
    expect(
      isPageElementPlaceholder({
        role: ANNOTATION_ROLE.BASEMAP_SOURCE,
        content: 'Fond de carte\u00a0: Import personnalis\u00e9.'
      })
    ).toBe(true);
  });

  it('refreshes default page element placeholders when locale changes', async () => {
    annotationsActions.initPageElements({ withPlaceholders: true });

    const getTitle = () =>
      getAnnotationsState().items.find(
        (item) => item.role === ANNOTATION_ROLE.TITLE
      );

    expect(getTitle()?.content).toBe('Ajouter un titre');

    await Promise.resolve(setLocale('en', { reload: false }));
    annotationsActions.refreshPageElementPlaceholders();

    expect(getTitle()?.content).toBe('Add a title');

    const title = getTitle();
    expect(title).toBeDefined();
    if (!title) {
      return;
    }

    annotationsActions.updateAnnotation(title.id, { content: 'Custom title' });
    await Promise.resolve(setLocale('fr', { reload: false }));
    annotationsActions.refreshPageElementPlaceholders();

    expect(getTitle()?.content).toBe('Custom title');
  });

  it('reconciles legacy auto-positioned title and subtitle from center to left alignment', () => {
    annotationsActions.initPageElements({ withPlaceholders: true });

    const title = getAnnotationsState().items.find(
      (item) => item.role === ANNOTATION_ROLE.TITLE
    );
    const subtitle = getAnnotationsState().items.find(
      (item) => item.role === ANNOTATION_ROLE.SUBTITLE
    );

    expect(title).toBeDefined();
    expect(subtitle).toBeDefined();
    if (!title || !subtitle) {
      return;
    }

    annotationsActions.updateAnnotation(title.id, {
      style: { ...title.style, textAlign: TextAlign.Center }
    });
    annotationsActions.updateAnnotation(subtitle.id, {
      style: { ...subtitle.style, textAlign: TextAlign.Center }
    });

    annotationsActions.initPageElements({ withPlaceholders: true });

    const reconciledTitle = getAnnotationsState().items.find(
      (item) => item.id === title.id
    );
    const reconciledSubtitle = getAnnotationsState().items.find(
      (item) => item.id === subtitle.id
    );

    expect(reconciledTitle?.style?.textAlign).toBe(TextAlign.Left);
    expect(reconciledSubtitle?.style?.textAlign).toBe(TextAlign.Left);
  });

  it('preserves explicit textAlign on manually positioned title and subtitle', () => {
    annotationsActions.initPageElements({ withPlaceholders: true });

    const title = getAnnotationsState().items.find(
      (item) => item.role === ANNOTATION_ROLE.TITLE
    );

    expect(title).toBeDefined();
    if (!title) {
      return;
    }

    annotationsActions.moveAnnotation(title.id, { x: 200, y: 200 });
    annotationsActions.updateAnnotation(title.id, {
      style: { ...title.style, textAlign: TextAlign.Center }
    });

    annotationsActions.initPageElements({ withPlaceholders: true });

    const reconciledTitle = getAnnotationsState().items.find(
      (item) => item.id === title.id
    );

    expect(reconciledTitle?.positionMode).toBe('manual');
    expect(reconciledTitle?.style?.textAlign).toBe(TextAlign.Center);
  });

  it('spawns added text notes in the bottom-right map frame stack', () => {
    annotationsActions.initPageElements({ withPlaceholders: true });
    annotationsActions.addAnnotation(AnnotationKind.TEXT, 'Manual note');

    const note = getAnnotationsState().items.find(
      (item) => item.role === ANNOTATION_ROLE.NOTE
    );

    expect(note?.position).toEqual({ x: 365, y: 455 });
    expect(note?.coordinateSpace).toBe('page');
    expect(note?.positionMode).toBe('manual');
  });

  it('lets manually moved page elements sit in the page margins', () => {
    formatActions.toggleGrid();
    annotationsActions.initPageElements({ withPlaceholders: true });

    const title = getAnnotationsState().items.find(
      (item) => item.role === ANNOTATION_ROLE.TITLE
    );

    expect(title).toBeDefined();
    if (!title) {
      return;
    }

    annotationsActions.moveAnnotation(title.id, { x: 0, y: 0 });

    const movedTitle = getAnnotationsState().items.find(
      (item) => item.id === title.id
    );

    expect(movedTitle?.position).toEqual({ x: 0, y: 0 });

    annotationsActions.moveAnnotation(title.id, { x: 5000, y: 5000 });
    expect(
      getAnnotationsState().items.find((item) => item.id === title.id)?.position
    ).toEqual({ x: 818, y: 571 });
  });

  it('keeps a moved page element anchored to its nearest page edges when the format changes', () => {
    formatActions.toggleGrid();
    annotationsActions.initPageElements({ withPlaceholders: true });

    const credit = getAnnotationsState().items.find(
      (item) => item.role === ANNOTATION_ROLE.CREDIT
    );
    expect(credit).toBeDefined();
    if (!credit) {
      return;
    }

    // The credit box spans half the page: it cannot start past the middle.
    annotationsActions.moveAnnotation(credit.id, { x: 600, y: 560 });
    expect(
      getAnnotationsState().items.find((item) => item.id === credit.id)
        ?.position
    ).toEqual({ x: 421, y: 560 });

    annotationsActions.redistributePageElements(
      { width: 1191, height: 842 },
      { width: 842, height: 595 }
    );

    expect(
      getAnnotationsState().items.find((item) => item.id === credit.id)
        ?.position
    ).toEqual({ x: 595.5, y: 807 });
  });

  it('keeps a right-aligned caption on the page side of its text when the page shrinks', () => {
    formatActions.toggleGrid();
    annotationsActions.initPageElements({ withPlaceholders: true });

    const credit = getAnnotationsState().items.find(
      (item) => item.role === ANNOTATION_ROLE.CREDIT
    );
    expect(credit?.style?.textAlign).toBe(TextAlign.Right);
    if (!credit) {
      return;
    }

    // Box from 150 to 571 on an 842 px page: the text ends 271 px from the
    // right edge, though the box starts closer to the left one.
    annotationsActions.moveAnnotation(credit.id, { x: 150, y: 300 });
    annotationsActions.redistributePageElements(
      { width: 595, height: 595 },
      { width: 842, height: 595 }
    );

    const position = getAnnotationsState().items.find(
      (item) => item.id === credit.id
    )?.position;
    expect(position).toEqual({ x: 26.5, y: 300 });
    // The text end keeps its gap to the right edge of the page.
    expect(595 - ((position?.x ?? 0) + 595 / 2)).toBe(271);
  });

  it('should keep the text edge of a restored caption when an older project saved it in a 216 px box', () => {
    // A right-aligned credit saved before the half-page box: its text ended
    // at 581.6 + 216 = 797.6 px, which the 421 px box would push off the page.
    annotationsActions.setState({
      items: [
        {
          id: 'credit',
          type: AnnotationKind.TEXT,
          role: ANNOTATION_ROLE.CREDIT,
          content: 'Paul Nord, 2026. Réalisé avec Khartis',
          position: { x: 581.6, y: 528 },
          positionMode: 'manual',
          style: { textAlign: TextAlign.Right }
        },
        {
          id: 'source',
          type: AnnotationKind.TEXT,
          role: ANNOTATION_ROLE.SOURCE,
          content: 'Source : Eurostat, 2025.',
          position: { x: 421, y: 500 },
          positionMode: 'manual',
          style: { textAlign: TextAlign.Right }
        }
      ]
    });

    const byId = new Map(getAnnotationsState().items.map((i) => [i.id, i]));
    const credit = byId.get('credit')?.position;
    expect(credit?.x).toBeCloseTo(376.6);
    expect(credit?.y).toBe(528);
    expect((credit?.x ?? 0) + 842 / 2).toBeCloseTo(797.6);
    expect(byId.get('source')?.position).toEqual({ x: 421, y: 500 });
  });

  it('uses the custom page sizing profile when page elements are initialized', () => {
    formatActions.setModel(PageModel.SCREEN_LANDSCAPE);
    formatActions.setMode(FormatMode.CUSTOM);
    formatActions.setSize(680, 680);

    annotationsActions.initPageElements({ withPlaceholders: true });

    const title = getAnnotationsState().items.find(
      (item) => item.role === ANNOTATION_ROLE.TITLE
    );

    expect(title?.style?.fontSize).toBe(14);
  });

  it('keeps legacy annotations without coordinateSpace in map space when moved', () => {
    annotationsActions.setState({
      items: [
        {
          id: 'legacy-shape',
          type: AnnotationKind.SHAPE,
          content: SHAPE_TYPE.ARROW,
          position: { x: 12, y: 24 },
          style: { shapeWidth: 120, shapeHeight: 60 }
        }
      ]
    });

    // A grid point of the map frame, whose page grid starts at 1, 3.
    annotationsActions.moveAnnotation('legacy-shape', { x: 41, y: 71 });

    const [legacyShape] = getAnnotationsState().items;

    expect(legacyShape.coordinateSpace).toBe('map');
    expect(legacyShape.position).toEqual({ x: 41, y: 71 });
  });

  it('should anchor a text to the map when it is placed inside the map frame', () => {
    formatActions.setMapFrame({ top: 50, right: 60, bottom: 50, left: 80 });
    annotationsActions.beginPlacement(AnnotationKind.TEXT, 'Golfe');

    const text = annotationsActions.commitPlacement({
      coordinateSpace: 'page',
      type: AnnotationKind.TEXT,
      position: { x: 200, y: 150 },
      size: { width: 40, height: 12 },
      content: 'Golfe'
    });

    expect(text?.coordinateSpace).toBe('map');
    expect(text?.position).toEqual({ x: 120, y: 100 });
  });

  it('should keep a text on the page when it is placed in the page margins', () => {
    formatActions.setMapFrame({ top: 50, right: 60, bottom: 50, left: 80 });
    annotationsActions.beginPlacement(AnnotationKind.TEXT, 'Note');

    const text = annotationsActions.commitPlacement({
      coordinateSpace: 'page',
      type: AnnotationKind.TEXT,
      position: { x: 20, y: 150 },
      size: { width: 40, height: 12 },
      content: 'Note'
    });

    expect(text?.coordinateSpace).toBe('page');
    expect(text?.position).toEqual({ x: 20, y: 150 });
  });

  it('starts placement without spawning the annotation until commit', () => {
    annotationsActions.beginPlacement(AnnotationKind.SHAPE, SHAPE_TYPE.ARROW);

    const placingState = getAnnotationsState();

    expect(placingState.items).toHaveLength(0);
    expect(placingState.creationMode).toBe('placing');
    expect(placingState.pendingType).toBe(AnnotationKind.SHAPE);
    expect(placingState.pendingStyle?.shapeWidth).toBe(120);
    expect(placingState.pendingStyle?.shapeHeight).toBe(60);

    annotationsActions.updatePlacement({
      coordinateSpace: 'page',
      type: AnnotationKind.SHAPE,
      position: { x: 96, y: 128 },
      size: { width: 140, height: 70 },
      content: SHAPE_TYPE.ARROW,
      style: { rotation: 15 }
    });

    const createdShape = annotationsActions.commitPlacement();

    expect(createdShape).toBeTruthy();
    // Drawn-on-the-map shapes are created in `'map'` space (no `role`) so they
    // follow the basemap; the page-space placement position is converted to
    // map-area-local (page top-left minus the map frame insets).
    expect(createdShape?.coordinateSpace).toBe('map');
    expect(createdShape?.position).toEqual({ x: 96 - 32, y: 128 - 32 });
    expect(createdShape?.anchor).toBeUndefined();
    expect(createdShape?.style?.shapeWidth).toBe(140);
    expect(createdShape?.style?.shapeHeight).toBe(70);
    expect(createdShape?.style?.rotation).toBe(15);
    expect(getAnnotationsState().creationMode).toBe('idle');
    expect(getAnnotationsState().items).toHaveLength(1);
  });

  it('cancels placement without creating a shape or image', () => {
    annotationsActions.beginPlacement(
      AnnotationKind.IMAGE,
      'data:image/svg+xml;base64,PHN2Zy8+'
    );
    annotationsActions.updatePlacement({
      coordinateSpace: 'page',
      type: AnnotationKind.IMAGE,
      position: { x: 32, y: 48 },
      size: { width: 120, height: 120 },
      content: 'data:image/svg+xml;base64,PHN2Zy8+'
    });

    annotationsActions.cancelPlacement();

    expect(getAnnotationsState().creationMode).toBe('idle');
    expect(getAnnotationsState().pendingType).toBeNull();
    expect(getAnnotationsState().previewGeometry).toBeNull();
    expect(getAnnotationsState().items).toHaveLength(0);
  });

  it('keeps zone drawings in progress until at least three points exist', () => {
    annotationsActions.beginDrawing(DrawingType.ZONE);
    annotationsActions.updateDrawing([
      { x: 0, y: 0 },
      { x: 80, y: 24 }
    ]);

    annotationsActions.finishDrawing();

    expect(getAnnotationsState().creationMode).toBe('drawing');
    expect(getAnnotationsState().drawingInProgress).toHaveLength(2);
    expect(
      getAnnotationsState().items.filter(
        (item) => item.type === AnnotationKind.DRAWING
      )
    ).toHaveLength(0);
  });

  it('creates finished drawings in map space with a margin-relative position', () => {
    annotationsActions.beginDrawing(DrawingType.LINE);
    // Origin on the grid centred on the default A4 landscape page (which
    // starts at 1, 3), so grid snapping is a no-op and the margin conversion
    // is the only transform under test.
    annotationsActions.updateDrawing([
      { x: 49, y: 63 },
      { x: 121, y: 99 }
    ]);

    const drawing = annotationsActions.finishDrawing();

    // Drawn-on-the-map drawings follow the basemap: `'map'` space with the page
    // origin (49, 63) shifted by the page margins (32) into map-area-local space.
    expect(drawing?.coordinateSpace).toBe('map');
    expect(drawing?.position).toEqual({ x: 49 - 32, y: 63 - 32 });
    expect(drawing?.anchor).toBeUndefined();
  });

  it('should stack footer blocks on whole grid rows when one of them wraps', () => {
    const positions = stackBottomRightPageElements(
      [
        { id: 'source', role: ANNOTATION_ROLE.SOURCE, height: 19.2 },
        { id: 'credit', role: ANNOTATION_ROLE.CREDIT, height: 9.6 },
        { id: 'basemap', role: ANNOTATION_ROLE.BASEMAP_SOURCE, height: 12 },
        {
          id: 'signature',
          role: ANNOTATION_ROLE.SIGNATURE,
          positionMode: 'manual',
          height: 12
        }
      ],
      {
        width: 600,
        height: 400,
        margins: { top: 24, bottom: 24, left: 24, right: 24 }
      }
    );

    // The map frame ends at 376; the stack starts one grid row above it.
    expect(positions.get('credit')).toBe(352);
    expect(positions.get('basemap')).toBe(340);
    expect(positions.get('source')).toBe(316);
    expect(positions.has('signature')).toBe(false);
  });
});
