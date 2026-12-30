// <view-toolbar> — the top bar: menu bar (File/Edit/Model/View/
// Preferences, see menu-bar.js), edit-mode icons and transform
// gizmo tools. View direction and render style live on each
// pane's header; grid show/snap/cell/settings live in the
// contextual tool options bar under this bar
// (tool-options-bar.js); export/import, undo, normals and
// add-primitive actions live in the menus.

import { MODE_ICONS, GIZMO_ICONS, PLAY_ICON } from './icons.js';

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
      if (!['mode', 'gizmo', 'walkthrough'].includes(detail.kind)) return;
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
      <div class="toolbar-group" role="group" aria-label="Walkthrough">
        <sed-tooltip text="Walkthrough (Alt+W)">
          <sed-button toggle data-walkthrough
            ${store.walkthroughActive ? 'pressed' : ''}
            aria-label="Walkthrough (Alt+W)">${PLAY_ICON}Play</sed-button>
        </sed-tooltip>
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
    // Play drops into the scene first-person; modeler-app owns
    // the walkthrough, reached via the same menu command so
    // recents/palette stay consistent.
    this.querySelector('[data-walkthrough]')
      .addEventListener('click', () => {
        this.dispatchEvent(new CustomEvent('menu-action', {
          bubbles: true, composed: true,
          detail: { id: 'toggle-walkthrough' },
        }));
      });
  }
}
