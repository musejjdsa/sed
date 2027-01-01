// <tool-options-bar> — slim contextual options bar under the
// top menu (UX queue item 2). Contents derive from the pure
// model in tool-options-model.js: armed cleave/inset state,
// gizmo snap + pivot, or the active mode's settings (Face mode
// extrude/inset distances and actions moved here from the
// sidebar, so they live in exactly one place). The grid group
// (show/snap/cell/settings popover) sits at the right end,
// moved here from the top toolbar. Every control wires to the
// existing store action — no parallel state.

import {
  buildToolOptions, toolOptionsStateFromStore,
} from './tool-options-model.js';
import { escapeHtml } from './escape-html.js';
import { GRID_ICON } from './icons.js';
import {
  gridSettingsFormHtml, wireGridSettingsForm,
} from './grid-settings-form.js';
import {
  formatLength, parseLengthToMetres,
} from '../model/units.js';

const RENDER_KINDS = [
  'mode', 'gizmo', 'grid', 'selection', 'scene',
  'cleave', 'inset', 'pivot', 'units',
];

export class ToolOptionsBar extends HTMLElement {
  constructor() {
    super();
    this._gridOpen = false;
    // Grid popover dismissal: Escape or a click outside the
    // grid group (same behaviour as the old toolbar popover).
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
      if (!RENDER_KINDS.includes(detail.kind)) return;
      // Don't clobber a number field being edited (its own
      // change emits 'grid'; scene/selection churn while typing
      // can wait for the next render) or the open grid popover.
      const active = document.activeElement;
      if (this.contains(active)
        && (active?.tagName === 'SED-INPUT'
          || active?.closest?.('.grid-popover'))) return;
      this.render();
    });
    this.render();
  }

  itemHtml(item) {
    if (item.kind === 'text') {
      return `<span class="tool-options-text">${escapeHtml(item.text)}</span>`;
    }
    if (item.kind === 'toggle') {
      return `<sed-checkbox data-option="${item.id}"
        ${item.checked ? 'checked' : ''}
        title="${escapeHtml(item.title ?? '')}">${escapeHtml(item.label)}</sed-checkbox>`;
    }
    if (item.kind === 'number') {
      return `<label class="tool-options-number"
          title="${escapeHtml(item.title ?? '')}">
        <span>${escapeHtml(item.label)}</span>
        <sed-input type="text" unit="m" unit-system="${item.unitSystem}"
          data-option="${item.id}"
          ${item.min !== undefined ? `min="${item.min}"` : ''}
          step="${item.step}"
          value="${escapeHtml(formatLength(item.value, item.unitSystem))}"
          aria-label="${escapeHtml(item.title ?? item.label)}"></sed-input>
        <span>${escapeHtml(item.unit)}</span>
      </label>`;
    }
    return `<sed-button data-option="${item.id}" toggle
      ${item.pressed ? 'pressed' : ''}
      ${item.disabled ? 'disabled' : ''}
      title="${escapeHtml(item.title ?? '')}">${escapeHtml(item.label)}${
        item.shortcut ? `<kbd>${escapeHtml(item.shortcut)}</kbd>` : ''
      }</sed-button>`;
  }

  gridPopover() {
    if (!this._gridOpen) return '';
    return `
    <div class="grid-popover" role="dialog" aria-label="Grid settings">
      <div class="grid-pop-title">Grid</div>
      ${gridSettingsFormHtml(this._store)}
    </div>`;
  }

  render() {
    const store = this._store;
    if (!store) return;
    const options = buildToolOptions(toolOptionsStateFromStore(store));
    // Transient streams (cleave ghost, inset preview) emit far
    // more often than the bar's contents change; skip identical
    // re-renders so hover/focus in the bar isn't churned.
    const signature = JSON.stringify([options, this._gridOpen,
      this._gridOpen ? [store.gridSettings, store.spotlightGrid] : null]);
    if (signature === this._signature) return;
    this._signature = signature;
    this.innerHTML = `
      <div class="tool-options-context" role="group"
        aria-label="Tool options: ${escapeHtml(options.title)}">
        <span class="tool-options-title">${escapeHtml(options.title)}</span>
        <span class="tool-options-summary">${escapeHtml(options.summary)}</span>
        <span class="tool-options-separator" aria-hidden="true"></span>
        ${options.items.map((item) => this.itemHtml(item)).join('')}
      </div>
      <div class="tool-options-grid" role="group" aria-label="Grid">
        ${options.grid.map((item) => this.itemHtml(item)).join('')}
        <span class="grid-settings-wrap">
          <sed-tooltip text="Grid settings">
            <sed-button toggle data-grid-settings
              ${this._gridOpen ? 'pressed' : ''}
              aria-haspopup="dialog" aria-expanded="${this._gridOpen}"
              aria-label="Grid settings">${GRID_ICON}</sed-button>
          </sed-tooltip>
          ${this.gridPopover()}
        </span>
      </div>`;
    this.wire(options);
  }

  wire(options) {
    const store = this._store;
    const buttons = {
      extrude: () => store.extrudeSelectedFace(),
      inset: () => store.armInset(),
      'commit-inset': () => store.commitInset(),
      'cancel-inset': () => store.cancelInset(),
      'split-face': () => store.splitSelectedFace(),
      cleave: () => store.toggleCleave(),
      'cancel-cleave': () => store.disarmCleave(),
      'create-face': () => store.createFaceFromSelection(),
      'join-faces': () => store.joinSelectedFaces(),
      duplicate: () => store.duplicateSelected(),
      group: () => store.groupSelected(),
      delete: () => store.deleteSelected(),
    };
    const toggles = {
      'grid-show': (checked) => store.setGrid({ show: checked }),
      'grid-snap': (checked) => store.setGrid({ snap: checked }),
      pivot: () => store.togglePivot(),
    };
    // Number fields validate like the sidebar/toolbar fields
    // they replace; invalid input reverts to the store value.
    const numbers = {
      'extrude-distance': {
        valid: (value) => Number.isFinite(value) && value !== 0,
        apply: (value) => store.setExtrudeDistance(value),
        current: () => store.extrudeDistance,
      },
      'inset-distance': {
        valid: (value) => Number.isFinite(value) && value > 0,
        apply: (value) => store.setInsetDistance(value),
        current: () => (store.insetArmed
          ? store.insetArmed.amount : store.insetDistance),
      },
      'grid-cell': {
        valid: (value) => Number.isFinite(value) && value > 0,
        apply: (value) => store.setGrid({ cell: value }),
        current: () => store.grid.cell,
      },
    };
    for (const item of [...options.items, ...options.grid]) {
      const element = this.querySelector(`[data-option="${item.id}"]`);
      if (!element) continue;
      if (item.kind === 'button') {
        element.addEventListener('click', buttons[item.id]);
      } else if (item.kind === 'toggle') {
        element.addEventListener('change', (event) => {
          toggles[item.id](event.target.checked);
        });
      } else if (item.kind === 'number') {
        element.addEventListener('change', (event) => {
          const spec = numbers[item.id];
          const value = parseLengthToMetres(
            event.target.value, store.unitSystem,
          );
          if (value !== null && spec.valid(value)) spec.apply(value);
          event.target.value = formatLength(
            spec.current(), store.unitSystem,
          );
        });
      }
    }
    this.querySelector('[data-grid-settings]')
      .addEventListener('click', () => {
        this._gridOpen = !this._gridOpen;
        this.render();
        if (this._gridOpen) {
          this.querySelector('[data-gs-cell]')?.focus();
        }
      });
    wireGridSettingsForm(this.querySelector('.grid-popover'), store, {
      onRerender: () => this.render(),
    });
  }
}
