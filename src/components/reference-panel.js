// <reference-panel> — per-view-type reference image (JPEG/PNG) shown
// fixed behind the transparent canvas of every pane set to that view.
// Acts on the active pane's view type; each of the six view types keeps
// its own image, opacity, scale and offset.

import { VIEW_DEFS } from '../view/cameras.js';

export class ReferencePanel extends HTMLElement {
  set store(store) {
    this._store = store;
    store.addEventListener('change', ({ detail }) => {
      if (detail.kind === 'view') this.render();
    });
    this.render();
  }

  render() {
    const store = this._store;
    if (!store) return;
    const viewLabel = VIEW_DEFS[store.view].label;
    const ref = store.references[store.view];
    const slider = (label, attr, min, max, step, value, format) => `
      <label class="field">
        <span>${label} <span data-output="${attr}">${format(value)}</span></span>
        <sed-slider min="${min}" max="${max}" step="${step}"
          value="${value}" data-ref="${attr}" aria-label="${label}"></sed-slider>
      </label>`;
    this.innerHTML = `
      <h2>Reference image — ${viewLabel} view</h2>
      <sed-file-button accept="image/png,image/jpeg" data-ref-file>
        ${ref?.dataUrl ? 'Replace image…' : 'Load JPEG / PNG…'}
      </sed-file-button>
      ${ref?.dataUrl ? `
        ${slider('Opacity', 'opacity', 0, 1, 0.01, ref.opacity, (v) => `${Math.round(v * 100)}%`)}
        ${slider('Scale', 'scale', 0.1, 3, 0.01, ref.scale, (v) => `${v.toFixed(2)}×`)}
        ${slider('Offset X (px)', 'offsetX', -600, 600, 1, ref.offsetX, (v) => `${v}`)}
        ${slider('Offset Y (px)', 'offsetY', -600, 600, 1, ref.offsetY, (v) => `${v}`)}
        <sed-button data-ref-remove>Remove image</sed-button>`
        : '<p class="hint">Fixed behind the canvas of every pane set to '
          + 'this view; model over it with adjustable opacity.</p>'}`;
    const fileButton = this.querySelector('[data-ref-file]');
    fileButton.addEventListener('change', ({ detail }) => {
      const [file] = detail.files;
      if (!file) return;
      const reader = new FileReader();
      reader.addEventListener('load', () => {
        store.setReference(store.view, { dataUrl: reader.result });
        store.setStatus(`Reference image set for the ${viewLabel} view`);
        this.render();
      });
      reader.readAsDataURL(file);
    });
    const formats = {
      opacity: (v) => `${Math.round(v * 100)}%`,
      scale: (v) => `${v.toFixed(2)}×`,
      offsetX: (v) => `${v}`,
      offsetY: (v) => `${v}`,
    };
    this.querySelectorAll('[data-ref]').forEach((input) => {
      input.addEventListener('input', () => {
        const value = Number.parseFloat(input.value);
        store.setReference(store.view, { [input.dataset.ref]: value });
        this.querySelector(`[data-output="${input.dataset.ref}"]`).textContent =
          formats[input.dataset.ref](value);
      });
    });
    this.querySelector('[data-ref-remove]')?.addEventListener('click', () => {
      store.setReference(store.view, null);
      this.render();
    });
  }
}
