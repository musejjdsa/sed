// <sed-button> — push button. Variants: default, danger, row
// (full-width left-aligned list row, used by the outliner), icon
// (compact square for pane-header icon toggles). The
// `pressed` property/attribute marks a toggled-on button (edit mode,
// active view, selected outliner row) and sets aria-pressed.
// Disabled buttons swallow clicks, like native ones. Enter activates
// on keydown, Space on keyup, matching native button behaviour;
// the click event carries the keyboard modifiers (Shift-click in the
// outliner keeps working).

import { SedControl, baseStyles, buttonFaceStyles } from './base.js';

const styles = `
  ${baseStyles}
  ${buttonFaceStyles}
  :host {
    display: inline-flex;
    vertical-align: middle;
  }
  :host([variant="danger"]) .face { color: var(--sed-danger, #ff7a72); }
  :host([variant="danger"]) .face:hover {
    border-color: var(--sed-danger, #ff7a72);
  }
  :host([variant="row"]) .face {
    justify-content: flex-start;
    padding-left: var(--sed-row-indent, 7px);
    border-color: transparent;
    background: transparent;
    text-align: left;
  }
  :host([variant="row"]) .face:hover,
  :host([variant="row"]:focus-visible) .face {
    background: var(--sed-surface-hover, #2b3547);
    border-color: transparent;
    color: var(--sed-text, #dbe4f5);
  }
  :host([variant="icon"]) .face {
    padding: var(--sed-icon-button-padding, 3px);
    border-radius: 6px;
  }
  ::slotted(svg) { display: block; }
  :host([pressed]) .face {
    background: var(--sed-accent, #ffb454);
    border-color: var(--sed-accent, #ffb454);
    color: var(--sed-accent-ink, #241a08);
    font-weight: 600;
  }
  /* Selected row hover/focus must keep a light background with
     the dark accent ink — the generic row-hover surface would
     otherwise pair dark text with a dark background. */
  :host([pressed]) .face:hover,
  :host([pressed]:focus-visible) .face {
    background: var(--sed-accent-hover, #ffc478);
    border-color: var(--sed-accent-hover, #ffc478);
    color: var(--sed-accent-ink, #241a08);
  }
`;

export class SedButton extends SedControl {
  static observedAttributes = [...SedControl.observedAttributes, 'pressed', 'variant', 'toggle'];

  constructor() {
    super();
    this.shadowRoot.innerHTML = `
      <style>${styles}</style>
      <span class="face focusable" part="face"><slot></slot></span>`;
    this._pressed = false;
    this.addEventListener('click', (event) => {
      if (this.disabled) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
    this.addEventListener('keydown', (event) => {
      if (this.disabled) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        this.activate(event);
      } else if (event.key === ' ') {
        // Stop the app treating Space as "pan" while a button is focused.
        event.preventDefault();
        event.stopPropagation();
        this._spaceArmed = true;
      }
    });
    this.addEventListener('keyup', (event) => {
      if (event.key !== ' ') return;
      event.preventDefault();
      event.stopPropagation();
      if (this._spaceArmed && !this.disabled) this.activate(event);
      this._spaceArmed = false;
    });
    this.addEventListener('blur', () => { this._spaceArmed = false; });
  }

  connectedCallback() {
    if (!this.hasAttribute('role')) this.setAttribute('role', 'button');
    this.syncDisabled();
    this.syncPressed();
  }

  get pressed() { return this._pressed; }

  set pressed(value) {
    const next = Boolean(value);
    if (next === this._pressed) return;
    this._pressed = next;
    this.toggleAttribute('pressed', next);
    this.syncPressed();
  }

  get variant() { return this.getAttribute('variant') ?? 'default'; }

  set variant(value) { this.setAttribute('variant', value); }

  attributeChangedCallback(name, old, value) {
    super.attributeChangedCallback(name, old, value);
    if (name === 'pressed' || name === 'toggle') {
      this._pressed = this.hasAttribute('pressed');
      this.syncPressed();
    }
  }

  syncPressed() {
    // Toggle buttons always report aria-pressed; momentary ones never do.
    if (this.hasAttribute('toggle')) {
      this.setAttribute('aria-pressed', String(this._pressed));
    } else if (this._pressed) this.setAttribute('aria-pressed', 'true');
    else this.removeAttribute('aria-pressed');
  }

  syncDisabled() {
    this.tabIndex = this.disabled ? -1 : 0;
    if (this.disabled) this.setAttribute('aria-disabled', 'true');
    else this.removeAttribute('aria-disabled');
  }

  activate(sourceEvent) {
    this.dispatchEvent(new MouseEvent('click', {
      bubbles: true,
      composed: true,
      shiftKey: sourceEvent.shiftKey,
      ctrlKey: sourceEvent.ctrlKey,
      metaKey: sourceEvent.metaKey,
      altKey: sourceEvent.altKey,
    }));
  }
}
