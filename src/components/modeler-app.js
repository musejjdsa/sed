// <modeler-app> — top-level layout and wiring. Owns the Store and the
// four view panes (three stacked on the left, one large on the right;
// see src/view/layout.js for the pure separator math). Each pane has its
// own CameraRig, ThreeView (renderer) and Controller, so zoom/pan/orbit
// and editing are independent per pane. Clicking a pane makes it active:
// keyboard shortcuts, the toolbar view buttons, Frame and the reference
// panel then act on that pane / its view type. Pane view choices,
// rendering modes, separator positions, the active pane and the
// Normals checkbox persist in localStorage; scenes live in the
// IndexedDB multi-scene library (src/app/scene-library.js),
// autosaved after every change (src/app/autosave.js).

import { Store, VIEWS } from '../app/store.js';
import { Autosaver, loadAutosave } from '../app/autosave.js';
import {
  decodeSceneRecord, openSceneLibrary, storageEstimate,
} from '../app/scene-library.js';
import { Controller } from '../app/controller.js';
import { CameraRig } from '../view/cameras.js';
import { ThreeView } from '../view/three-view.js';
import {
  DEFAULT_LAYOUT, SEPARATOR_PX, clampColumnFraction, clampRowFractions,
  normalizeLayout, resetColumnFraction, resetRowPair, resizeRows,
  walkthroughPaneId,
} from '../view/layout.js';
import { loadReferenceImageFile } from '../app/reference-image.js';
import { isRenderMode } from '../view/render-modes.js';
import { perspectiveCameraDescriptors } from '../view/perspective-camera.js';
import {
  restoreCameraRig, snapshotCameraRig,
} from '../model/isolation.js';
import { buildGlbExport } from '../model/gltf-export.js';
import {
  createStarterScene, sceneBoundsWorld, serializeScene,
} from '../model/scene-model.js';
import {
  applyWalkLook, chooseWalkSpawn, collectWalkTriangles,
  createWalkthrough, setWalkFly, setWalkScale, stepWalkScalePreset,
  stepWalkthrough, walkDimensions, walkEyePosition,
  walkLookDirection, walkPlayerBox, walkScaleLabel,
} from '../model/walkthrough.js';
import {
  recordRecentCommand,
} from './command-palette-model.js';
import { statusHintFor } from './status-hint-model.js';
import { formatLengthVector } from '../model/units.js';
import { isSceneEmpty } from './empty-state-model.js';
import { RELEASE_URL, VERSION } from '../version.js';
import {
  deleteFromLocalLibrary, loadLocalLibrary,
  saveManyToLocalLibrary, saveToLocalLibrary,
} from '../app/library-storage.js';
import {
  libraryPackFile, parseLibraryFile, slugifyLibraryId,
} from '../model/library-item.js';
import {
  isBuiltinLibraryItem, userLibraryItems,
  withBuiltinLibraryItems,
} from '../model/builtin-library.js';

// Internal key kept from before the rename to SED so saved layouts
// survive; it is never shown in the UI.
const LAYOUT_STORAGE_KEY = 'ortho-modeler-layout-v1';

// localStorage access itself can throw (blocked cookies/storage);
// autosave then degrades to session-only instead of breaking startup.
const safeStorage = () => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

const loadLayout = () => {
  try {
    return normalizeLayout(
      JSON.parse(localStorage.getItem(LAYOUT_STORAGE_KEY)), VIEWS,
    );
  } catch {
    return normalizeLayout(null, VIEWS); // storage unavailable / corrupt
  }
};

export class ModelerApp extends HTMLElement {
  async connectedCallback() {
    if (this.store) return; // already wired
    this.innerHTML = `
      <header>
        <h1>SED</h1>
        <span class="current-scene" data-current-scene
          title="Current scene (File > Scenes…)"></span>
        <view-toolbar></view-toolbar>
      </header>
      <tool-options-bar></tool-options-bar>
      <main>
        <section class="viewport-wrap">
          <div class="pane-layout" data-pane-layout>
            <div class="pane-column" data-pane-column></div>
            <div class="separator separator-vertical" data-separator="column"
              role="separator" aria-orientation="vertical" tabindex="0"
              title="Drag to resize · double-click to reset to 50/50"></div>
            <!-- large pane appended here -->
          </div>
          <diagnostics-panel></diagnostics-panel>
          <div class="isolation-banner" data-isolation hidden>
            <span data-isolation-label></span>
            <sed-button data-exit-isolation
              title="Return to the previous view (Alt+I)">Exit Isolation</sed-button>
          </div>
          <div class="status-bar">
            <span class="status-message" data-status></span>
            <span class="status-hint" data-status-hint></span>
          </div>
          <div class="walkthrough-hud" data-walkthrough-hud hidden>
            <div class="walkthrough-bar">
              <span data-walkthrough-label>Walkthrough</span>
              <span class="walkthrough-hint" data-walkthrough-hint>
                WASD move · mouse look · Space jump · Shift sprint ·
                F fly · [ ] player scale · Esc exit</span>
              <span class="walkthrough-scale">
                <sed-button data-walk-scale-down
                  title="Smaller player ([)"
                  aria-label="Smaller player">−</sed-button>
                <span data-walkthrough-scale>Player 1x · height 1.8m (eye 1.7m)</span>
                <sed-button data-walk-scale-up
                  title="Larger player (])"
                  aria-label="Larger player">+</sed-button>
              </span>
              <sed-button data-exit-walkthrough
                title="Return to the editor (Esc)">Exit</sed-button>
            </div>
            <div class="walkthrough-crosshair" aria-hidden="true"></div>
            <div class="walkthrough-capture" data-walkthrough-capture>
              Click to capture the mouse</div>
          </div>
        </section>
        <aside>
          <scene-outliner></scene-outliner>
          <inspector-panel></inspector-panel>
          <tool-panel></tool-panel>
          <footer class="version-footer">
            <sed-tooltip text="SED v${VERSION} — release notes">
              <a class="version-link" href="${RELEASE_URL}"
                target="_blank" rel="noopener noreferrer">v${VERSION}</a>
            </sed-tooltip>
          </footer>
        </aside>
      </main>
      <preferences-dialog></preferences-dialog>
      <wall-in-dialog></wall-in-dialog>
      <library-dialog></library-dialog>
      <scenes-dialog></scenes-dialog>
      <command-palette></command-palette>
      <pie-menu></pie-menu>`;

    this.store = new Store();
    // Multi-scene library (IndexedDB; localStorage fallback).
    // First run migrates the legacy single autosave into a named
    // scene, verified before the legacy key is removed — see
    // scene-library.js. Awaited before panes are built so the
    // first render shows the current scene and no edit can race
    // the load.
    const storage = safeStorage();
    this.suppressAutosave = false;
    this.sceneLibrary = await openSceneLibrary({ storage });
    const init = await this.sceneLibrary.init({
      starterSceneJson: serializeScene(createStarterScene()),
    });
    let repairSummary = null;
    try {
      const decoded = decodeSceneRecord(init.record);
      this.store.scene = decoded.scene;
      repairSummary = decoded.repairSummary;
    } catch {
      // Current record unreadable: keep it in the library for
      // export/recovery, start a fresh scene beside it rather
      // than overwriting it.
      const fresh = await this.sceneLibrary.create(
        'Untitled scene', serializeScene(createStarterScene()),
      );
      await this.sceneLibrary.open(fresh.id);
      this.store.scene = createStarterScene();
      this.initialStatus = 'Saved scene unreadable — started a '
        + 'new scene (the old one is still in File > Scenes…)';
    }
    if (init.legacyKept && !init.legacyCorrupt) {
      // Migration could not verify storage: open the legacy
      // autosave directly (its key is untouched) so nothing is
      // lost; autosave retries into the library from here.
      const legacy = loadAutosave(storage);
      if (legacy.status === 'ok') {
        this.store.scene = legacy.scene;
        repairSummary = legacy.repairSummary;
      }
    }
    this.initialStatus ??= init.migrated
      ? `Restored your scene as “${init.record.name}” `
        + '(File > Scenes… for more)'
      : init.legacyCorrupt
        ? 'Autosave unreadable — started with a fresh scene '
          + '(old autosave kept)'
        : repairSummary
          ? `Restored scene “${this.sceneLibrary.current.name}” `
            + `— hierarchy repaired: ${repairSummary}`
          : `Scene “${this.sceneLibrary.current.name}”`;
    this.autosaver = new Autosaver({
      save: async (sceneJson) => {
        if (this.suppressAutosave) return;
        await this.sceneLibrary.saveCurrent(sceneJson);
        this.refreshScenesDialog();
      },
      getSceneJson: () => this.store.exportScene(),
      onError: (message) => this.store.setStatus(message),
    });
    // Don't lose the debounce window to a refresh/tab close.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.autosaver.flush();
    });
    window.addEventListener('beforeunload', () => this.autosaver.flush());
    this.updateCurrentSceneLabel();
    this.layout = loadLayout();
    // Before panes/toolbar are built, so first render honours them.
    this.store.showNormals = this.layout.showNormals;
    this.store.showPerspectiveCamera = this.layout.showPerspectiveCamera;
    this.store.nestInstancesInOutliner =
      this.layout.nestInstancesInOutliner;
    this.store.autoExpandLibrarySubtrees =
      this.layout.autoExpandLibrarySubtrees;
    this.store.spotlightGrid = this.layout.spotlightGrid;
    this.store.gridSettings = this.layout.gridSettings;
    this.store.ghostSettings = this.layout.ghostSettings;
    this.store.diagnosticSettings = this.layout.diagnosticSettings;
    this.store.pivot = this.layout.pivot;
    this.store.walkScale = this.layout.walkScale;
    this.store.unitSystem = this.layout.unitSystem;
    if (repairSummary) {
      this.store.recordDiagnostic('Scene restore', 'success',
        `hierarchy repaired: ${repairSummary}`);
      // Write the repaired scene back now, so the next refresh
      // starts clean even with no further edits.
      this.autosaver.schedule();
      this.autosaver.flush();
    }
    if (init.migrated) {
      this.store.recordDiagnostic('Scene migration', 'success',
        `legacy autosave migrated to “${init.record.name}” `
        + `(${this.sceneLibrary.backend}), verified before `
        + 'removing the old slot');
    }
    // Top-bar/View-menu Grid mirrors the active pane's toggle.
    this.store.grid = {
      ...this.store.grid,
      show: this.layout.gridVisible[this.layout.activePane],
    };
    this.layoutEl = this.querySelector('[data-pane-layout]');
    this.columnEl = this.querySelector('[data-pane-column]');
    this.panes = this.buildPanes();
    // Perspective-camera overlay provider: one descriptor per
    // Perspective pane, read live from its rig so ortho panes
    // track orbit/pan/zoom/frame/resize. View resize callbacks
    // cover aspect changes (frustum shape) the same way.
    this.store.perspectiveCameras = () => perspectiveCameraDescriptors(
      this.panes.map((pane) => ({
        paneId: pane.id,
        viewType: pane.viewType,
        position: pane.rig.perspCamera.position.toArray(),
        target: pane.rig.orbitTarget.toArray(),
        fov: pane.rig.perspCamera.fov,
        aspect: pane.rig.aspect,
      })),
    );
    for (const pane of this.panes) {
      pane.view.onCameraChange = () => (
        this.refreshPerspectiveCameraOverlays(pane.id)
      );
    }
    this.refreshPerspectiveCameraOverlays();
    this.buildSeparators();
    this.applyLayout();
    // Effective pane minimums depend on the layout area size, so
    // re-apply when it changes (window resize, panels wrapping).
    new ResizeObserver(() => this.applyLayout()).observe(this.layoutEl);

    for (const selector of ['view-toolbar', 'tool-options-bar', 'tool-panel',
      'scene-outliner', 'inspector-panel', 'preferences-dialog',
      'diagnostics-panel', 'command-palette', 'pie-menu',
      'wall-in-dialog', 'library-dialog', 'scenes-dialog']) {
      this.querySelector(selector).store = this.store;
    }
    this.querySelector('command-palette').recentIds =
      this.layout.recentCommands;
    // Outliner group/instance collapse is layout state by node
    // id (list presentation only; scene JSON/autosave never
    // carry it).
    const outliner = this.querySelector('scene-outliner');
    outliner.collapsedGroupIds = this.layout.collapsedOutlinerGroups;
    outliner.collapsedInstanceIds =
      this.layout.collapsedOutlinerInstances;
    this.addEventListener('outliner-collapse-change', ({ detail }) => {
      this.layout.collapsedOutlinerGroups = detail.collapsedGroupIds;
      this.layout.collapsedOutlinerInstances =
        detail.collapsedInstanceIds ?? [];
      this.saveLayout();
    });
    // Inspector section collapse is layout state by section id
    // (presentation only; scene JSON/autosave never carry it).
    this.querySelector('inspector-panel').collapsedSectionIds =
      this.layout.collapsedInspectorSections;
    this.addEventListener('inspector-section-change', ({ detail }) => {
      this.layout.collapsedInspectorSections =
        detail.collapsedSectionIds;
      this.saveLayout();
    });

    this.addEventListener('scene-open', ({ detail }) => {
      this.switchToScene(detail.id);
    });
    this.addEventListener('scene-new', () => this.newSceneInLibrary());
    this.addEventListener('scene-duplicate', ({ detail }) => {
      this.duplicateScene(detail.id);
    });
    this.addEventListener('scene-rename', ({ detail }) => {
      this.renameScene(detail.id, detail.name);
    });
    this.addEventListener('scene-delete', ({ detail }) => {
      this.deleteScene(detail.id);
    });
    this.addEventListener('scene-export', ({ detail }) => {
      this.exportLibraryScene(detail.id);
    });
    this.addEventListener('wall-in-open', () => {
      this.querySelector('wall-in-dialog').open();
    });
    // Local library (localStorage): exported/imported items are
    // saved here for Insert from Library in future scenes.
    // Built-in items (builtin-library.js) always head the list.
    this.libraryItems = withBuiltinLibraryItems(
      loadLocalLibrary(storage));
    this.querySelector('library-dialog').items = this.libraryItems;
    this.addEventListener('library-export', ({ detail }) => {
      const item = this.store.exportLibraryItem(
        detail.metadata, detail.variantName,
      );
      if (!item) return;
      this.libraryItems = withBuiltinLibraryItems(
        saveToLocalLibrary(storage, item));
      this.querySelector('library-dialog').items = this.libraryItems;
      this.downloadJson(
        `${slugifyLibraryId(item.metadata.name)}.json`,
        JSON.stringify(item, null, 2),
      );
    });
    this.addEventListener('library-insert', ({ detail }) => {
      const item = this.libraryItems.find(
        (entry) => entry.metadata.id === detail.itemId,
      );
      if (item) this.store.importLibraryItems([item]);
    });
    this.addEventListener('library-delete', ({ detail }) => {
      if (isBuiltinLibraryItem(detail.itemId)) {
        this.store.setStatus(
          'Built-in library items cannot be removed');
        return;
      }
      this.libraryItems = withBuiltinLibraryItems(
        deleteFromLocalLibrary(storage, detail.itemId));
      this.querySelector('library-dialog').items = this.libraryItems;
      this.store.setStatus('Removed from local library');
    });
    this.addEventListener('library-export-pack', () => {
      // Built-ins ship with SED; the pack backs up user items.
      const own = userLibraryItems(this.libraryItems);
      if (!own.length) return;
      this.downloadJson(
        'sed-library-pack.json',
        JSON.stringify(libraryPackFile(own), null, 2),
      );
      this.store.setStatus(
        `Exported library pack (${own.length} item(s))`,
      );
    });
    this.addEventListener('file-stage', ({ detail }) => {
      const where = detail.name ? ` ${detail.name}` : '';
      const extra = detail.extra ? ` (${detail.extra})` : '';
      this.store.setStatus(
        `${detail.label}: ${detail.stage}${where}${extra}`);
      this.store.recordDiagnostic(detail.label,
        detail.stage === 'failed' ? 'failed' : 'success',
        `${detail.stage}${where}${extra}`);
    });
    this.addEventListener('import-library-items', ({ detail }) => {
      this.recordRecentCommand('import-library-items');
      try {
        const items = parseLibraryFile(detail.text);
        this.store.recordDiagnostic('Import library item', 'success',
          `parsed ${items.length} item(s) from ${detail.name ?? 'file'}: `
          + items.map((item) => item.metadata.name).join(', '));
        this.store.setStatus(
          `Library import: parsed ${items.length} item(s), placing…`);
        this.libraryItems = withBuiltinLibraryItems(
          saveManyToLocalLibrary(storage, items));
        this.querySelector('library-dialog').items = this.libraryItems;
        this.store.importLibraryItems(items);
      } catch (error) {
        this.store.setStatus(`Library import failed: ${error.message}`);
        this.store.recordDiagnostic(
          'Import library item', 'failed', error.message,
        );
      }
    });
    this.addEventListener('pane-activate', ({ detail }) => {
      this.activatePane(detail.paneId);
    });
    this.addEventListener('pane-view-change', ({ detail }) => {
      this.activatePane(detail.paneId);
      this.setPaneView(detail.paneId, detail.view);
    });
    this.addEventListener('pane-render-mode-change', ({ detail }) => {
      this.activatePane(detail.paneId);
      this.setPaneRenderMode(detail.paneId, detail.renderMode);
    });
    this.addEventListener('pane-grid-change', ({ detail }) => {
      this.activatePane(detail.paneId);
      this.setPaneGridVisible(detail.paneId, detail.visible);
    });
    this.addEventListener('pane-zoom', ({ detail }) => {
      const pane = this.panes[detail.paneId];
      pane.rig.zoom(detail.factor);
      pane.view.rebuildGrid();
      pane.view.rebuildOverlay();
      pane.view.requestRender();
      this.refreshPerspectiveCameraOverlays(detail.paneId);
    });
    this.addEventListener('pane-frame', ({ detail }) => {
      this.panes[detail.paneId].controller.frame();
    });
    // Empty-scene starter prompt buttons dispatch the same menu
    // commands as the menus (Import / Reference Image route to
    // the menu bar's file pickers inside runMenuCommand). The
    // pane already activated on pointerdown, so a reference
    // plane faces this pane.
    this.addEventListener('empty-state-action', ({ detail }) => {
      this.runMenuCommand(detail.action);
    });
    this.addEventListener('frame', () => this.activePane().controller.frame());
    this.querySelector('[data-exit-isolation]')
      .addEventListener('click', () => this.store.exitIsolation());
    this.walkthrough = null;
    this.walkSnapshot = null;
    this.querySelector('[data-exit-walkthrough]')
      .addEventListener('click', () => this.exitWalkthrough());
    this.querySelector('[data-walk-scale-down]')
      .addEventListener('click', () => this.stepWalkScale(-1));
    this.querySelector('[data-walk-scale-up]')
      .addEventListener('click', () => this.stepWalkScale(1));
    this.wireWalkthroughInput();
    this.addEventListener('menu-action', ({ detail }) => {
      this.runMenuCommand(detail.id);
    });
    this.addEventListener('command-palette-action', ({ detail }) => {
      this.runMenuCommand(detail.id);
    });
    // Pie menu (Alt+Q at the cursor, View menu centred):
    // applying a slice switches edit mode or gizmo tool.
    this.lastPointer = null;
    document.addEventListener('pointermove', (event) => {
      this.lastPointer = [event.clientX, event.clientY];
    }, true);
    this.addEventListener('pie-menu-action', ({ detail }) => {
      if (detail.kind === 'mode') this.store.setMode(detail.value);
      else this.store.setGizmoMode(detail.value);
    });
    document.addEventListener('keydown', (event) => {
      if (this.walkthrough) return; // walk keys own the keyboard
      if (!event.altKey || event.ctrlKey || event.metaKey
        || event.key.toLowerCase() !== 'q' || event.repeat) return;
      const inField = event.composedPath().some((el) => el instanceof HTMLElement
        && (el.tagName === 'SED-INPUT' || el.tagName === 'SED-SELECT'
          || el instanceof HTMLInputElement
          || el instanceof HTMLTextAreaElement));
      if (inField) return;
      event.preventDefault();
      event.stopPropagation();
      const [x, y] = this.lastPointer
        ?? [window.innerWidth / 2, window.innerHeight / 2];
      this.querySelector('pie-menu').open(x, y, { altHeld: true });
    }, true);
    // Ctrl+, opens All Preferences (traditional preferences key);
    // Ctrl+K / Cmd+K toggles the command palette. Capture phase
    // so neither fires modelling shortcuts or field editing
    // first (the palette's own key handling runs after this for
    // every other key).
    document.addEventListener('keydown', (event) => {
      if (this.walkthrough) return; // walk keys own the keyboard
      if (!(event.ctrlKey || event.metaKey)) return;
      if (event.key === ',') {
        event.preventDefault();
        this.querySelector('preferences-dialog').open('grid');
      } else if (event.key.toLowerCase() === 'k') {
        event.preventDefault();
        event.stopPropagation();
        this.querySelector('command-palette').toggle();
      }
    }, true);
    this.addEventListener('add-reference-file', async ({ detail }) => {
      this.recordRecentCommand('add-reference');
      try {
        this.store.setStatus(
          `Reference image: reading ${detail.file.name}…`);
        const loaded = await loadReferenceImageFile(detail.file);
        this.store.recordDiagnostic('Reference image', 'success',
          `loaded ${detail.file.name}, placing plane`);
        this.store.addReferencePlane(loaded);
        this.store.recordDiagnostic('Reference image', 'success',
          `placed ${detail.file.name}`);
      } catch (error) {
        this.store.setStatus(`Reference image failed: ${error.message}`);
        this.store.recordDiagnostic('Reference image', 'failed',
          `${detail.file?.name ?? ''} ${error.message}`.trim());
      }
    });
    this.addEventListener('export-scene', () => this.exportScene());
    this.addEventListener('import-scene', ({ detail }) => {
      this.recordRecentCommand('import-scene');
      this.importSceneAsNew(detail);
    });

    this.store.addEventListener('change', ({ detail }) => this.onStoreChange(detail.kind));
    // New reference planes face the active pane's view, fitted to
    // 90% of its visible height and centered on its view center
    // (perspective: frustum height / orbit target).
    this.store.activePaneInfo = () => {
      const { rig, viewType } = this.activePane();
      const viewHeight = rig.isOrtho
        ? rig.frustumHeight
        : 2 * rig.orbitRadius * Math.tan((rig.perspCamera.fov / 2) * Math.PI / 180);
      const center = (rig.isOrtho ? rig.center : rig.orbitTarget).toArray();
      const info = {
        view: viewType,
        viewHeight,
        viewWidth: viewHeight * rig.aspect,
        aspect: rig.aspect,
        center,
      };
      if (rig.isOrtho) {
        // Screen axes, so duplicate placement can test/shift in
        // the view plane (duplicate-placement.js).
        info.u = [...rig.def.u];
        info.v = [...rig.def.v];
      } else {
        rig.perspCamera.updateMatrixWorld();
        const e = rig.perspCamera.matrixWorld.elements;
        info.cameraPosition = rig.perspCamera.position.toArray();
        info.cameraRight = [e[0], e[1], e[2]];
        info.cameraUp = [e[4], e[5], e[6]];
        info.cameraForward = [-e[8], -e[9], -e[10]];
        info.fovDeg = rig.perspCamera.fov;
      }
      return info;
    };
    this.store.activeCameraDirection = () => (
      this.activePane().rig.towardCameraDirection()
    );
    this.activatePane(this.layout.activePane, { force: true });
    this.updateEmptyState();
    this.updateStatus(this.initialStatus ?? '');
    this.updateStatusHint();

    // Frame the starter scene in every pane once sizes are known, so the
    // small stacked panes don't start zoomed far out.
    requestAnimationFrame(() => {
      for (const pane of this.panes) {
        pane.view.resize();
        pane.controller.frame({ announce: false, useSelection: false });
      }
    });

    // Small handle for automated tests / console tinkering (documented in
    // the README). Not part of the modelling UI. `rig`/`view`/`controller`
    // are the active pane's, as in the single-view version.
    const app = this;
    window.__sed = window.__modeler = {
      store: this.store,
      panes: this.panes,
      get layout() { return app.layout; },
      get rig() { return app.activePane().rig; },
      get view() { return app.activePane().view; },
      get controller() { return app.activePane().controller; },
      activatePane: (id) => this.activatePane(id),
      setPaneView: (id, view) => this.setPaneView(id, view),
      setPaneRenderMode: (id, mode) => this.setPaneRenderMode(id, mode),
    };
  }

  // --- panes ------------------------------------------------------------------
  buildPanes() {
    return this.layout.views.map((viewType, id) => {
      const element = document.createElement('view-pane');
      element.paneId = id;
      element.dataset.pane = id;
      // Panes 0–2 stack in the left column, pane 3 is the large right one.
      if (id < 3) this.columnEl.append(element);
      else this.layoutEl.append(element);
      element.setViewType(viewType);
      const renderMode = this.layout.renderModes[id];
      element.setRenderMode(renderMode);
      const gridVisible = this.layout.gridVisible[id];
      element.setGridVisible(gridVisible);

      const rig = new CameraRig();
      rig.setView(viewType);
      const view = new ThreeView(
        element.canvasHost, this.store, rig, renderMode, gridVisible,
      );
      const controller = new Controller(element.viewport, this.store, rig, view, {
        onActivate: () => this.activatePane(id),
        isActive: () => this.layout.activePane === id,
        setView: (newView) => this.setPaneView(id, newView),
        onCameraChange: () => this.refreshPerspectiveCameraOverlays(id),
        onToggleIsolation: () => this.toggleIsolation(),
        onToggleWalkthrough: () => this.toggleWalkthrough(),
      });
      return {
        id, element, rig, view, controller, viewType, renderMode, gridVisible,
      };
    });
  }

  activePane() {
    return this.panes[this.layout.activePane];
  }

  // --- isolated view ------------------------------------------------------------
  // Snapshot every pane camera + the layout before isolating, so
  // exit returns to the regular view exactly (same angles, pane
  // views/modes, separators, active pane) even though the active
  // pane is framed on the selection and other panes may be
  // orbited/panned while isolated. Other panes keep their
  // cameras on entry — only their rendering/picking isolates.
  snapshotPaneView() {
    return {
      layout: JSON.parse(JSON.stringify(this.layout)),
      panes: this.panes.map((pane) => ({
        viewType: pane.viewType,
        renderMode: pane.renderMode,
        gridVisible: pane.gridVisible,
        camera: snapshotCameraRig(pane.rig),
      })),
    };
  }

  // Isolation and Walkthrough share the snapshot/restore: both
  // borrow the panes and must hand the editor back exactly.
  snapshotIsolationView() {
    return this.snapshotPaneView();
  }

  restoreIsolationView() {
    const snapshot = this.isolationSnapshot;
    this.isolationSnapshot = null;
    this.restorePaneSnapshot(snapshot);
  }

  restorePaneSnapshot(snapshot) {
    if (!snapshot) return;
    const recentCommands = this.layout.recentCommands;
    this.layout = JSON.parse(JSON.stringify(snapshot.layout));
    this.layout.recentCommands = recentCommands;
    this.panes.forEach((pane, id) => {
      const saved = snapshot.panes[id];
      pane.viewType = saved.viewType;
      pane.element.setViewType(saved.viewType);
      pane.renderMode = saved.renderMode;
      pane.element.setRenderMode(saved.renderMode);
      pane.view.setRenderMode(saved.renderMode);
      pane.gridVisible = saved.gridVisible;
      pane.element.setGridVisible(saved.gridVisible);
      pane.view.setGridVisible(saved.gridVisible);
      restoreCameraRig(pane.rig, saved.camera);
      pane.view.rebuild();
      pane.view.rebuildGrid();
      pane.view.rebuildOverlay();
      pane.view.requestRender();
    });
    this.applyLayout();
    this.activatePane(this.layout.activePane, { force: true });
    this.refreshPerspectiveCameraOverlays();
    this.querySelector('inspector-panel').collapsedSectionIds =
      this.layout.collapsedInspectorSections;
    this.saveLayout();
  }

  // Alt+I / View menu toggle. Entering frames the isolated
  // selection in the active pane only; exiting restores the
  // snapshot (via onStoreChange 'isolation', which also covers
  // the banner button, Escape, and New/Import clearing it).
  toggleIsolation() {
    if (this.store.isolation) {
      this.store.exitIsolation();
      return;
    }
    if (!this.store.canIsolateSelection()) {
      this.store.enterIsolation(); // refusal status/diagnostic
      return;
    }
    this.isolationSnapshot = this.snapshotIsolationView();
    if (this.store.enterIsolation()) {
      this.activePane().controller.frame({ announce: false });
    } else {
      this.isolationSnapshot = null;
    }
  }

  // Re-isolate the current selection without leaving isolation:
  // the original snapshot is kept, active pane reframes.
  reIsolateSelection() {
    if (!this.store.isolation) return;
    if (this.store.enterIsolation()) {
      this.activePane().controller.frame({ announce: false });
    }
  }

  updateIsolationBanner() {
    const banner = this.querySelector('[data-isolation]');
    if (!banner) return;
    const { isolation } = this.store;
    banner.hidden = !isolation;
    if (isolation) {
      this.querySelector('[data-isolation-label]').textContent =
        `Isolated: ${isolation.label} — everything else is hidden`;
    }
  }

  // --- walkthrough --------------------------------------------------------------
  // First-person inside the scene, in the large (main) pane:
  // pointer lock drives mouse look, WASD + gravity/jump/
  // collision run in the pure model (model/walkthrough.js).
  // The stacked panes stay visible beside it, each drawing the
  // player box live. Exit (Esc / Alt+W / HUD button /
  // pointer-lock loss) restores every pane camera and the
  // layout from the pre-walk snapshot, like isolation.
  toggleWalkthrough() {
    if (this.walkthrough) this.exitWalkthrough();
    else this.enterWalkthrough();
  }

  enterWalkthrough() {
    if (this.walkthrough || !this.panes) return;
    // Always the large pane, regardless of the active pane or
    // where Perspective currently sits; it switches to
    // Perspective for the walk if needed (snapshot restores
    // its view on exit) and keeps its own render mode.
    const pane = this.panes[walkthroughPaneId(this.panes.length)];
    this.walkSnapshot = this.snapshotPaneView();
    // Spawn from the large pane's current view: its perspective
    // orbit target, or its ortho centre looking into the
    // screen — feet there on whatever supports them, facing
    // its look way.
    const { rig } = pane;
    const target = (pane.viewType === 'perspective'
      ? rig.orbitTarget : rig.center).toArray();
    const cameraPosition = pane.viewType === 'perspective'
      ? [
        target[0] + rig.orbitRadius
          * Math.sin(rig.orbitPhi) * Math.sin(rig.orbitTheta),
        target[1] + rig.orbitRadius * Math.cos(rig.orbitPhi),
        target[2] + rig.orbitRadius
          * Math.sin(rig.orbitPhi) * Math.cos(rig.orbitTheta),
      ]
      : target.map((value, axis) => (
        value + rig.towardCameraDirection()[axis] * rig.frustumHeight
      ));
    const triangles = collectWalkTriangles(
      this.store.scene, this.store.isolation,
    );
    const spawn = chooseWalkSpawn(triangles, {
      cameraPosition,
      cameraTarget: target,
      bounds: sceneBoundsWorld(this.store.scene),
      scale: this.store.walkScale,
    });
    const look = target.map((value, axis) => value - cameraPosition[axis]);
    const lookLength = Math.hypot(...look) || 1;
    const pitch = Math.max(
      -0.5, Math.min(0.3, Math.asin(look[1] / lookLength)),
    );
    this.walkthrough = {
      paneId: pane.id,
      triangles,
      state: createWalkthrough({
        ...spawn, pitch, scale: this.store.walkScale,
      }),
      keys: new Set(),
      raf: null,
      lastTime: null,
      locked: false,
      exiting: false,
      dragLook: null,
    };
    this.activatePane(pane.id, { force: true });
    if (pane.viewType !== 'perspective') {
      this.setPaneView(pane.id, 'perspective');
    }
    pane.element.classList.add('walkthrough-pane');
    pane.element.setEmptyScene(false);
    // Editor overlays (gizmo, selection, camera frustums) stay
    // out of the player's view; the model itself renders as-is.
    pane.view.overlayGroup.visible = false;
    pane.view.cameraOverlayGroup.visible = false;
    rig.perspCamera.fov = 70;
    rig.perspCamera.near = Math.max(
      0.001, 0.05 * walkDimensions(this.store.walkScale).scale,
    );
    // HUD lives inside the large pane's viewport for the walk
    // (crosshair/bar over that pane only); the stacked panes
    // stay visible beside it — pointer input there is
    // swallowed while walking (wireWalkthroughInput), so
    // nothing edits under the player.
    const hud = this.querySelector('[data-walkthrough-hud]');
    this.walkHudHome = hud.parentElement;
    pane.element.viewport.append(hud);
    hud.hidden = false;
    this.updateWalkHud();
    this.store.setWalkthroughActive(true);
    this.updateWalkCamera();
    this.updateWalkPlayerOverlays();
    pane.view.resize();
    this.store.setStatus(
      `Walkthrough — ${walkScaleLabel(this.store.walkScale, this.store.unitSystem)}; `
      + 'WASD move, mouse look, Space jump, F fly, [ ] scale, Esc exit',
    );
    this.store.recordDiagnostic('Walkthrough', 'success',
      `entered at ${formatLengthVector(spawn.position, this.store.unitSystem)}, `
      + `${walkScaleLabel(this.store.walkScale, this.store.unitSystem)}, `
      + `${triangles.length} collision triangle(s)`);
    this.requestWalkPointerLock();
    const loop = (time) => {
      if (!this.walkthrough) return;
      this.walkFrame(time);
      this.walkthrough.raf = requestAnimationFrame(loop);
    };
    this.walkthrough.raf = requestAnimationFrame(loop);
  }

  exitWalkthrough() {
    const walk = this.walkthrough;
    if (!walk) return;
    walk.exiting = true;
    if (walk.raf) cancelAnimationFrame(walk.raf);
    this.walkthrough = null;
    const pane = this.panes[walk.paneId];
    pane.element.classList.remove('walkthrough-pane');
    pane.view.overlayGroup.visible = true;
    pane.view.cameraOverlayGroup.visible = true;
    pane.rig.perspCamera.fov = 45;
    pane.rig.perspCamera.near = 0.1;
    for (const other of this.panes) {
      other.view.setWalkthroughPlayer(null);
    }
    const hud = this.querySelector('[data-walkthrough-hud]');
    hud.hidden = true;
    this.walkHudHome?.append(hud);
    this.walkHudHome = null;
    if (document.pointerLockElement) document.exitPointerLock();
    this.store.setWalkthroughActive(false);
    this.restorePaneSnapshot(this.walkSnapshot);
    this.walkSnapshot = null;
    this.updateEmptyState();
    this.updateStatusHint();
    this.store.setStatus('Exited walkthrough — previous view restored');
    this.store.recordDiagnostic('Walkthrough', 'success',
      'exited; editor cameras/layout restored');
  }

  requestWalkPointerLock() {
    const hud = this.querySelector('[data-walkthrough-hud]');
    try {
      const request = hud.requestPointerLock?.();
      // Pointer lock can be refused (iframe permissions, rapid
      // re-lock after Esc): drag-look remains as the fallback,
      // and the HUD capture prompt stays visible.
      request?.catch?.(() => {});
    } catch {
      // Same fallback as above.
    }
  }

  // [ / ] and the HUD −/+ step player scale through the
  // presets (All Preferences > Walkthrough is the setting's
  // home; this is the in-walk shortcut). Feet stay put.
  stepWalkScale(direction) {
    if (!this.walkthrough) return;
    const next = stepWalkScalePreset(
      this.walkthrough.state.scale, direction,
    );
    if (next === this.walkthrough.state.scale) return;
    this.store.setWalkScale(next); // persists via onStoreChange
  }

  updateWalkHud() {
    const walk = this.walkthrough;
    if (!walk) return;
    this.querySelector('[data-walkthrough-label]').textContent =
      walk.state.fly ? 'Walkthrough · Fly' : 'Walkthrough';
    this.querySelector('[data-walkthrough-hint]').textContent =
      walk.state.fly
        ? 'WASD fly · Space/C up/down · Shift fast · F walk · [ ] scale · Esc exit'
        : 'WASD move · mouse look · Space jump · Shift sprint · F fly · [ ] scale · Esc exit';
    this.querySelector('[data-walkthrough-scale]').textContent =
      walkScaleLabel(walk.state.scale, this.store.unitSystem);
    this.querySelector('[data-walkthrough-capture]').hidden = walk.locked;
    this.updateStatusHint();
  }

  // Point the pane's perspective rig from the player's eye:
  // orbit target one metre ahead, radius 1, so the orbit math
  // places the camera exactly at the eye.
  updateWalkCamera() {
    const walk = this.walkthrough;
    if (!walk) return;
    const pane = this.panes[walk.paneId];
    const eye = walkEyePosition(walk.state);
    const look = walkLookDirection(walk.state.yaw, walk.state.pitch);
    pane.rig.view = 'perspective';
    pane.rig.orbitTarget.set(
      eye[0] + look[0], eye[1] + look[1], eye[2] + look[2],
    );
    pane.rig.orbitRadius = 1;
    pane.rig.orbitTheta = Math.atan2(-look[0], -look[2]);
    pane.rig.orbitPhi = Math.acos(
      Math.max(-1, Math.min(1, -look[1])),
    );
    pane.rig.update();
  }

  // Player box in every pane except the walkthrough pane
  // itself, refreshed per frame so it tracks move/turn/scale
  // (and fly height) live in the stacked views.
  updateWalkPlayerOverlays() {
    const walk = this.walkthrough;
    if (!walk) return;
    const box = walkPlayerBox(walk.state);
    for (const pane of this.panes) {
      pane.view.setWalkthroughPlayer(
        pane.id === walk.paneId ? null : box,
      );
    }
  }

  walkFrame(time) {
    const walk = this.walkthrough;
    if (!walk) return;
    const dt = walk.lastTime === null
      ? 0
      : Math.min((time - walk.lastTime) / 1000, 0.1);
    walk.lastTime = time;
    const keys = walk.keys;
    const axis = (positive, negative) => (
      (positive.some((code) => keys.has(code)) ? 1 : 0)
      - (negative.some((code) => keys.has(code)) ? 1 : 0)
    );
    stepWalkthrough(walk.state, {
      forward: axis(['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown']),
      strafe: axis(['KeyD', 'ArrowRight'], ['KeyA', 'ArrowLeft']),
      up: axis(['Space'], ['KeyC', 'ControlLeft', 'ControlRight']),
      jump: keys.has('Space'),
      sprint: keys.has('ShiftLeft') || keys.has('ShiftRight'),
    }, dt, walk.triangles);
    this.updateWalkCamera();
    this.updateWalkPlayerOverlays();
    const pane = this.panes[walk.paneId];
    pane.view.rebuildGrid(); // floor grid follows the player
    pane.view.requestRender();
  }

  // Keyboard/mouse for the walkthrough, capture-phase on the
  // document so editor shortcuts (controllers, palette, pie)
  // never fire underneath. Alt+W toggles from the editor too
  // (W alone is the Move gizmo).
  wireWalkthroughInput() {
    // While walking, the stacked panes (and sidebar/menus) are
    // view-only: swallow pointer/wheel input outside the
    // walkthrough pane so nothing activates, orbits or edits
    // under the player. Capture on the app runs before pane
    // activation/controllers. HUD buttons live inside the
    // walkthrough pane, so Exit/scale still work.
    for (const type of ['pointerdown', 'wheel', 'contextmenu']) {
      this.addEventListener(type, (event) => {
        if (!this.walkthrough) return;
        const pane = this.panes[this.walkthrough.paneId];
        if (pane.element.contains(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
      }, { capture: true, passive: false });
    }
    document.addEventListener('keydown', (event) => {
      if (!this.walkthrough) {
        if (event.altKey && !event.ctrlKey && !event.metaKey
          && event.key.toLowerCase() === 'w' && !event.repeat) {
          const inField = event.composedPath().some(
            (el) => el instanceof HTMLElement
              && (el.tagName === 'SED-INPUT' || el.tagName === 'SED-SELECT'
                || el instanceof HTMLInputElement
                || el instanceof HTMLTextAreaElement),
          );
          if (inField) return;
          event.preventDefault();
          event.stopPropagation();
          this.toggleWalkthrough();
        }
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.code === 'Escape'
        || (event.altKey && event.key.toLowerCase() === 'w')) {
        this.exitWalkthrough();
        return;
      }
      if ((event.code === 'BracketLeft'
        || event.code === 'BracketRight') && !event.repeat) {
        this.stepWalkScale(event.code === 'BracketRight' ? 1 : -1);
        return;
      }
      if (event.code === 'KeyF' && !event.repeat) {
        setWalkFly(this.walkthrough.state, !this.walkthrough.state.fly);
        this.updateWalkHud();
        return;
      }
      this.walkthrough.keys.add(event.code);
    }, true);
    document.addEventListener('keyup', (event) => {
      if (!this.walkthrough) return;
      event.preventDefault();
      event.stopPropagation();
      this.walkthrough.keys.delete(event.code);
    }, true);
    window.addEventListener('blur', () => {
      this.walkthrough?.keys.clear();
    });
    document.addEventListener('pointerlockchange', () => {
      const walk = this.walkthrough;
      if (!walk) return;
      const hud = this.querySelector('[data-walkthrough-hud]');
      const wasLocked = walk.locked;
      walk.locked = document.pointerLockElement === hud;
      this.updateWalkHud();
      // Esc leaves pointer lock without a keydown: that is the
      // exit gesture. (Programmatic exit sets `exiting` first
      // and clears this.walkthrough before unlocking.)
      if (wasLocked && !walk.locked && !walk.exiting) {
        this.exitWalkthrough();
      }
    });
    document.addEventListener('mousemove', (event) => {
      const walk = this.walkthrough;
      if (!walk) return;
      if (walk.locked) {
        applyWalkLook(walk.state, event.movementX, event.movementY);
      } else if (walk.dragLook) {
        applyWalkLook(
          walk.state,
          event.clientX - walk.dragLook.x,
          event.clientY - walk.dragLook.y,
          0.005,
        );
        walk.dragLook = { x: event.clientX, y: event.clientY };
      }
    });
    const hud = this.querySelector('[data-walkthrough-hud]');
    hud.addEventListener('pointerdown', (event) => {
      const walk = this.walkthrough;
      if (!walk || walk.locked) return;
      if (event.target.closest(
        '[data-exit-walkthrough], [data-walk-scale-down], '
        + '[data-walk-scale-up]',
      )) return;
      walk.dragLook = { x: event.clientX, y: event.clientY };
      this.requestWalkPointerLock();
    });
    window.addEventListener('pointerup', () => {
      if (this.walkthrough) this.walkthrough.dragLook = null;
    });
  }

  activatePane(id, { force = false } = {}) {
    if (!this.panes[id]) return;
    const changed = this.layout.activePane !== id;
    this.layout.activePane = id;
    for (const pane of this.panes) pane.element.setActive(pane.id === id);
    // The toolbar highlight follows the active pane's view type
    // through the store, as does its Grid toggle (per-pane state).
    this.store.setView(this.panes[id].viewType);
    this.syncActiveGridToggle();
    if (changed || force) {
      this.updateStatusHint();
      this.saveLayout();
    }
  }

  setPaneView(id, viewType) {
    const pane = this.panes[id];
    if (!pane || !VIEWS.includes(viewType)) return;
    pane.viewType = viewType;
    this.layout.views[id] = viewType;
    pane.element.setViewType(viewType);
    pane.rig.setView(viewType);
    pane.view.rebuildGrid();
    pane.view.rebuildOverlay();
    pane.view.requestRender();
    // This pane may have joined/left the Perspective set the
    // other ortho panes draw cameras for.
    this.refreshPerspectiveCameraOverlays(id);
    if (id === this.layout.activePane) this.store.setView(viewType);
    this.saveLayout();
  }

  // Redraw the Perspective-camera overlay in every ortho pane
  // (except the pane whose camera just moved — it never draws
  // its own). No-op while the setting is off; toggling it goes
  // through onStoreChange, which rebuilds all panes so the
  // overlay also clears when switched off.
  refreshPerspectiveCameraOverlays(sourcePaneId = null) {
    if (!this.store.showPerspectiveCamera || !this.panes) return;
    for (const pane of this.panes) {
      if (pane.id === sourcePaneId || !pane.rig.isOrtho) continue;
      pane.view.rebuildPerspectiveCameraOverlay();
    }
  }

  // Rendering mode belongs to the pane (not its view type): changing
  // the view keeps the mode, and each pane's mode persists with the
  // layout.
  setPaneRenderMode(id, mode) {
    const pane = this.panes[id];
    if (!pane || !isRenderMode(mode)) return;
    pane.renderMode = mode;
    this.layout.renderModes[id] = mode;
    pane.element.setRenderMode(mode);
    pane.view.setRenderMode(mode);
    this.saveLayout();
  }

  // Grid visibility belongs to the pane (header toggle): ortho
  // panes draw the view-plane grid, Perspective panes the floor
  // grid. Persists with the layout.
  setPaneGridVisible(id, visible) {
    const pane = this.panes[id];
    if (!pane) return;
    const value = Boolean(visible);
    pane.gridVisible = value;
    this.layout.gridVisible[id] = value;
    pane.element.setGridVisible(value);
    pane.view.setGridVisible(value);
    if (id === this.layout.activePane) this.syncActiveGridToggle();
    this.saveLayout();
  }

  // store.grid.show mirrors the active pane so the top-bar (options bar) and
  // View-menu Grid toggles read/act on that pane. Emits 'grid'
  // (options-bar/menu re-render; onStoreChange sees the layout already
  // matches and doesn't re-apply).
  syncActiveGridToggle() {
    const show = this.layout.gridVisible[this.layout.activePane];
    if (this.store.grid.show === show) return;
    this.store.grid = { ...this.store.grid, show };
    this.store.emit('grid');
  }

  // --- separators ---------------------------------------------------------------
  buildSeparators() {
    // Horizontal separators sit between the stacked panes (after pane 0
    // and pane 1 in the column).
    [0, 1].forEach((index) => {
      const separator = document.createElement('div');
      separator.className = 'separator separator-horizontal';
      separator.dataset.separator = `row-${index}`;
      separator.setAttribute('role', 'separator');
      separator.setAttribute('aria-orientation', 'horizontal');
      separator.tabIndex = 0;
      separator.title = 'Drag to resize · double-click to equalize these two panes';
      this.panes[index].element.after(separator);
      this.wireSeparator(separator, {
        drag: (event, start) => {
          const available = this.columnEl.clientHeight - 2 * SEPARATOR_PX;
          if (available <= 0) return;
          const delta = (event.clientY - start.y) / available;
          this.layout.rowFractions = resizeRows(
            start.rowFractions, index, delta, available,
          );
          this.applyLayout();
        },
        reset: () => {
          this.layout.rowFractions = resetRowPair(this.layout.rowFractions, index);
        },
        nudge: (direction) => {
          const available = this.columnEl.clientHeight - 2 * SEPARATOR_PX;
          this.layout.rowFractions = resizeRows(
            this.layout.rowFractions, index, direction * 0.02, available,
          );
        },
      });
    });

    const columnSeparator = this.querySelector('[data-separator="column"]');
    this.wireSeparator(columnSeparator, {
      drag: (event) => {
        const rect = this.layoutEl.getBoundingClientRect();
        const available = rect.width - SEPARATOR_PX;
        if (available <= 0) return;
        const offset = event.clientX - rect.left - SEPARATOR_PX / 2;
        this.layout.columnFraction = clampColumnFraction(offset / available, available);
        this.applyLayout();
      },
      reset: () => { this.layout.columnFraction = resetColumnFraction(); },
      nudge: (direction) => {
        const available = this.layoutEl.clientWidth - SEPARATOR_PX;
        this.layout.columnFraction = clampColumnFraction(
          this.layout.columnFraction + direction * 0.02, available,
        );
      },
    });
  }

  // Shared separator behaviour: drag to resize, double-click to reset,
  // arrow keys to nudge (Enter resets) when focused.
  wireSeparator(separator, { drag, reset, nudge }) {
    let lastPointerDown = 0;
    separator.addEventListener('pointerdown', (event) => {
      separator.focus();
      // Double-click reset, detected manually: preventDefault-free
      // pointer handling plus capture makes the native dblclick
      // unreliable here. The dblclick listener below is a backstop;
      // both resets are idempotent.
      const now = performance.now();
      if (now - lastPointerDown < 450) {
        lastPointerDown = 0;
        reset();
        this.applyLayout();
        this.saveLayout();
        return;
      }
      lastPointerDown = now;
      separator.setPointerCapture(event.pointerId);
      const start = {
        x: event.clientX,
        y: event.clientY,
        rowFractions: [...this.layout.rowFractions],
      };
      const onMove = (moveEvent) => drag(moveEvent, start);
      const onUp = () => {
        separator.removeEventListener('pointermove', onMove);
        separator.removeEventListener('pointerup', onUp);
        separator.removeEventListener('pointercancel', onUp);
        this.saveLayout();
      };
      separator.addEventListener('pointermove', onMove);
      separator.addEventListener('pointerup', onUp);
      separator.addEventListener('pointercancel', onUp);
    });
    separator.addEventListener('dblclick', () => {
      reset();
      this.applyLayout();
      this.saveLayout();
    });
    separator.addEventListener('keydown', (event) => {
      const horizontal = separator.getAttribute('aria-orientation') === 'horizontal';
      const keys = horizontal
        ? { ArrowUp: -1, ArrowDown: 1 }
        : { ArrowLeft: -1, ArrowRight: 1 };
      if (event.key in keys) {
        event.preventDefault();
        nudge(keys[event.key]);
        this.applyLayout();
        this.saveLayout();
      } else if (event.key === 'Enter') {
        event.preventDefault();
        reset();
        this.applyLayout();
        this.saveLayout();
      }
    });
  }

  // Fractions become flex-grow shares (basis 0), so pane sizes stay
  // proportional when the window resizes. Each pane's ResizeObserver
  // then resizes its renderer/camera.
  applyLayout() {
    // Stored fractions are clamped to the current area for display, so a
    // layout saved on a big screen can't crush a pane on a small one;
    // the stored values themselves are left alone.
    const columnFraction = clampColumnFraction(
      this.layout.columnFraction, this.layoutEl.clientWidth - SEPARATOR_PX,
    );
    const rowFractions = clampRowFractions(
      this.layout.rowFractions, this.columnEl.clientHeight - 2 * SEPARATOR_PX,
    );
    this.columnEl.style.flex = `${columnFraction} 1 0px`;
    this.panes[3].element.style.flex = `${1 - columnFraction} 1 0px`;
    rowFractions.forEach((fraction, i) => {
      this.panes[i].element.style.flex = `${fraction} 1 0px`;
    });
  }

  saveLayout() {
    try {
      localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(this.layout));
    } catch {
      // Storage full/blocked: layout just won't persist.
    }
  }

  // --- store changes --------------------------------------------------------------
  onStoreChange(kind) {
    if (kind === 'view') {
      this.updateStatusHint();
    } else if (kind === 'mode') {
      for (const pane of this.panes) pane.view.rebuild();
      this.updateStatusHint();
    } else if (kind === 'cleave' || kind === 'inset') {
      this.updateStatusHint();
    } else if (kind === 'scene' || kind === 'selection') {
      // Every scene change autosaves (debounced in Autosaver);
      // import/undo/redo emit 'scene' too, so they persist as well.
      if (kind === 'scene') {
        if (!this.suppressAutosave) this.autosaver.schedule();
        this.updateEmptyState();
      }
      for (const pane of this.panes) pane.view.rebuild();
    } else if (kind === 'grid') {
      // Top-bar/View-menu Grid toggles store.grid.show: apply it
      // to the active pane (pane-header toggles set the layout
      // first, so they don't trip this). Spotlight preference
      // persists alongside.
      if (this.store.grid.show
        !== this.layout.gridVisible[this.layout.activePane]) {
        this.setPaneGridVisible(
          this.layout.activePane, this.store.grid.show,
        );
      }
      if (this.layout.spotlightGrid !== this.store.spotlightGrid) {
        this.layout.spotlightGrid = this.store.spotlightGrid;
        this.saveLayout();
      }
      if (JSON.stringify(this.layout.gridSettings)
        !== JSON.stringify(this.store.gridSettings)) {
        this.layout.gridSettings = this.store.gridSettings;
        this.saveLayout();
      }
      for (const pane of this.panes) pane.view.rebuildGrid();
    } else if (kind === 'appearance') {
      // Ghost presentation persists with the layout and live-
      // applies: every pane rebuilds its model materials.
      if (JSON.stringify(this.layout.ghostSettings)
        !== JSON.stringify(this.store.ghostSettings)) {
        this.layout.ghostSettings = this.store.ghostSettings;
        this.saveLayout();
      }
      for (const pane of this.panes) pane.view.rebuild();
    } else if (kind === 'gizmo' || kind === 'pivot') {
      this.updateStatusHint();
      // Pivot persists with the layout (editor state, not scene
      // JSON); marker + rotate/scale gizmo redraw everywhere.
      if (kind === 'pivot'
        && JSON.stringify(this.layout.pivot)
          !== JSON.stringify(this.store.pivot)) {
        this.layout.pivot = this.store.pivot;
        this.saveLayout();
      }
      for (const pane of this.panes) {
        pane.view.rebuildOverlay();
        pane.view.requestRender();
      }
    } else if (kind === 'normals') {
      this.layout.showNormals = this.store.showNormals;
      this.saveLayout();
      for (const pane of this.panes) {
        pane.view.rebuildOverlay();
        pane.view.requestRender();
      }
    } else if (kind === 'perspective-camera') {
      this.layout.showPerspectiveCamera = this.store.showPerspectiveCamera;
      this.saveLayout();
      for (const pane of this.panes) {
        pane.view.rebuildPerspectiveCameraOverlay();
      }
    } else if (kind === 'outliner') {
      // Nest-instances setting persists with the layout; the
      // outliner itself re-renders from the same event.
      this.layout.nestInstancesInOutliner =
        this.store.nestInstancesInOutliner;
      this.layout.autoExpandLibrarySubtrees =
        this.store.autoExpandLibrarySubtrees;
      this.saveLayout();
    } else if (kind === 'diagnostics') {
      // Settings persist with the layout; entries/open state don't.
      if (JSON.stringify(this.layout.diagnosticSettings)
        !== JSON.stringify(this.store.diagnosticSettings)) {
        this.layout.diagnosticSettings = this.store.diagnosticSettings;
        this.saveLayout();
      }
    } else if (kind === 'isolation') {
      this.updateIsolationBanner();
      this.updateStatusHint();
      if (this.store.isolation) {
        for (const pane of this.panes) pane.view.rebuild();
      } else {
        // Exit (toggle/banner/Escape) or New/Import clearing:
        // restore pre-isolation cameras/layout exactly.
        this.restoreIsolationView();
      }
    } else if (kind === 'walkthrough') {
      // Player scale persists with the layout; changing it in
      // All Preferences or via HUD/[ ] rescales a live walk
      // in place (feet stay), near plane included.
      if (this.layout.walkScale !== this.store.walkScale) {
        this.layout.walkScale = this.store.walkScale;
        this.saveLayout();
        if (this.walkthrough) {
          setWalkScale(this.walkthrough.state, this.store.walkScale);
          const pane = this.panes[this.walkthrough.paneId];
          pane.rig.perspCamera.near = Math.max(
            0.001, 0.05 * this.store.walkScale,
          );
          this.updateWalkHud();
          this.updateWalkCamera();
          pane.view.requestRender();
          this.store.setStatus(
            `Walkthrough — ${walkScaleLabel(this.store.walkScale, this.store.unitSystem)}`,
          );
        }
      }
      this.updateStatusHint();
    } else if (kind === 'units') {
      // Unit system persists with the layout; inspector, tool
      // options and preferences re-render from the same event.
      // Scene values are untouched (always metres internally).
      if (this.layout.unitSystem !== this.store.unitSystem) {
        this.layout.unitSystem = this.store.unitSystem;
        this.saveLayout();
      }
      this.updateWalkHud();
    } else if (kind === 'status') {
      this.updateStatus(this.store.status);
    }
  }

  // Empty-scene starter prompt: shown by Perspective panes
  // while the scene has no objects/reference planes; the first
  // content added (or imported/undone back) hides it.
  updateEmptyState() {
    if (!this.panes) return;
    const empty = isSceneEmpty(this.store.scene);
    for (const pane of this.panes) pane.element.setEmptyScene(empty);
  }

  updateStatus(text) {
    this.querySelector('[data-status]').textContent = text;
  }

  // Persistent contextual hint at the right of the status bar
  // (current tool + main modifier); transient messages keep
  // the left and never overwrite it.
  updateStatusHint() {
    const el = this.querySelector('[data-status-hint]');
    if (!el || !this.store) return;
    el.textContent = statusHintFor({
      mode: this.store.mode,
      gizmoMode: this.store.gizmoMode,
      cleaveArmed: this.store.cleaveArmed,
      cleavePointPlaced: Boolean(this.store.cleavePoint),
      insetArmed: Boolean(this.store.insetArmed),
      isolated: Boolean(this.store.isolation),
      walkthrough: Boolean(this.walkthrough),
      walkFly: Boolean(this.walkthrough?.state.fly),
    });
  }


  // Record a command as most-recent for the palette (persisted
  // with the layout). The palette itself is not recorded.
  recordRecentCommand(id) {
    if (!id || id === 'command-palette') return;
    this.layout.recentCommands = recordRecentCommand(
      this.layout.recentCommands, id,
    );
    const palette = this.querySelector('command-palette');
    if (palette) palette.recentIds = this.layout.recentCommands;
    this.saveLayout();
  }

  // Single dispatch for menu-bar and command-palette commands:
  // record the recent, then execute. Import / Add Reference
  // need the menu bar's file pickers, so they route through its
  // activate(); their recents record when a file arrives.
  runMenuCommand(id) {
    if (id === 'import-scene' || id === 'add-reference'
      || id === 'import-library-items') {
      this.querySelector('sed-menu-bar')?.activate(id);
      return;
    }
    this.recordRecentCommand(id);
    this.onMenuAction(id);
  }

  // Menu bar actions (menu-model.js ids). Import / reference
  // image arrive as their own events after the file picker.
  onMenuAction(id) {
    const store = this.store;
    const actions = {
      scenes: () => this.openScenesDialog(),
      'new-scene': () => this.newSceneInLibrary(),
      'export-scene': () => this.exportScene(),
      'export-glb': () => this.exportGlb(),
      'export-library-item': () => this.openLibraryExport(),
      'add-library-variant': () => this.openLibraryExport(true),
      'insert-from-library': () => {
        this.querySelector('library-dialog').items = this.libraryItems;
        this.querySelector('library-dialog').openPicker();
      },
      undo: () => store.undo(),
      redo: () => store.redo(),
      duplicate: () => store.duplicateSelected(),
      'duplicate-linked': () => store.duplicateLinkedSelected(),
      'make-single-user': () => store.makeSingleUserSelected(),
      delete: () => store.deleteSelected(),
      'copy-texture': () => store.copyTexture(),
      'paste-texture': () => store.pasteTexture(),
      'lock-selection': () => store.lockSelection(),
      'unlock-all': () => store.unlockAll(),
      group: () => store.groupSelected(),
      ungroup: () => store.ungroupSelected(),
      'merge-weld': () => store.mergeAndWeldSelected(),
      union: () => store.unionSelected(),
      'boolean-union': () => store.unionSelected(),
      cleanup: () => store.cleanupSelected(),
      'model-cleanup': () => store.cleanupSelected(),
      'align-center': () => store.alignSelectedInView('center'),
      'align-horizontal-min': () => store.alignSelectedInView('horizontal-min'),
      'align-horizontal-center': () => store.alignSelectedInView('horizontal-center'),
      'align-horizontal-max': () => store.alignSelectedInView('horizontal-max'),
      'align-vertical-min': () => store.alignSelectedInView('vertical-min'),
      'align-vertical-center': () => store.alignSelectedInView('vertical-center'),
      'align-vertical-max': () => store.alignSelectedInView('vertical-max'),
      'distribute-horizontal': () => store.distributeSelectedInView('horizontal'),
      'distribute-vertical': () => store.distributeSelectedInView('vertical'),
      'add-box': () => store.addBox(),
      'add-sphere': () => store.addSphere(),
      'add-cylinder': () => store.addCylinder(),
      'add-plane': () => store.addPlane(),
      'add-circle': () => store.addCircle(),
      'add-adult-figure': () => store.addAdultFigure(),
      'add-child-figure': () => store.addChildFigure(),
      'wall-in': () => this.querySelector('wall-in-dialog').open(),
      cleave: () => store.toggleCleave(),
      inset: () => (store.insetArmed ? store.commitInset() : store.armInset()),
      extrude: () => store.extrudeSelectedFace(),
      'split-face': () => store.splitSelectedFace(),
      'create-face': () => store.createFaceFromSelection(),
      'join-faces': () => store.joinSelectedFaces(),
      'bake-mask': () => {
        const [selectedId] = store.selection.nodes;
        const node = store.scene.nodes[selectedId];
        if (node && !['reference', 'figure'].includes(node.kind) && node.maskFor) store.bakeMask(selectedId);
        else if (node) store.bakeAllMasks(selectedId);
      },
      'bake-intersection': () => {
        const [selectedId] = store.selection.nodes;
        const node = store.scene.nodes[selectedId];
        if (node && !['reference', 'figure'].includes(node.kind) && node.intersectFor) {
          store.bakeIntersection(selectedId);
        } else if (node) store.bakeAllIntersections(selectedId);
      },
      'apply-rotation': () => store.applyTransformsSelected('rotation'),
      'apply-position': () => store.applyTransformsSelected('position'),
      'apply-all': () => store.applyTransformsSelected('all'),
      'toggle-pivot': () => store.togglePivot(),
      'pivot-to-centroid': () => store.setPivotToSelectionCentroid(),
      'pivot-reset': () => store.resetPivot(),
      'set-origin-to-pivot': () => store.setOriginToPivotSelected(),
      'flip-faces': () => store.flipFacesSelected(),
      'recalculate-outside': () => store.recalculateOutsideSelected(),
      frame: () => this.activePane().controller.frame(),
      'command-palette': () => this.querySelector('command-palette').toggle(),
      'pie-menu': () => this.querySelector('pie-menu').open(
        window.innerWidth / 2, window.innerHeight / 2,
      ),
      'toggle-walkthrough': () => this.toggleWalkthrough(),
      'toggle-isolation': () => this.toggleIsolation(),
      're-isolate': () => this.reIsolateSelection(),
      'toggle-normals': () => store.setShowNormals(!store.showNormals),
      'toggle-perspective-camera': () => store.setShowPerspectiveCamera(
        !store.showPerspectiveCamera,
      ),
      'toggle-nest-instances': () => store.setNestInstancesInOutliner(
        !store.nestInstancesInOutliner,
      ),
      'toggle-grid': () => store.setGrid({ show: store.grid.show === false }),
      'toggle-snap': () => store.setGrid({ snap: !store.grid.snap }),
      'layout-reset': () => this.resetLayout(),
      'toggle-diagnostics': () => store.setDiagnosticsOpen(
        !store.diagnosticsOpen,
      ),
      'toggle-spotlight-grid': () => store.setSpotlightGrid(!store.spotlightGrid),
      'all-preferences': () => this.querySelector('preferences-dialog').open('grid'),
      // theme-dark is already active; theme-light is disabled.
    };
    actions[id]?.();
  }

  // View > Reset Layout: default pane views/render modes/grid
  // visibility/separators/active pane. Normals, perspective-
  // camera overlay, spotlight
  // preference + scene are untouched.
  resetLayout() {
    this.layout = {
      ...this.layout,
      views: [...DEFAULT_LAYOUT.views],
      renderModes: [...DEFAULT_LAYOUT.renderModes],
      gridVisible: [...DEFAULT_LAYOUT.gridVisible],
      columnFraction: DEFAULT_LAYOUT.columnFraction,
      rowFractions: [...DEFAULT_LAYOUT.rowFractions],
      activePane: DEFAULT_LAYOUT.activePane,
    };
    this.panes.forEach((pane, id) => {
      this.setPaneView(id, this.layout.views[id]);
      this.setPaneRenderMode(id, this.layout.renderModes[id]);
      this.setPaneGridVisible(id, this.layout.gridVisible[id]);
    });
    this.applyLayout();
    this.activatePane(this.layout.activePane, { force: true });
    this.saveLayout();
    this.store.setStatus('Layout reset');
  }

  // --- multi-scene library ------------------------------------------------
  updateCurrentSceneLabel() {
    const name = this.sceneLibrary?.current?.name ?? '';
    const el = this.querySelector('[data-current-scene]');
    if (el) el.textContent = name;
    document.title = name ? `SED — ${name}` : 'SED';
  }

  async refreshScenesDialog() {
    const dialog = this.querySelector('scenes-dialog');
    if (!dialog || !this.sceneLibrary) return;
    dialog.data = {
      scenes: this.sceneLibrary.records,
      currentId: this.sceneLibrary.currentId,
      usage: await storageEstimate(this.sceneLibrary),
      backend: this.sceneLibrary.backend,
    };
  }

  async openScenesDialog() {
    await this.sceneLibrary.refresh();
    await this.refreshScenesDialog();
    this.querySelector('scenes-dialog').open();
  }

  // Force-save the open scene into its library record now
  // (switch/new/import save the current scene first). Returns
  // false when the save failed, so callers can abort the switch
  // instead of losing edits.
  async saveCurrentScene() {
    this.autosaver.pending = false;
    if (this.autosaver.timer !== null) {
      clearTimeout(this.autosaver.timer);
      this.autosaver.timer = null;
    }
    try {
      await this.sceneLibrary.saveCurrent(this.store.exportScene());
      this.refreshScenesDialog();
      return true;
    } catch (error) {
      this.store.setStatus(`Could not save current scene: ${error.message}`);
      this.store.recordDiagnostic('Scene save', 'failed', error.message);
      return false;
    }
  }

  // Load a library record into the editor (history reset via
  // replaceScene so undo never crosses scenes).
  async loadLibraryScene(id, status) {
    const { record, scene, repairSummary } =
      await this.sceneLibrary.open(id);
    this.suppressAutosave = true;
    try {
      this.store.replaceScene(scene, {
        status: repairSummary
          ? `${status} — hierarchy repaired: ${repairSummary}`
          : status,
        diagnostic: {
          label: 'Open scene',
          detail: `${record.name} [${record.id}]`
            + (repairSummary ? `; repaired: ${repairSummary}` : ''),
        },
      });
    } finally {
      this.suppressAutosave = false;
    }
    this.updateCurrentSceneLabel();
    this.refreshScenesDialog();
    this.activePane().controller.frame({
      announce: false, useSelection: false,
    });
    if (repairSummary) {
      this.autosaver.schedule();
      this.autosaver.flush();
    }
    return record;
  }

  async switchToScene(id) {
    if (id === this.sceneLibrary.currentId) return;
    if (!await this.saveCurrentScene()) return;
    try {
      const record = this.sceneLibrary.records
        .find((r) => r.id === id);
      await this.loadLibraryScene(
        id, `Scene “${record?.name ?? ''}”`,
      );
    } catch (error) {
      this.store.setStatus(`Could not open scene: ${error.message}`);
      this.store.recordDiagnostic('Open scene', 'failed', error.message);
    }
  }

  async newSceneInLibrary() {
    if (!await this.saveCurrentScene()) return;
    try {
      const record = await this.sceneLibrary.create(
        'Untitled scene', serializeScene(createStarterScene()),
      );
      await this.loadLibraryScene(
        record.id, `New scene “${record.name}”`,
      );
    } catch (error) {
      this.store.setStatus(`Could not create scene: ${error.message}`);
    }
  }

  async duplicateScene(id) {
    if (id === this.sceneLibrary.currentId
      && !await this.saveCurrentScene()) return;
    try {
      const record = await this.sceneLibrary.duplicate(id);
      this.store.setStatus(`Duplicated as “${record.name}”`);
      this.refreshScenesDialog();
    } catch (error) {
      this.store.setStatus(`Duplicate failed: ${error.message}`);
    }
  }

  async renameScene(id, name) {
    try {
      const record = await this.sceneLibrary.rename(id, name);
      this.store.setStatus(`Scene renamed to “${record.name}”`);
      this.updateCurrentSceneLabel();
      this.refreshScenesDialog();
    } catch (error) {
      this.store.setStatus(`Rename failed: ${error.message}`);
      this.refreshScenesDialog();
    }
  }

  async deleteScene(id) {
    const record = this.sceneLibrary.records.find((r) => r.id === id);
    const wasCurrent = id === this.sceneLibrary.currentId;
    try {
      await this.sceneLibrary.remove(id);
      this.store.recordDiagnostic('Delete scene', 'success',
        record?.name ?? id);
      if (wasCurrent) {
        const next = this.sceneLibrary.records[0];
        if (next) {
          await this.loadLibraryScene(
            next.id, `Deleted “${record.name}” — scene “${next.name}”`,
          );
        } else {
          const fresh = await this.sceneLibrary.create(
            'Untitled scene', serializeScene(createStarterScene()),
          );
          await this.loadLibraryScene(
            fresh.id, `Deleted “${record.name}” — new scene`,
          );
        }
      } else {
        this.store.setStatus(`Deleted “${record?.name ?? 'scene'}”`);
        this.refreshScenesDialog();
      }
    } catch (error) {
      this.store.setStatus(`Delete failed: ${error.message}`);
    }
  }

  async exportLibraryScene(id) {
    try {
      if (id === this.sceneLibrary.currentId) {
        if (!await this.saveCurrentScene()) return;
      }
      const record = id === this.sceneLibrary.currentId
        ? this.sceneLibrary.current
        : await this.sceneLibrary.adapter.get(id);
      if (!record) throw new Error('Scene not found');
      const filename = `${slugifyLibraryId(record.name) || 'sed-scene'}.json`;
      this.downloadJson(
        filename,
        JSON.stringify(JSON.parse(record.sceneJson), null, 2),
      );
      this.store.setStatus(`Exported “${record.name}” as ${filename}`);
      this.store.recordDiagnostic('Export scene', 'success',
        `${record.name} exported as ${filename}`);
    } catch (error) {
      this.store.setStatus(`Export failed: ${error.message}`);
    }
  }

  // File > Import…: the imported file becomes a NEW named scene
  // in the library (previous scene saved first and kept), so
  // editing an object file never overwrites the main scene.
  async importSceneAsNew({ text, name }) {
    if (!await this.saveCurrentScene()) return;
    try {
      this.store.setStatus(`Import scene: parsing ${name ?? 'file'}…`);
      this.suppressAutosave = true;
      try {
        this.store.importScene(text);
      } finally {
        this.suppressAutosave = false;
      }
      const baseName = (name ?? 'Imported scene')
        .replace(/\.json$/i, '').trim() || 'Imported scene';
      const record = await this.sceneLibrary.create(
        baseName, this.store.exportScene(),
      );
      await this.loadLibraryScene(
        record.id, `Imported as scene “${record.name}”`,
      );
      this.store.recordDiagnostic('Import scene', 'success',
        `parsed and loaded ${name ?? 'file'} as “${record.name}”`);
    } catch (error) {
      this.store.setStatus(`Import failed: ${error.message}`);
      this.store.recordDiagnostic('Import scene', 'failed', error.message);
    }
  }

  downloadJson(filename, text) {
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
  }

  // Export/Add Variant prompt, prefilled from the item being
  // re-exported (editing scene or placed instance) or the
  // selection name.
  openLibraryExport(addVariant = false) {
    const store = this.store;
    if (!store.canExportLibraryItem()) {
      store.setStatus('Select one object or group first, '
        + 'then Export Library Item');
      return;
    }
    const source = store.libraryExportSource();
    const existing = source?.instanceId
      ? store.scene.nodes[source.instanceId].library.metadata
      : store.scene.librarySource?.item.metadata;
    const rootName = source?.rootId
      ? store.scene.nodes[source.rootId]?.name : null;
    this.querySelector('library-dialog').items = this.libraryItems;
    this.querySelector('library-dialog').openExport({
      name: existing?.name ?? rootName ?? '',
      category: existing?.category ?? '',
      tags: existing?.tags ?? [],
      description: existing?.description ?? '',
      variantName: addVariant ? '' : 'Default',
    });
  }

  exportScene() {
    const blob = new Blob([this.store.exportScene()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${slugifyLibraryId(this.sceneLibrary?.current?.name ?? '') || 'sed-scene'}.json`;
    link.click();
    URL.revokeObjectURL(url);
    this.store.setStatus('Scene exported as JSON');
    this.store.recordDiagnostic('Export scene', 'success',
      `${Object.keys(this.store.scene.nodes).length} node(s) `
      + 'exported as sed-scene.json');
  }

  // File > Export GLB: binary glTF 2.0 of the visible raw
  // objects (Ghost/Off, reference planes and figures excluded, masks
  // uncut — see src/model/gltf-export.js).
  exportGlb() {
    const { bytes, summary } = buildGlbExport(this.store.scene);
    const blob = new Blob([bytes], { type: 'model/gltf-binary' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'sed-scene.glb';
    link.click();
    URL.revokeObjectURL(url);
    const excluded = summary.excludedHidden + summary.excludedReferences
      + summary.excludedFigures;
    this.store.setStatus(
      `Exported GLB: ${summary.objects} object(s), `
      + `${summary.triangles} triangle(s)`
      + (excluded ? ` (${excluded} hidden/reference/figure item(s) excluded)` : ''),
    );
    this.store.recordDiagnostic('Export GLB', 'success',
      `${summary.objects} object(s) in ${summary.groups} group(s), `
      + `${summary.meshes} mesh(es), ${summary.materials} material(s), `
      + `${summary.triangles} triangle(s), ${bytes.length} byte(s) `
      + 'exported as sed-scene.glb'
      + (excluded
        ? `; excluded ${summary.excludedHidden} Ghost/Off object(s) and `
          + `${summary.excludedReferences} reference plane(s) and `
          + `${summary.excludedFigures} figure(s)`
        : ''));
  }
}
