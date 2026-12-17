// <sed-checkbox> — checkbox with its label as slotted content:
//   <sed-checkbox checked>Snap dragging to grid</sed-checkbox>
// Click or Space toggles; fires input then change with
// detail { checked }, like a native checkbox.

import { SedControl, baseStyles, emit } from './base.js';

const styles = `
  ${baseStyles}
  :host {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
    user-select: none;
    vertical-align: middle;
  }
  :host([disabled]) { cursor: default; }
  .box {
    flex: none;
    width: 16px;
    height: 16px;
    box-sizing: border-box;
    border: 1px solid var(--sed-border, #333d4f);
    border-radius: 4px;
    background: var(--sed-bg, #14181f);
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  :host(:hover:not([disabled])) .box {
    border-color: var(--sed-accent, #ffb454);
  }
  .check {
    width: 10px;
    height: 10px;
    opacity: 0;
  }
  .check path {
    stroke: var(--sed-accent-ink, #241a08);
    stroke-width: 2.4;
    fill: none;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  :host([checked]) .box {
    background: var(--sed-accent, #ffb454);
    border-color: var(--sed-accent, #ffb454);
  }
  :host([checked]) .check { opacity: 1; }
  :host(:focus-visible) .box {
    outline: 2px solid var(--sed-accent, #ffb454);
    outline-offset: 1px;
  }
`;

export class SedCheckbox extends SedControl {
  static observedAttributes = [...SedControl.observedAttributes, 'checked', 'value'];

  constructor() {
    super();
    this.shadowRoot.innerHTML = `
      <style>${styles}</style>
      <span class="box" part="box" aria-hidden="true">
        <svg class="check" viewBox="0 0 10 10"><path d="M1.5 5.5 L4 8 L8.5 2"/></svg>
      </span>
      <slot></slot>`;
    this._checked = false;
    this.addEventListener('click', () => {
      if (!this.disabled) this.toggle();
    });
    this.addEventListener('keydown', (event) => {
      if (event.key !== ' ' || this.disabled) return;
      // Space toggles here instead of arming the app's pan mode.
      event.preventDefault();
      event.stopPropagation();
      this.toggle();
    });
  }

  connectedCallback() {
    if (!this.hasAttribute('role')) this.setAttribute('role', 'checkbox');
    this.syncDisabled();
    this.syncChecked();
  }

  get checked() { return this._checked; }

  set checked(value) {
    const next = Boolean(value);
    if (next === this._checked) return;
    this._checked = next;
    this.toggleAttribute('checked', next);
    this.syncChecked();
  }

  // Form value when checked, like a native checkbox (default "on").
  get value() { return this.getAttribute('value') ?? 'on'; }

  set value(next) { this.setAttribute('value', next); }

  attributeChangedCallback(name, old, value) {
    super.attributeChangedCallback(name, old, value);
    if (name === 'checked') {
      this._checked = value !== null;
      this.syncChecked();
    } else if (name === 'value') {
      this.syncChecked();
    }
  }

  syncChecked() {
    this.setAttribute('aria-checked', String(this._checked));
    this.setFormValue(this._checked ? this.value : null);
  }

  syncDisabled() {
    this.tabIndex = this.disabled ? -1 : 0;
    if (this.disabled) this.setAttribute('aria-disabled', 'true');
    else this.removeAttribute('aria-disabled');
  }

  toggle() {
    this.checked = !this._checked;
    emit(this, 'input', { checked: this._checked });
    emit(this, 'change', { checked: this._checked });
  }
}
