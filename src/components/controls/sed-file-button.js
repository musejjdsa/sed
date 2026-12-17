// <sed-file-button> — button-styled file picker:
//   <sed-file-button accept="image/png,image/jpeg">Load image…</sed-file-button>
// Wraps a hidden native <input type="file"> in its shadow tree; the
// OS file dialog itself is the one piece that stays native (there is
// no web API to replace it). Fires input + change with
// detail { files } (also readable as .files), and resets the input
// after each pick so choosing the same file twice re-fires.

import { SedControl, baseStyles, buttonFaceStyles, emit } from './base.js';

const styles = `
  ${baseStyles}
  ${buttonFaceStyles}
  :host {
    display: inline-flex;
    vertical-align: middle;
  }
  input { display: none; }
`;

export class SedFileButton extends SedControl {
  static observedAttributes = [
    ...SedControl.observedAttributes, 'accept', 'multiple', 'variant',
  ];

  constructor() {
    super({ delegatesFocus: true });
    this.shadowRoot.innerHTML = `
      <style>${styles}</style>
      <span class="face focusable" part="face" role="button" tabindex="0">
        <slot></slot>
      </span>
      <input type="file" tabindex="-1" aria-hidden="true">`;
    this._face = this.shadowRoot.querySelector('.face');
    this._input = this.shadowRoot.querySelector('input');
    this._files = [];

    this._face.addEventListener('click', () => this.openPicker());
    this.addEventListener('click', (event) => {
      // A <label> click is forwarded to the host, not the face.
      if (this.isHostActivation(event)) this.openPicker();
    });
    this._face.addEventListener('keydown', (event) => {
      if (this.disabled) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        event.stopPropagation();
        this.openPicker();
      }
    });
    this._input.addEventListener('change', () => {
      this._files = [...this._input.files];
      // Reset so picking the same file again re-fires change. The
      // File objects above stay valid for the caller's async read.
      this._input.value = '';
      if (!this._files.length) return;
      emit(this, 'input', { files: this.files });
      emit(this, 'change', { files: this.files });
    });
  }

  connectedCallback() {
    this.syncAccept();
    this.syncAriaLabel(this.getAttribute('aria-label'));
    this.syncDisabled();
  }

  get accept() { return this.getAttribute('accept') ?? ''; }
  set accept(next) { this.setAttribute('accept', next); }
  get multiple() { return this.hasAttribute('multiple'); }
  set multiple(next) { this.toggleAttribute('multiple', Boolean(next)); }
  get files() { return [...this._files]; }

  attributeChangedCallback(name, old, value) {
    super.attributeChangedCallback(name, old, value);
    if (name === 'accept' || name === 'multiple') this.syncAccept();
  }

  syncAccept() {
    if (this.accept) this._input.setAttribute('accept', this.accept);
    else this._input.removeAttribute('accept');
    this._input.multiple = this.multiple;
  }

  syncAriaLabel(value) {
    if (value) this._face.setAttribute('aria-label', value);
    else this._face.removeAttribute('aria-label');
  }

  syncDisabled() {
    this._face.tabIndex = this.disabled ? -1 : 0;
    this._input.disabled = this.disabled;
    if (this.disabled) this._face.setAttribute('aria-disabled', 'true');
    else this._face.removeAttribute('aria-disabled');
  }

  focus(options) { this._face.focus(options); }
  blur() { this._face.blur(); }

  openPicker() {
    if (!this.disabled) this._input.click();
  }
}
