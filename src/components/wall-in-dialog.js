// <wall-in-dialog> — Model > Wall In… modal: generate the
// wall / ceiling / floor boxes surrounding the selected object
// or group (its world axis-aligned bbox; see model/wall-in.js).
// Thickness is a unit-aware length field, sides are checkboxes
// with Walls / Walls + Ceiling / All presets, and placement is
// Inside (thickness eats into the reference bounds) or Outside
// (boxes wrap the bounds, interior keeps the reference size).
// The plan validates live: a refusal reason shows in place of
// the summary and Generate disables. Options are remembered
// for the session so repeat wall-ins keep the last setup.
//
// Dismissal: Cancel/close button, Escape, or backdrop click.
// Focus moves into the dialog on open, Tab cycles inside it,
// focus returns to the opener on close, and keystrokes never
// reach the pane controllers behind the modal.

import {
  DEFAULT_WALL_IN_OPTIONS, WALL_IN_PRESETS, WALL_IN_SIDES,
  WALL_IN_SIDE_LABELS, normalizeWallInOptions, planWallIn,
} from '../model/wall-in.js';
import {
  formatLength, parseLengthToMetres, unitSystemShortLabel,
} from '../model/units.js';
import { escapeHtml } from './escape-html.js';

const FOCUSABLE = [
  'sed-button:not([disabled])',
  'sed-checkbox:not([disabled])',
  'sed-input:not([disabled])',
  'button:not([disabled])',
].join(', ');

export class WallInDialog extends HTMLElement {
  constructor() {
    super();
    this._open = false;
    this._options = normalizeWallInOptions(DEFAULT_WALL_IN_OPTIONS);
    this._returnFocus = null;
    this.addEventListener('keydown', (event) => this.onKeyDown(event));
    this.addEventListener('pointerdown', (event) => {
      if (event.target.classList?.contains('wall-in-backdrop')) {
        this.close();
      }
    });
  }

  set store(store) {
    this._store = store;
    this.render();
  }

  get isOpen() {
    return this._open;
  }

  open() {
    if (!this._store?.wallInReference()) return false;
    if (!this._open) this._returnFocus = document.activeElement;
    this._open = true;
    this.render();
    this.querySelector('[data-wall-in-thickness]')?.focus();
    return true;
  }

  close() {
    if (!this._open) return;
    this._open = false;
    this.render();
    this._returnFocus?.focus?.();
    this._returnFocus = null;
  }

  onKeyDown(event) {
    if (!this._open) return;
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      this.close();
      return;
    }
    if (event.key === 'Enter'
      && !event.target.closest?.('[data-wall-in-cancel]')) {
      // Enter generates from anywhere except Cancel (the length
      // field's own change commit runs first in shadow DOM).
      if (this.generate()) event.preventDefault();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [...this.querySelectorAll(FOCUSABLE)]
      .filter((el) => el.offsetParent !== null
        || el === document.activeElement);
    if (!focusable.length) return;
    const index = focusable.indexOf(document.activeElement);
    const next = event.shiftKey
      ? focusable[(index <= 0 ? focusable.length : index) - 1]
      : focusable[(index + 1) % focusable.length];
    event.preventDefault();
    next.focus();
  }

  generate() {
    // Pick up an uncommitted thickness (Enter before blur).
    const field = this.querySelector('[data-wall-in-thickness]');
    if (field && this._store) {
      const value = parseLengthToMetres(
        field.value, this._store.unitSystem,
      );
      if (value !== null) this._options.thickness = value;
    }
    const result = this._store?.wallInSelected(this._options);
    if (!result) {
      this.render();
      return false;
    }
    this.close();
    return true;
  }

  render() {
    const store = this._store;
    if (!store || !this._open) {
      this.innerHTML = '';
      return;
    }
    const reference = store.wallInReference();
    if (!reference) {
      this._open = false;
      this.innerHTML = '';
      return;
    }
    const { thickness, sides, placement } = this._options;
    const plan = planWallIn(reference.bounds, this._options);
    const unitLabel = unitSystemShortLabel(store.unitSystem);
    const size = reference.bounds.min.map(
      (value, axis) => reference.bounds.max[axis] - value,
    );
    const sizeText = size
      .map((value) => formatLength(value, store.unitSystem))
      .join(' × ');
    const presetPressed = (preset) => (
      preset.sides.length === sides.length
      && preset.sides.every((side) => sides.includes(side))
    );
    this.innerHTML = `
      <div class="wall-in-backdrop">
        <div class="wall-in-modal" role="dialog" aria-modal="true"
          aria-label="Wall In">
          <div class="wall-in-header">
            <span class="wall-in-title">Wall In — ${escapeHtml(reference.name)}</span>
            <sed-button data-wall-in-close aria-label="Close Wall In">✕</sed-button>
          </div>
          <div class="wall-in-body">
            <p class="hint">Reference size ${escapeHtml(sizeText)}`
              + `${store.unitSystem === 'imperial' ? '' : ' m'}`
              + ` (world bounds; a rotated reference walls in its `
              + `axis-aligned box).</p>
            <label class="field">
              <span>Thickness (${unitLabel})</span>
              <sed-input type="text" unit="m"
                unit-system="${store.unitSystem}"
                data-wall-in-thickness
                aria-label="Wall thickness (${unitLabel})"
                value="${escapeHtml(formatLength(thickness, store.unitSystem))}"></sed-input>
            </label>
            <div class="wall-in-preset-row" role="group"
              aria-label="Side presets">
              ${WALL_IN_PRESETS.map((preset) => `
              <sed-button toggle data-wall-in-preset="${preset.id}"
                ${presetPressed(preset) ? 'pressed' : ''}>
                ${preset.label}</sed-button>`).join('')}
            </div>
            <div class="checkbox-stack">
              ${WALL_IN_SIDES.map((side) => `
              <sed-checkbox data-wall-in-side="${side}"
                ${sides.includes(side) ? 'checked' : ''}>
                ${WALL_IN_SIDE_LABELS[side]}</sed-checkbox>`).join('')}
            </div>
            <div class="wall-in-preset-row" role="group"
              aria-label="Placement">
              <sed-button toggle data-wall-in-placement="inside"
                ${placement === 'inside' ? 'pressed' : ''}
                title="Boxes inside the reference bounds; thickness eats inward">
                Inside</sed-button>
              <sed-button toggle data-wall-in-placement="outside"
                ${placement === 'outside' ? 'pressed' : ''}
                title="Boxes wrap the reference bounds; interior keeps the reference size">
                Outside</sed-button>
            </div>
            <p class="hint" data-wall-in-summary>${plan.error
              ? escapeHtml(plan.error)
              : `Generates ${plan.specs.map((spec) => spec.name).join(', ')} `
                + `in a “${escapeHtml(reference.name)} Walls” group.`}</p>
            <div class="wall-in-actions">
              <sed-button data-wall-in-cancel>Cancel</sed-button>
              <sed-button data-wall-in-generate
                ${plan.error ? 'disabled' : ''}>Generate</sed-button>
            </div>
          </div>
        </div>
      </div>`;

    const refocus = (selector) => this.querySelector(selector)?.focus();
    this.querySelector('[data-wall-in-close]')
      .addEventListener('click', () => this.close());
    this.querySelector('[data-wall-in-cancel]')
      .addEventListener('click', () => this.close());
    this.querySelector('[data-wall-in-generate]')
      .addEventListener('click', () => this.generate());
    this.querySelector('[data-wall-in-thickness]')
      .addEventListener('change', (event) => {
        const value = parseLengthToMetres(
          event.target.value, store.unitSystem,
        );
        if (value !== null) this._options.thickness = value;
        this.render();
        refocus('[data-wall-in-thickness]');
      });
    this.querySelectorAll('[data-wall-in-preset]')
      .forEach((button) => {
        button.addEventListener('click', () => {
          const preset = WALL_IN_PRESETS.find(
            (entry) => entry.id === button.dataset.wallInPreset,
          );
          if (preset) this._options.sides = [...preset.sides];
          this.render();
          refocus(`[data-wall-in-preset="${button.dataset.wallInPreset}"]`);
        });
      });
    this.querySelectorAll('[data-wall-in-side]')
      .forEach((checkbox) => {
        checkbox.addEventListener('change', (event) => {
          const side = checkbox.dataset.wallInSide;
          const next = new Set(this._options.sides);
          if (event.target.checked) next.add(side);
          else next.delete(side);
          this._options = normalizeWallInOptions({
            ...this._options, sides: [...next],
          });
          this.render();
          refocus(`[data-wall-in-side="${side}"]`);
        });
      });
    this.querySelectorAll('[data-wall-in-placement]')
      .forEach((button) => {
        button.addEventListener('click', () => {
          this._options.placement = button.dataset.wallInPlacement;
          this.render();
          refocus(
            `[data-wall-in-placement="${button.dataset.wallInPlacement}"]`,
          );
        });
      });
  }
}
