// Shared plumbing for the SED control library (<sed-button>,
// <sed-checkbox>, <sed-select>, <sed-input>, <sed-slider>,
// <sed-file-button>). Every control is a shadow-DOM custom element so
// no OS-styled native form control is ever visible; the only native
// piece left is the OS file dialog behind <sed-file-button>.
//
// Theming: controls consume --sed-* custom properties defined in
// css/style.css (:root). A future skin is a token swap there — nothing
// in this folder hard-codes a colour without a token in front of it.
//
// API conventions (native-like): value/checked/disabled properties and
// attributes, input/change/click events (bubbling + composed, with a
// detail payload), focus()/blur(). Controls are form-associated via
// ElementInternals where the platform supports it, so they behave in
// a <form> and with <label> like native controls; SED itself has no
// form submission, so this is for correctness, not a requirement.

export const emit = (el, type, detail = {}) => {
  el.dispatchEvent(new CustomEvent(type, { bubbles: true, composed: true, detail }));
};

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// Decimal places implied by a step/value string, for float-safe
// stepping and formatting ("0.25" -> 2, "5" -> 0, "1e-3" -> 3).
export const decimalsOf = (value) => {
  const text = String(value).toLowerCase();
  if (text.includes('e-')) return Number(text.split('e-')[1]) || 0;
  const dot = text.indexOf('.');
  return dot === -1 ? 0 : text.length - dot - 1;
};

export const formatNumber = (value, decimals) => {
  const fixed = value.toFixed(Math.min(decimals, 10));
  return fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed;
};

// Shared shadow styles: font inheritance and the focus ring every
// control shows for keyboard focus.
export const baseStyles = `
  :host {
    font: inherit;
    color: inherit;
    -webkit-tap-highlight-color: transparent;
  }
  :host([disabled]) { opacity: 0.4; }
  .focusable:focus-visible,
  :host(:focus-visible) .focusable {
    outline: 2px solid var(--sed-accent, #ffb454);
    outline-offset: 1px;
  }
`;

// Button-face look shared by <sed-button>, the <sed-select> trigger
// and <sed-file-button>, so all three read as the same control family.
export const buttonFaceStyles = `
  .face {
    appearance: none;
    border: 1px solid var(--sed-border, #333d4f);
    background: var(--sed-surface, #232b38);
    color: var(--sed-text, #dbe4f5);
    border-radius: var(--sed-radius, 8px);
    padding: var(--sed-button-padding, 6px 7px);
    font: inherit;
    font-size: 12.5px;
    white-space: nowrap;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    justify-content: center;
    width: 100%;
    height: 100%;
    box-sizing: border-box;
    user-select: none;
  }
  .face:hover { border-color: var(--sed-accent, #ffb454); }
  :host([disabled]) .face { cursor: default; pointer-events: none; }
  :host([disabled]) .face:hover { border-color: var(--sed-border, #333d4f); }
  ::slotted(kbd) {
    font: 10px/1 ui-monospace, Consolas, monospace;
    opacity: 0.65;
    border: 1px solid currentColor;
    border-radius: 3px;
    padding: 1px 3px;
  }
`;

export class SedControl extends HTMLElement {
  static formAssociated = true;
  static observedAttributes = ['disabled', 'aria-label'];

  constructor({ delegatesFocus = false } = {}) {
    super();
    this.attachShadow({ mode: 'open', delegatesFocus });
    try {
      this._internals = this.attachInternals();
    } catch {
      this._internals = null; // older engine: controls still work standalone
    }
    this._disabled = false;
  }

  get disabled() { return this._disabled; }

  set disabled(value) {
    const next = Boolean(value);
    if (next === this._disabled) return;
    this._disabled = next;
    this.toggleAttribute('disabled', next);
    this.syncDisabled();
  }

  // Subclasses override to reflect disabled into their shadow tree
  // (tabindex, aria-disabled, contenteditable, ...).
  syncDisabled() {}

  attributeChangedCallback(name, _old, value) {
    if (name === 'disabled') {
      const next = value !== null;
      if (next !== this._disabled) {
        this._disabled = next;
        this.syncDisabled();
      }
    } else if (name === 'aria-label') {
      this.syncAriaLabel(value);
    }
  }

  // Controls whose focusable element lives in the shadow tree copy the
  // host's aria-label onto it; host-focusable controls need nothing.
  syncAriaLabel(_value) {}

  // Form-associated plumbing: keep the form value in sync where the
  // platform supports it. No-op without ElementInternals.
  setFormValue(value) {
    try {
      this._internals?.setFormValue(value);
    } catch {
      // Not in a form / unsupported: nothing to do.
    }
  }

  formDisabledCallback(disabled) {
    this.disabled = disabled;
  }

  // True when the event originated on the host itself rather than
  // inside the shadow tree — e.g. a <label> click forwarded to the
  // labelled control, which should activate it like a direct click.
  isHostActivation(event) {
    return event.composedPath()[0] === this;
  }
}
