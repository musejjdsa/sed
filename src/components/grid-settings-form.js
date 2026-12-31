// Shared grid-settings form: the top-bar popover (quick access)
// and Preferences > All Preferences > Grid render the same
// controls over the same store fields, so the two surfaces can
// never disagree. The modal passes spotlightDetails to add the
// spotlight size/feather/opacity/colour section; the popover
// stays the short form. Every control live-applies to the store
// (panes rebuild, layout persists on the 'grid' event).

import { escapeHtml } from './escape-html.js';
import {
  formatLength, parseLengthToMetres, unitSystemShortLabel,
} from '../model/units.js';

const pct = (v) => `${Math.round(v * 100)}%`;

const colorRow = (field, label, value, disabled = false) => `
  <label class="grid-pop-row">
    <span>${label}</span>
    <span class="material-color-row">
      <input type="color" data-gs-color="${field}"
        aria-label="${label} colour" value="${escapeHtml(value)}"
        ${disabled ? 'disabled' : ''}>
      <span class="material-color-value">${escapeHtml(value)}</span>
    </span>
  </label>`;

const sliderRow = (field, label, value, { min, max, step, format }) => `
  <label class="grid-pop-row">
    <span>${label} <span data-gs-out="${field}">${format(value)}</span></span>
    <sed-slider min="${min}" max="${max}" step="${step}"
      data-gs-range="${field}" data-gs-format="${format === pct ? 'pct' : 'mult'}"
      aria-label="${label}" value="${value}"></sed-slider>
  </label>`;

const opacityRow = (field, label, value) => sliderRow(
  field, label, value, { min: 0, max: 1, step: 0.01, format: pct },
);

export const gridSettingsFormHtml = (store, { spotlightDetails = false } = {}) => {
  const cfg = store.gridSettings;
  const unitLabel = unitSystemShortLabel(store.unitSystem);
  return `
    <label class="grid-pop-row"><span>Cell (${unitLabel})</span>
      <sed-input type="text" unit="m" unit-system="${store.unitSystem}"
        min="0.05" step="0.05" data-gs-cell
        aria-label="Grid cell size (${unitLabel})"
        value="${escapeHtml(formatLength(store.grid.cell, store.unitSystem))}"></sed-input>
    </label>
    <label class="grid-pop-row"><span>Major every</span>
      <sed-input type="number" min="1" max="50" step="1" data-gs-major-every
        aria-label="Major line every N cells" value="${cfg.majorEvery}"></sed-input>
    </label>
    <sed-checkbox data-gs-snap ${store.grid.snap ? 'checked' : ''}>Snap to grid</sed-checkbox>
    ${spotlightDetails ? '' : `<sed-checkbox data-gs-spotlight ${store.spotlightGrid ? 'checked' : ''}>Spotlight grid (Perspective)</sed-checkbox>`}
    ${spotlightDetails ? `
    <div class="grid-pop-subtitle">Spotlight grid</div>
    <sed-checkbox data-gs-spotlight ${store.spotlightGrid ? 'checked' : ''}>Spotlight grid (Perspective)</sed-checkbox>
    ${sliderRow('spotlightSize', 'Spotlight size', cfg.spotlightSize, {
    min: 0.5, max: 3, step: 0.05, format: (v) => `${v.toFixed(2)}×`,
  })}
    ${sliderRow('spotlightFeather', 'Feather from', cfg.spotlightFeather, {
    min: 0, max: 0.95, step: 0.01, format: pct,
  })}
    ${opacityRow('spotlightOpacity', 'Spotlight opacity', cfg.spotlightOpacity)}
    <sed-checkbox data-gs-spotlight-color-override
      ${cfg.spotlightColorOverride ? 'checked' : ''}>Spotlight colour override</sed-checkbox>
    ${colorRow('spotlightColor', 'Spotlight colour', cfg.spotlightColor, !cfg.spotlightColorOverride)}
    ` : ''}
    ${colorRow('minorColor', 'Minor', cfg.minorColor)}
    ${opacityRow('minorOpacity', 'Minor opacity', cfg.minorOpacity)}
    ${colorRow('majorColor', 'Major', cfg.majorColor)}
    ${opacityRow('majorOpacity', 'Major opacity', cfg.majorOpacity)}
    <sed-checkbox data-gs-axes ${cfg.showAxes ? 'checked' : ''}>Axis lines</sed-checkbox>
    ${colorRow('axis0', 'X axis', cfg.axisColors[0])}
    ${colorRow('axis1', 'Y axis', cfg.axisColors[1])}
    ${colorRow('axis2', 'Z axis', cfg.axisColors[2])}
    ${opacityRow('axisOpacity', 'Axis opacity', cfg.axisOpacity)}
    <sed-button data-gs-reset>Reset grid defaults</sed-button>`;
};

// Wire a rendered form (scoped to `root`) to the store.
// `onRerender` refreshes the host surface after structural
// changes (reset, colour-override toggle enabling its swatch).
export const wireGridSettingsForm = (root, store, { onRerender } = {}) => {
  if (!root) return;
  root.querySelector('[data-gs-cell]')?.addEventListener('change', (event) => {
    const value = parseLengthToMetres(event.target.value, store.unitSystem);
    if (value !== null && value > 0) store.setGrid({ cell: value });
    event.target.value = formatLength(store.grid.cell, store.unitSystem);
  });
  root.querySelector('[data-gs-major-every]')
    ?.addEventListener('change', (event) => {
      const value = Number.parseInt(event.target.value, 10);
      if (Number.isInteger(value)) store.setGridSettings({ majorEvery: value });
      event.target.value = store.gridSettings.majorEvery;
    });
  root.querySelector('[data-gs-snap]')?.addEventListener('change', (event) => {
    store.setGrid({ snap: event.target.checked });
  });
  root.querySelector('[data-gs-spotlight]')
    ?.addEventListener('change', (event) => {
      store.setSpotlightGrid(event.target.checked);
    });
  root.querySelector('[data-gs-spotlight-color-override]')
    ?.addEventListener('change', (event) => {
      store.setGridSettings({
        spotlightColorOverride: event.target.checked,
      });
      onRerender?.();
    });
  root.querySelector('[data-gs-axes]')?.addEventListener('change', (event) => {
    store.setGridSettings({ showAxes: event.target.checked });
  });
  root.querySelectorAll('[data-gs-color]').forEach((input) => {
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
  root.querySelectorAll('[data-gs-range]').forEach((slider) => {
    slider.addEventListener('input', () => {
      const field = slider.dataset.gsRange;
      const value = Number.parseFloat(slider.value);
      const out = root.querySelector(`[data-gs-out="${field}"]`);
      if (out) {
        out.textContent = slider.dataset.gsFormat === 'mult'
          ? `${value.toFixed(2)}×`
          : pct(value);
      }
      store.setGridSettings({ [field]: value });
    });
  });
  root.querySelector('[data-gs-reset]')?.addEventListener('click', () => {
    store.resetGridSettings();
    onRerender?.(); // refresh values, surface stays open
  });
};
