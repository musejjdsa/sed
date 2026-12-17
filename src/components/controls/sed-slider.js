// <sed-slider> — range slider. Drag or click on the track to set the
// value; arrows step, PageUp/PageDown step ×10, Home/End jump to
// min/max. Fires input live while dragging (reference opacity updates
// as you drag, as with the native range it replaces) and change on
// release / each keyboard step. Value readouts stay with the caller,
// as before.

import {
  SedControl, baseStyles, clamp, decimalsOf, emit, formatNumber,
} from './base.js';

const THUMB_PX = 14;

const styles = `
  ${baseStyles}
  :host {
    display: block;
    vertical-align: middle;
    padding: 5px 0;
    cursor: pointer;
    touch-action: none;
    user-select: none;
  }
  :host([disabled]) { cursor: default; pointer-events: none; }
  .track {
    display: block;
    position: relative;
    height: 4px;
    border-radius: 2px;
    background: var(--sed-surface, #232b38);
    border: 1px solid var(--sed-border, #333d4f);
    box-sizing: border-box;
  }
  .fill {
    position: absolute;
    left: 0;
    top: -1px;
    bottom: -1px;
    border-radius: 2px;
    background: var(--sed-accent, #ffb454);
  }
  .thumb {
    position: absolute;
    top: 50%;
    width: ${THUMB_PX}px;
    height: ${THUMB_PX}px;
    box-sizing: border-box;
    border-radius: 50%;
    background: var(--sed-panel, #1c222d);
    border: 2px solid var(--sed-accent, #ffb454);
    transform: translate(-50%, -50%);
  }
  :host(:hover:not([disabled])) .thumb { background: var(--sed-surface, #232b38); }
  :host(:focus-visible) .track {
    outline: 2px solid var(--sed-accent, #ffb454);
    outline-offset: 3px;
  }
`;

export class SedSlider extends SedControl {
  static observedAttributes = [
    ...SedControl.observedAttributes, 'value', 'min', 'max', 'step',
  ];

  constructor() {
    super();
    this.shadowRoot.innerHTML = `
      <style>${styles}</style>
      <span class="track" part="track">
        <span class="fill" part="fill"></span>
        <span class="thumb" part="thumb"></span>
      </span>`;
    this._track = this.shadowRoot.querySelector('.track');
    this._fill = this.shadowRoot.querySelector('.fill');
    this._thumb = this.shadowRoot.querySelector('.thumb');
    this._value = 0;
    this._dragging = false;

    this.addEventListener('pointerdown', (event) => {
      if (this.disabled || event.button !== 0) return;
      event.preventDefault();
      this.focus();
      this._dragging = true;
      this._dragStartValue = this._value;
      this.setPointerCapture(event.pointerId);
      this.setFromPointer(event);
    });
    this.addEventListener('pointermove', (event) => {
      if (this._dragging) this.setFromPointer(event);
    });
    const endDrag = () => {
      if (!this._dragging) return;
      this._dragging = false;
      if (this._value !== this._dragStartValue) {
        emit(this, 'change', { value: this._value });
      }
    };
    this.addEventListener('pointerup', endDrag);
    this.addEventListener('pointercancel', endDrag);
    this.addEventListener('keydown', (event) => this.onKeyDown(event));
    this.addEventListener('click', (event) => {
      // A <label> click forwards here: just take focus, don't jump.
      if (this.isHostActivation(event) && !this.disabled) this.focus();
    });
  }

  connectedCallback() {
    if (!this.hasAttribute('role')) this.setAttribute('role', 'slider');
    this._value = this.snap(this.numberAttr('value') ?? this.min);
    this.syncDisabled();
    this.sync();
  }

  get min() { return this.numberAttr('min') ?? 0; }
  set min(next) { this.setNumberAttr('min', next); }
  get max() { return this.numberAttr('max') ?? 100; }
  set max(next) { this.setNumberAttr('max', next); }
  get step() { return this.numberAttr('step') ?? 1; }
  set step(next) { this.setNumberAttr('step', next); }

  get value() { return this._value; }

  set value(next) {
    const parsed = Number.parseFloat(next);
    if (!Number.isFinite(parsed)) return;
    this._value = this.snap(parsed);
    this.sync();
  }

  numberAttr(name) {
    const raw = this.getAttribute(name);
    if (raw === null || raw === '') return null;
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed) ? parsed : null;
  }

  setNumberAttr(name, next) {
    if (next === null || next === undefined) this.removeAttribute(name);
    else this.setAttribute(name, String(next));
  }

  attributeChangedCallback(name, old, value) {
    super.attributeChangedCallback(name, old, value);
    if (name === 'value') {
      if (!this._dragging) this.value = value;
    } else if (['min', 'max', 'step'].includes(name)) {
      this._value = this.snap(this._value);
      this.sync();
    }
  }

  syncDisabled() {
    this.tabIndex = this.disabled ? -1 : 0;
    if (this.disabled) this.setAttribute('aria-disabled', 'true');
    else this.removeAttribute('aria-disabled');
  }

  // Clamp to [min, max] and snap onto the step grid, float-safely.
  snap(raw) {
    const { min, max, step } = this;
    const clamped = clamp(raw, min, max);
    if (!(step > 0)) return clamped;
    const snapped = min + Math.round((clamped - min) / step) * step;
    const decimals = Math.max(decimalsOf(step), decimalsOf(min));
    return clamp(Number(formatNumber(snapped, decimals)), min, max);
  }

  sync() {
    const { min, max } = this;
    const fraction = max > min ? (this._value - min) / (max - min) : 0;
    this._fill.style.width = `${fraction * 100}%`;
    this._thumb.style.left = `${fraction * 100}%`;
    this.setAttribute('aria-valuemin', String(min));
    this.setAttribute('aria-valuemax', String(max));
    this.setAttribute('aria-valuenow', String(this._value));
    this.setFormValue(String(this._value));
  }

  setFromPointer(event) {
    const rect = this._track.getBoundingClientRect();
    const usable = Math.max(1, rect.width - THUMB_PX);
    const fraction = clamp(
      (event.clientX - rect.left - THUMB_PX / 2) / usable, 0, 1,
    );
    const next = this.snap(this.min + fraction * (this.max - this.min));
    if (next === this._value) return;
    this._value = next;
    this.sync();
    emit(this, 'input', { value: this._value });
  }

  onKeyDown(event) {
    if (this.disabled) return;
    const { key } = event;
    const moves = {
      ArrowRight: this.step,
      ArrowUp: this.step,
      ArrowLeft: -this.step,
      ArrowDown: -this.step,
      PageUp: this.step * 10,
      PageDown: -this.step * 10,
    };
    let next = null;
    if (key in moves) next = this._value + moves[key];
    else if (key === 'Home') next = this.min;
    else if (key === 'End') next = this.max;
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    const snapped = this.snap(next);
    if (snapped === this._value) return;
    this._value = snapped;
    this.sync();
    emit(this, 'input', { value: this._value });
    emit(this, 'change', { value: this._value });
  }
}
