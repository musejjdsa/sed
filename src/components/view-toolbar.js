// <view-toolbar> — the top bar: menu bar (File/Edit/Model/View/
// Preferences, see menu-bar.js), edit-mode icons, transform gizmo
// tools, and grid snap/show + cell size. View direction and
// render style live on each pane's header; export/import, undo,
// normals and add-primitive actions live in the menus.

import { MODE_ICONS, GIZMO_ICONS, GRID_ICON } from './icons.js';
import {
  gridSettingsFormHtml, wireGridSettingsForm,
} from './grid-settings-form.js';

const MODES = [
  ['object', 'Object', 'O'],
  ['vertex', 'Vertex', 'V'],
  ['edge', 'Edge', 'E'],
  ['face', 'Face', 'A'],
];

const GIZMOS = [
  ['select', 'Select', 'Q', null],
  ['move', 'Move', 'W', 'move'],
  ['rotate', 'Rotate', 'R', 'rotate'],
  ['scale', 'Scale', 'T', 'scale'],
];

export class ViewToolbar extends HTMLElement {
  constructor() {
    super();
    this._gridOpen = false;
    // Popover dismissal: Escape or a click outside the toolbar's
    // grid group. Registered once; render() only swaps innerHTML.
    this._onDocPointer = (event) => {
      if (!this._gridOpen) return;
      if (event.target.closest?.('.grid-settings-wrap')) return;
      this._gridOpen = false;
      this.render();
    };
    this._onDocKey = (event) => {
      if (this._gridOpen && event.key === 'Escape') {
        this._gridOpen = false;
        this.render();
        this.querySelector('[data-grid-settings]')?.focus();
      }
    };
  }

  connectedCallback() {
    document.addEventListener('pointerdown', this._onDocPointer);
    document.addEventListener('keydown', this._onDocKey);
  }

  disconnectedCallback() {
    document.removeEventListener('pointerdown', this._onDocPointer);
    document.removeEventListener('keydown', this._onDocKey);
  }

  set store(store) {
    this._store = store;
    store.addEventListener('change', ({ detail }) => {
      if (!['mode', 'gizmo', 'grid'].includes(detail.kind)) return;
      // Don't clobber grid controls while they're being used
      // (re-creating them would drop focus mid-toggle/edit).
      if (detail.kind === 'grid' && this.contains(document.activeElement)
        && (['SED-INPUT', 'SED-CHECKBOX', 'SED-SLIDER']
          .includes(document.activeElement?.tagName)
          || document.activeElement?.closest?.('.grid-popover'))) return;
      this.render();
    });
    this.render();
  }

  gridPopover(store) {
    if (!this._gridOpen) return '';
    return `
    <div class="grid-popover" role="dialog" aria-label="Grid settings">
      <div class="grid-pop-title">Grid</div>
      ${gridSettingsFormHtml(store)}
    </div>`;
  }

  render() {
    const store = this._store;
    if (!store) return;
    const modeButtons = MODES.map(([mode, label, key]) => `
      <sed-tooltip text="${label} mode (${key})">
        <sed-button toggle data-mode="${mode}"
          ${store.mode === mode ? 'pressed' : ''}
          aria-label="${label} mode (key ${key})">${MODE_ICONS[mode]}<kbd>${key}</kbd></sed-button>
      </sed-tooltip>`).join('');
    const gizmoButtons = GIZMOS.map(([icon, label, key, gizmoMode]) => `
      <sed-tooltip text="${label} gizmo (${key})">
        <sed-button toggle data-gizmo="${gizmoMode ?? ''}"
          ${store.gizmoMode === gizmoMode ? 'pressed' : ''}
          aria-label="${label} gizmo (key ${key})">${GIZMO_ICONS[icon]}<kbd>${key}</kbd></sed-button>
      </sed-tooltip>`).join('');
    this.innerHTML = `
      <sed-menu-bar></sed-menu-bar>
      <div class="toolbar-group" role="group" aria-label="Edit mode">${modeButtons}</div>
      <div class="toolbar-group" role="group" aria-label="Transform">${gizmoButtons}</div>
      <div class="toolbar-group toolbar-grid" role="group" aria-label="Grid">
        <sed-checkbox data-grid-show ${store.grid.show !== false ? 'checked' : ''}
          title="Show grid in active pane">Grid</sed-checkbox>
        <sed-checkbox data-grid-snap ${store.grid.snap ? 'checked' : ''}
          title="Snap dragging to grid">Snap</sed-checkbox>
        <label class="toolbar-cell" title="Grid cell size (m)">
          <sed-input type="number" min="0.05" step="0.25" data-grid-cell
            aria-label="Grid cell size (m)" value="${store.grid.cell}"></sed-input>
          <span>m</span>
        </label>
        <span class="grid-settings-wrap">
          <sed-tooltip text="Grid settings">
            <sed-button toggle data-grid-settings
              ${this._gridOpen ? 'pressed' : ''}
              aria-haspopup="dialog" aria-expanded="${this._gridOpen}"
              aria-label="Grid settings">${GRID_ICON}</sed-button>
          </sed-tooltip>
          ${this.gridPopover(store)}
        </span>
      </div>`;
    // The menu bar is re-created with the toolbar; hand it the
    // store (its setter renders + subscribes).
    this.querySelector('sed-menu-bar').store = store;
    this.querySelectorAll('[data-mode]').forEach((button) => {
      button.addEventListener('click', () => store.setMode(button.dataset.mode));
    });
    this.querySelectorAll('[data-gizmo]').forEach((button) => {
      button.addEventListener('click', () => {
        store.setGizmoMode(button.dataset.gizmo || null);
      });
    });
    this.querySelector('[data-grid-show]').addEventListener('change', (event) => {
      store.setGrid({ show: event.target.checked });
    });
    this.querySelector('[data-grid-snap]').addEventListener('change', (event) => {
      store.setGrid({ snap: event.target.checked });
    });
    this.querySelector('[data-grid-cell]').addEventListener('change', (event) => {
      const value = Number.parseFloat(event.target.value);
      if (Number.isFinite(value) && value > 0) store.setGrid({ cell: value });
      else event.target.value = store.grid.cell;
    });
    this.querySelector('[data-grid-settings]').addEventListener('click', () => {
      this._gridOpen = !this._gridOpen;
      this.render();
      if (this._gridOpen) {
        this.querySelector('[data-gs-cell]')?.focus();
      }
    });
    this.wireGridPopover(store);
  }

  // Live-apply wiring lives in grid-settings-form.js, shared
  // with Preferences > All Preferences > Grid.
  wireGridPopover(store) {
    wireGridSettingsForm(this.querySelector('.grid-popover'), store, {
      onRerender: () => this.render(),
    });
  }
}
