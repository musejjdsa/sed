// <view-toolbar> — the top bar: menu bar (File/Edit/Model/View/
// Preferences, see menu-bar.js), edit-mode icons, transform gizmo
// tools, and grid snap/show + cell size. View direction and
// render style live on each pane's header; export/import, undo,
// normals and add-primitive actions live in the menus.

import { MODE_ICONS, GIZMO_ICONS, GRID_ICON } from './icons.js';
import { escapeHtml } from './escape-html.js';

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
    const cfg = store.gridSettings;
    const pct = (v) => `${Math.round(v * 100)}%`;
    const colorRow = (field, label, value) => `
      <label class="grid-pop-row">
        <span>${label}</span>
        <span class="material-color-row">
          <input type="color" data-gs-color="${field}"
            aria-label="${label} colour" value="${escapeHtml(value)}">
          <span class="material-color-value">${escapeHtml(value)}</span>
        </span>
      </label>`;
    const opacityRow = (field, label, value) => `
      <label class="grid-pop-row">
        <span>${label} <span data-gs-out="${field}">${pct(value)}</span></span>
        <sed-slider min="0" max="1" step="0.01" data-gs-opacity="${field}"
          aria-label="${label}" value="${value}"></sed-slider>
      </label>`;
    return `
    <div class="grid-popover" role="dialog" aria-label="Grid settings">
      <div class="grid-pop-title">Grid</div>
      <label class="grid-pop-row"><span>Cell (m)</span>
        <sed-input type="number" min="0.05" step="0.05" data-gs-cell
          aria-label="Grid cell size (m)" value="${store.grid.cell}"></sed-input>
      </label>
      <label class="grid-pop-row"><span>Major every</span>
        <sed-input type="number" min="1" max="50" step="1" data-gs-major-every
          aria-label="Major line every N cells" value="${cfg.majorEvery}"></sed-input>
      </label>
      <sed-checkbox data-gs-snap ${store.grid.snap ? 'checked' : ''}>Snap to grid</sed-checkbox>
      <sed-checkbox data-gs-spotlight ${store.spotlightGrid ? 'checked' : ''}>Spotlight grid (Perspective)</sed-checkbox>
      ${colorRow('minorColor', 'Minor', cfg.minorColor)}
      ${opacityRow('minorOpacity', 'Minor opacity', cfg.minorOpacity)}
      ${colorRow('majorColor', 'Major', cfg.majorColor)}
      ${opacityRow('majorOpacity', 'Major opacity', cfg.majorOpacity)}
      <sed-checkbox data-gs-axes ${cfg.showAxes ? 'checked' : ''}>Axis lines</sed-checkbox>
      ${colorRow('axis0', 'X axis', cfg.axisColors[0])}
      ${colorRow('axis1', 'Y axis', cfg.axisColors[1])}
      ${colorRow('axis2', 'Z axis', cfg.axisColors[2])}
      ${opacityRow('axisOpacity', 'Axis opacity', cfg.axisOpacity)}
      <sed-button data-gs-reset>Reset grid defaults</sed-button>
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

  // Live-apply wiring: every control writes straight to the
  // store (panes rebuild + layout persists on the 'grid' event);
  // the focus guard in the store setter keeps render() from
  // clobbering the control being dragged/edited.
  wireGridPopover(store) {
    const pop = this.querySelector('.grid-popover');
    if (!pop) return;
    pop.querySelector('[data-gs-cell]').addEventListener('change', (event) => {
      const value = Number.parseFloat(event.target.value);
      if (Number.isFinite(value) && value > 0) store.setGrid({ cell: value });
      else event.target.value = store.grid.cell;
    });
    pop.querySelector('[data-gs-major-every]')
      .addEventListener('change', (event) => {
        const value = Number.parseInt(event.target.value, 10);
        if (Number.isInteger(value)) store.setGridSettings({ majorEvery: value });
        event.target.value = store.gridSettings.majorEvery;
      });
    pop.querySelector('[data-gs-snap]').addEventListener('change', (event) => {
      store.setGrid({ snap: event.target.checked });
    });
    pop.querySelector('[data-gs-spotlight]')
      .addEventListener('change', (event) => {
        store.setSpotlightGrid(event.target.checked);
      });
    pop.querySelector('[data-gs-axes]').addEventListener('change', (event) => {
      store.setGridSettings({ showAxes: event.target.checked });
    });
    pop.querySelectorAll('[data-gs-color]').forEach((input) => {
      input.addEventListener('input', () => {
        const field = input.dataset.gsColor;
        input.nextElementSibling.textContent = input.value;
        if (field.startsWith('axis')) {
          const axisColors = [...store.gridSettings.axisColors];
          axisColors[Number(field.slice(4))] = input.value;
          store.setGridSettings({ axisColors });
        } else {
          store.setGridSettings({ [field]: input.value });
        }
      });
    });
    pop.querySelectorAll('[data-gs-opacity]').forEach((slider) => {
      slider.addEventListener('input', () => {
        const field = slider.dataset.gsOpacity;
        const value = Number.parseFloat(slider.value);
        const out = pop.querySelector(`[data-gs-out="${field}"]`);
        if (out) out.textContent = `${Math.round(value * 100)}%`;
        store.setGridSettings({ [field]: value });
      });
    });
    pop.querySelector('[data-gs-reset]').addEventListener('click', () => {
      store.resetGridSettings();
      this.render(); // refresh popover values, stays open
    });
  }
}
