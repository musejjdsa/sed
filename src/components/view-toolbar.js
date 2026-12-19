// <view-toolbar> — the top bar: menu bar (File/Edit/Model/View/
// Preferences, see menu-bar.js), edit-mode icons, transform gizmo
// tools, and grid snap/show + cell size. View direction and
// render style live on each pane's header; export/import, undo,
// normals and add-primitive actions live in the menus.

import { MODE_ICONS, GIZMO_ICONS } from './icons.js';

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
  set store(store) {
    this._store = store;
    store.addEventListener('change', ({ detail }) => {
      if (!['mode', 'gizmo', 'grid'].includes(detail.kind)) return;
      // Don't clobber grid controls while they're being used
      // (re-creating them would drop focus mid-toggle/edit).
      if (detail.kind === 'grid' && this.contains(document.activeElement)
        && ['SED-INPUT', 'SED-CHECKBOX']
          .includes(document.activeElement?.tagName)) return;
      this.render();
    });
    this.render();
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
  }
}
