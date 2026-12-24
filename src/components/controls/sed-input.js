// <sed-input> — text/number field. type="number" (the only kind SED
// uses today) gets custom steppers, ArrowUp/ArrowDown stepping and
// role="spinbutton"; type="text" is a plain field. The editable
// surface is a contenteditable element, so no native <input> is ever
// visible, while caret/selection/clipboard stay platform-provided.
//
// Commit semantics match the native number input it replaces: typing
// fires input; Enter or blur fires change (only if the text changed
// since focus/last commit); Escape reverts. Invalid text is left for
// the caller to reject by resetting .value, exactly as before.
// Steppers clamp to min/max; typed values are not clamped.

import {
  SedControl, baseStyles, clamp, decimalsOf, emit, formatNumber,
} from './base.js';

const styles = `
  ${baseStyles}
  :host {
    display: inline-flex;
    vertical-align: middle;
    min-width: 0;
  }
  .wrap {
    display: flex;
    align-items: stretch;
    width: 100%;
    min-width: 0;
    background: var(--sed-bg, #14181f);
    border: 1px solid var(--sed-border, #333d4f);
    border-radius: 6px;
    box-sizing: border-box;
  }
  .wrap:focus-within {
    border-color: var(--sed-accent, #ffb454);
    outline: 1px solid var(--sed-accent, #ffb454);
  }
  :host([disabled]) .wrap { pointer-events: none; }
  .field {
    flex: 1;
    min-width: 0;
    padding: 5px 7px;
    font: inherit;
    font-size: 13px;
    color: var(--sed-text, #dbe4f5);
    white-space: nowrap;
    overflow: hidden;
    outline: none;
    caret-color: var(--sed-accent, #ffb454);
  }
  .field:empty::before {
    content: attr(data-placeholder);
    color: var(--sed-muted, #93a1b8);
    pointer-events: none;
  }
  .steppers {
    flex: none;
    display: none;
    flex-direction: column;
    border-left: 1px solid var(--sed-border, #333d4f);
  }
  :host([type="number"]) .steppers { display: flex; }
  .step {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 16px;
    padding: 0;
    cursor: pointer;
    color: var(--sed-muted, #93a1b8);
    user-select: none;
  }
  .step:hover { color: var(--sed-accent, #ffb454); }
  .step:active { background: var(--sed-surface, #232b38); }
  .step + .step { border-top: 1px solid var(--sed-border, #333d4f); }
  .step svg { width: 8px; height: 5px; display: block; }
  .step path { fill: currentColor; }
`;

export class SedInput extends SedControl {
  static observedAttributes = [
    ...SedControl.observedAttributes, 'value', 'type', 'min', 'max', 'step', 'placeholder',
  ];

  constructor() {
    super({ delegatesFocus: true });
    this.shadowRoot.innerHTML = `
      <style>${styles}</style>
      <span class="wrap" part="wrap">
        <span class="field" part="field" contenteditable="true"
          spellcheck="false" autocomplete="off"></span>
        <span class="steppers" aria-hidden="true">
          <span class="step" data-step="1" title="Increment">
            <svg viewBox="0 0 8 5"><path d="M0 5 L4 0 L8 5 Z"/></svg>
          </span>
          <span class="step" data-step="-1" title="Decrement">
            <svg viewBox="0 0 8 5"><path d="M0 0 L8 0 L4 5 Z"/></svg>
          </span>
        </span>
      </span>`;
    this._field = this.shadowRoot.querySelector('.field');
    this._committed = '';
    this._editing = false;

    this._field.addEventListener('pointerdown', () => {
      this._pointerFocus = true;
      setTimeout(() => { this._pointerFocus = false; }, 0);
    });
    this._field.addEventListener('focus', () => {
      this._editing = true;
      this._committed = this.value;
      // Tabbing (or label-clicking) in selects the whole value, like a
      // native field; a direct mouse click keeps its caret position.
      if (!this._pointerFocus) {
        requestAnimationFrame(() => {
          if (this.shadowRoot.activeElement === this._field) this.selectAll();
        });
      }
    });
    this._field.addEventListener('blur', () => {
      this._editing = false;
      this.commit();
    });
    this._field.addEventListener('input', () => {
      this.syncAria();
      emit(this, 'input', { value: this.value });
    });
    this._field.addEventListener('keydown', (event) => this.onKeyDown(event));
    this._field.addEventListener('paste', (event) => {
      event.preventDefault();
      const text = event.clipboardData?.getData('text') ?? '';
      const clean = this.type === 'number'
        ? text.replace(/[^0-9eE.+-]/g, '')
        : text.replace(/[\r\n]+/g, ' ');
      document.execCommand('insertText', false, clean);
    });
    // Steppers: pointerdown must not blur the field (that would commit
    // mid-step); the step itself fires input + change like native.
    this.shadowRoot.querySelectorAll('.step').forEach((stepEl) => {
      stepEl.addEventListener('pointerdown', (event) => event.preventDefault());
      stepEl.addEventListener('click', () => {
        if (!this.disabled) this.stepBy(Number(stepEl.dataset.step));
      });
    });
    this.addEventListener('click', (event) => {
      if (this.isHostActivation(event) && !this.disabled) this.focus();
    });
  }

  connectedCallback() {
    this.syncType();
    this.syncAriaLabel(this.getAttribute('aria-label'));
    this.syncDisabled();
    if (this.hasAttribute('value')) this.value = this.getAttribute('value');
    this._committed = this.value;
    this.syncAria();
  }

  get type() { return this.getAttribute('type') ?? 'text'; }

  set type(next) { this.setAttribute('type', next); }

  get value() { return this._field.textContent; }

  set value(next) {
    const text = next === null || next === undefined ? '' : String(next);
    if (text !== this._field.textContent) this._field.textContent = text;
    if (!this._editing) this._committed = text;
    this.setFormValue(text);
    this.syncAria();
  }

  get valueAsNumber() { return Number.parseFloat(this.value); }

  get min() { return this.numberAttr('min'); }
  set min(next) { this.setNumberAttr('min', next); }
  get max() { return this.numberAttr('max'); }
  set max(next) { this.setNumberAttr('max', next); }
  get step() { return this.numberAttr('step') ?? 1; }
  set step(next) { this.setNumberAttr('step', next); }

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
      if (!this._editing) this.value = value ?? '';
    } else if (name === 'type') {
      this.syncType();
    } else if (name === 'placeholder') {
      this._field.dataset.placeholder = value ?? '';
    } else if (['min', 'max', 'step'].includes(name)) {
      this.syncAria();
    }
  }

  syncType() {
    const isNumber = this.type === 'number';
    this._field.setAttribute('role', isNumber ? 'spinbutton' : 'textbox');
    this._field.setAttribute('inputmode', isNumber ? 'decimal' : 'text');
    this.syncAria();
  }

  syncAriaLabel(value) {
    if (value) this._field.setAttribute('aria-label', value);
    else this._field.removeAttribute('aria-label');
  }

  syncDisabled() {
    this._field.contentEditable = this.disabled ? 'false' : 'true';
    this._field.tabIndex = this.disabled ? -1 : 0;
    if (this.disabled) this._field.setAttribute('aria-disabled', 'true');
    else this._field.removeAttribute('aria-disabled');
  }

  syncAria() {
    if (this.type !== 'number') return;
    const { min, max } = this;
    if (min !== null) this._field.setAttribute('aria-valuemin', String(min));
    else this._field.removeAttribute('aria-valuemin');
    if (max !== null) this._field.setAttribute('aria-valuemax', String(max));
    else this._field.removeAttribute('aria-valuemax');
    const numeric = this.valueAsNumber;
    if (Number.isFinite(numeric)) {
      this._field.setAttribute('aria-valuenow', String(numeric));
      this._field.removeAttribute('aria-invalid');
    } else {
      this._field.removeAttribute('aria-valuenow');
      if (this.value.trim() !== '') this._field.setAttribute('aria-invalid', 'true');
      else this._field.removeAttribute('aria-invalid');
    }
  }

  focus(options) { this._field.focus(options); }
  blur() { this._field.blur(); }

  selectAll() {
    const selection = this.shadowRoot.getSelection?.() ?? window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(this._field);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  commit() {
    if (this.value === this._committed) return;
    this._committed = this.value;
    emit(this, 'change', { value: this.value });
  }

  stepBy(direction, multiplier = 1) {
    const step = this.step * direction * multiplier;
    const current = Number.isFinite(this.valueAsNumber)
      ? this.valueAsNumber
      : Number.parseFloat(this._committed) || 0;
    let next = current + step;
    if (this.min !== null) next = Math.max(this.min, next);
    if (this.max !== null) next = Math.min(this.max, next);
    const decimals = Math.max(
      decimalsOf(this.getAttribute('step') ?? '1'),
      decimalsOf(this.value || '0'),
    );
    this.value = formatNumber(next, decimals);
    this._committed = this.value;
    emit(this, 'input', { value: this.value });
    emit(this, 'change', { value: this.value });
  }

  onKeyDown(event) {
    const { key } = event;
    if (key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      this.commit();
      return;
    }
    if (key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.value = this._committed;
      this.blur();
      return;
    }
    if (this.type !== 'number') return;
    if (key === 'ArrowUp' || key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      this.stepBy(key === 'ArrowUp' ? 1 : -1, event.shiftKey ? 10 : 1);
      return;
    }
    // Keep the field numeric: block printable keys that cannot be
    // part of a number (editing/navigation/clipboard keys pass).
    if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey
      && !/[0-9eE.+-]/.test(key)) {
      event.preventDefault();
    }
  }
}
