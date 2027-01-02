// <preferences-dialog> — Preferences > All Preferences… modal:
// sidebar enumerating preference categories (preferences-model.js),
// content panel per category. Grid is the full grid-settings form
// (grid-settings-form.js, shared with the top-bar popover) plus
// the spotlight size/feather/opacity/colour section; General
// holds the theme placeholder (Dark active, Light disabled)
// and the Perspective-camera / nest-instances toggles;
// Walkthrough holds the player scale (presets + numeric) and
// the custom player height with its reset to the standard.
// Everything live-applies and persists through the store/layout,
// exactly like the popover — there is no Apply/Cancel.
//
// Dismissal: close button, Escape, or clicking the backdrop.
// Focus moves into the dialog on open, Tab cycles inside it
// (focus trap), and focus returns to the opener on close.
// Keystrokes inside the modal never reach the pane controllers,
// so modelling shortcuts can't fire behind it.

import {
  PREFERENCE_CATEGORIES, normalizePreferenceCategory,
} from './preferences-model.js';
import {
  gridSettingsFormHtml, wireGridSettingsForm,
} from './grid-settings-form.js';
import { escapeHtml } from './escape-html.js';
import {
  DEFAULT_WALK_HEIGHT, DEFAULT_WALK_SCALE, MAX_WALK_HEIGHT,
  MAX_WALK_SCALE, MIN_WALK_HEIGHT, MIN_WALK_SCALE,
  WALK_SCALE_PRESETS, formatWalkScale, walkDimensions,
  walkScaleLabel,
} from '../model/walkthrough.js';
import {
  UNIT_SYSTEMS, formatLength, formatSpeed, parseLengthToMetres,
  unitSystemLabel, unitSystemShortLabel,
} from '../model/units.js';

const FOCUSABLE = [
  'sed-button:not([disabled])',
  'sed-checkbox:not([disabled])',
  'sed-input:not([disabled])',
  'sed-slider:not([disabled])',
  'input[type="color"]:not([disabled])',
  'button:not([disabled])',
].join(', ');

export class PreferencesDialog extends HTMLElement {
  constructor() {
    super();
    this._open = false;
    this._category = normalizePreferenceCategory(null);
    this._returnFocus = null;
    this.addEventListener('keydown', (event) => this.onKeyDown(event));
    this.addEventListener('pointerdown', (event) => {
      // Backdrop click (the overlay itself, not the panel) closes.
      if (event.target.classList?.contains('prefs-backdrop')) this.close();
    });
  }

  set store(store) {
    this._store = store;
    store.addEventListener('change', ({ detail }) => {
      if (!['grid', 'diagnostics', 'appearance', 'perspective-camera',
        'outliner', 'walkthrough', 'units'].includes(detail.kind)
        || !this._open) return;
      // Don't clobber the control being edited (the form updates
      // its own readouts); external changes (popover/menu) sync
      // when focus is elsewhere.
      if (this.contains(document.activeElement)) return;
      this.render();
    });
    this.render();
  }

  get isOpen() {
    return this._open;
  }

  open(category = 'grid') {
    if (!this._store) return;
    this._category = normalizePreferenceCategory(category);
    if (!this._open) this._returnFocus = document.activeElement;
    this._open = true;
    this.render();
    // Land on the active category so keyboard users start in the
    // sidebar; Tab then walks the content.
    this.querySelector(`[data-prefs-category="${this._category}"]`)?.focus();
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
    // Modelling shortcuts must not fire behind the modal. The
    // controls' own handlers (shadow DOM) run before this bubble
    // listener, so stopping propagation here is safe.
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      this.close();
      return;
    }
    if (event.key !== 'Tab') return;
    // Focus trap: cycle within the dialog.
    const focusable = [...this.querySelectorAll(FOCUSABLE)]
      .filter((el) => el.offsetParent !== null || el === document.activeElement);
    if (!focusable.length) return;
    const index = focusable.indexOf(document.activeElement);
    const next = event.shiftKey
      ? focusable[(index <= 0 ? focusable.length : index) - 1]
      : focusable[(index + 1) % focusable.length];
    event.preventDefault();
    next.focus();
  }

  categoryHtml(store) {
    if (this._category === 'general') {
      return `
        <div class="grid-pop-subtitle">Units</div>
        <div class="prefs-preset-row" role="group" aria-label="Unit system">
          ${UNIT_SYSTEMS.map((system) => `
          <sed-button toggle data-unit-system="${system}"
            ${system === store.unitSystem ? 'pressed' : ''}
            aria-label="Units: ${unitSystemLabel(system)}">
            ${unitSystemLabel(system)}</sed-button>`).join('')}
        </div>
        <div class="prefs-theme-note">
          ${store.unitSystem === 'imperial'
            ? 'Lengths show as ft/in; a plain number is feet. '
              + 'Suffixes still work (2.5m, 250cm, 6in).'
            : 'Lengths show in metres; a plain number is metres. '
              + 'Suffixes still work (23.75ft, 6in, 250cm).'}
          Switching never changes the model.
        </div>
        <div class="grid-pop-subtitle">Views</div>
        <sed-checkbox data-show-perspective-camera
          ${store.showPerspectiveCamera ? 'checked' : ''}>
          Show Perspective Camera in Ortho Views
        </sed-checkbox>
        <div class="grid-pop-subtitle">Outliner</div>
        <sed-checkbox data-nest-instances
          ${store.nestInstancesInOutliner ? 'checked' : ''}>
          Nest Instances Under Parent
        </sed-checkbox>
        <sed-checkbox data-auto-expand-library
          ${store.autoExpandLibrarySubtrees ? 'checked' : ''}>
          Auto-expand Library Subtrees
        </sed-checkbox>
        <div class="grid-pop-subtitle">Theme</div>
        <div class="prefs-theme-row" aria-current="true">
          <span class="prefs-theme-check" aria-hidden="true">✓</span> Dark
        </div>
        <div class="prefs-theme-row prefs-theme-disabled" aria-disabled="true">
          <span class="prefs-theme-check" aria-hidden="true"></span> Light
          <span class="prefs-theme-note">not yet available</span>
        </div>`;
    }
    if (this._category === 'appearance') {
      const cfg = store.ghostSettings;
      const pct = (v) => `${Math.round(v * 100)}%`;
      return `
        <div class="grid-pop-subtitle">Ghost visibility</div>
        <label class="grid-pop-row">
          <span>Ghost fill opacity <span data-ghost-out="opacity">${pct(cfg.opacity)}</span></span>
          <sed-slider min="0" max="1" step="0.01" data-ghost-range="opacity"
            aria-label="Ghost fill opacity" value="${cfg.opacity}"></sed-slider>
        </label>
        <label class="grid-pop-row">
          <span>Ghost colour</span>
          <span class="material-color-row">
            <input type="color" data-ghost-color aria-label="Ghost colour"
              value="${escapeHtml(cfg.color)}">
            <span class="material-color-value">${escapeHtml(cfg.color)}</span>
          </span>
        </label>
        <sed-checkbox data-ghost-outline-only ${cfg.outlineOnly ? 'checked' : ''}>
          Outline only (no fill)
        </sed-checkbox>
        <label class="grid-pop-row">
          <span>Ghost edge opacity <span data-ghost-out="edgeOpacity">${pct(cfg.edgeOpacity)}</span></span>
          <sed-slider min="0" max="1" step="0.01" data-ghost-range="edgeOpacity"
            aria-label="Ghost edge opacity" value="${cfg.edgeOpacity}"></sed-slider>
        </label>
        <sed-button data-ghost-reset>Reset ghost defaults</sed-button>`;
    }
    if (this._category === 'walkthrough') {
      const dims = walkDimensions(store.walkScale);
      const len = (value) => formatLength(
        value, store.unitSystem, { withUnit: true },
      );
      return `
        <div class="grid-pop-subtitle">Player scale</div>
        <div class="prefs-preset-row" role="group"
          aria-label="Player scale presets">
          ${WALK_SCALE_PRESETS.map((preset) => `
          <sed-button toggle data-walk-scale-preset="${preset}"
            ${preset === dims.scale ? 'pressed' : ''}
            aria-label="Player scale ${formatWalkScale(preset)}">
            ${formatWalkScale(preset)}</sed-button>`).join('')}
        </div>
        <label class="grid-pop-row"><span>Scale</span>
          <sed-input type="number" min="${MIN_WALK_SCALE}"
            max="${MAX_WALK_SCALE}" step="0.01"
            data-walk-scale aria-label="Walkthrough player scale"
            value="${dims.scale}"></sed-input>
        </label>
        <label class="grid-pop-row">
          <span>Player height (${unitSystemShortLabel(store.unitSystem)})</span>
          <sed-input type="text" unit="m"
            unit-system="${store.unitSystem}"
            min="${MIN_WALK_HEIGHT}" max="${MAX_WALK_HEIGHT}"
            data-walk-height aria-label="Walkthrough player height"
            value="${escapeHtml(formatLength(dims.height, store.unitSystem))}"></sed-input>
        </label>
        <sed-button data-walk-height-reset
          ${dims.scale === DEFAULT_WALK_SCALE ? 'disabled' : ''}>
          Reset to Default (${len(DEFAULT_WALK_HEIGHT)})
        </sed-button>
        <div class="prefs-theme-note" data-walk-scale-readout>
          ${walkScaleLabel(dims.scale, store.unitSystem)} ·
          step ${len(dims.stepHeight)} ·
          walk ${formatSpeed(dims.speed, store.unitSystem)}.
          A custom height sets the scale (height ÷ ${len(DEFAULT_WALK_HEIGHT)});
          presets update the height. Match it to the model:
          1/10 for a 1/10-scale building.
          [ and ] step presets while walking.
        </div>`;
    }
    if (this._category === 'diagnostics') {
      const cfg = store.diagnosticSettings;
      return `
        <sed-checkbox data-diag-enabled ${cfg.enabled ? 'checked' : ''}>
          Record diagnostics
        </sed-checkbox>
        <label class="grid-pop-row"><span>History size (actions)</span>
          <sed-input type="number" min="10" max="1000" step="10"
            data-diag-history aria-label="Diagnostic history size"
            value="${cfg.historySize}"></sed-input>
        </label>
        <div class="prefs-theme-note">
          ${store.diagnostics.length} entr${store.diagnostics.length === 1 ? 'y' : 'ies'} recorded this session.
          View &gt; Diagnostics shows the log; entries are not kept
          between sessions.
        </div>
        <sed-button data-diag-clear-history
          ${store.diagnostics.length ? '' : 'disabled'}>
          Clear Diagnostic History
        </sed-button>`;
    }
    return gridSettingsFormHtml(store, { spotlightDetails: true });
  }

  render() {
    const store = this._store;
    if (!store || !this._open) {
      this.innerHTML = '';
      return;
    }
    const label = PREFERENCE_CATEGORIES
      .find((category) => category.id === this._category)?.label ?? '';
    this.innerHTML = `
      <div class="prefs-backdrop">
        <div class="prefs-modal" role="dialog" aria-modal="true"
          aria-label="All Preferences">
          <div class="prefs-header">
            <span class="prefs-title">All Preferences</span>
            <sed-button data-prefs-close aria-label="Close preferences">✕</sed-button>
          </div>
          <div class="prefs-body">
            <nav class="prefs-sidebar" aria-label="Preference categories">
              ${PREFERENCE_CATEGORIES.map((category) => `
              <button type="button" class="prefs-category"
                data-prefs-category="${category.id}"
                ${category.id === this._category ? 'aria-current="true"' : ''}>
                ${category.label}
              </button>`).join('')}
            </nav>
            <section class="prefs-content" aria-label="${label} preferences">
              <div class="grid-pop-title">${label}</div>
              ${this.categoryHtml(store)}
            </section>
          </div>
        </div>
      </div>`;
    this.querySelector('[data-prefs-close]')
      .addEventListener('click', () => this.close());
    this.querySelectorAll('[data-prefs-category]').forEach((button) => {
      button.addEventListener('click', () => {
        this._category = normalizePreferenceCategory(button.dataset.prefsCategory);
        this.render();
        this.querySelector(
          `[data-prefs-category="${this._category}"]`,
        )?.focus();
      });
    });
    if (this._category === 'general') {
      this.querySelectorAll('[data-unit-system]').forEach((button) => {
        button.addEventListener('click', () => {
          store.setUnitSystem(button.dataset.unitSystem);
          this.render();
          this.querySelector(
            `[data-unit-system="${store.unitSystem}"]`,
          )?.focus();
        });
      });
      this.querySelector('[data-show-perspective-camera]')
        ?.addEventListener('change', (event) => {
          store.setShowPerspectiveCamera(event.target.checked);
        });
      this.querySelector('[data-nest-instances]')
        ?.addEventListener('change', (event) => {
          store.setNestInstancesInOutliner(event.target.checked);
        });
      this.querySelector('[data-auto-expand-library]')
        ?.addEventListener('change', (event) => {
          store.setAutoExpandLibrarySubtrees(event.target.checked);
        });
    }
    if (this._category === 'walkthrough') {
      this.querySelectorAll('[data-walk-scale-preset]')
        .forEach((button) => {
          button.addEventListener('click', () => {
            store.setWalkScale(
              Number.parseFloat(button.dataset.walkScalePreset),
            );
            this.render();
            this.querySelector(
              `[data-walk-scale-preset="${store.walkScale}"]`,
            )?.focus();
          });
        });
      this.querySelector('[data-walk-scale]')
        ?.addEventListener('change', (event) => {
          const value = Number.parseFloat(event.target.value);
          if (Number.isFinite(value) && value > 0) {
            store.setWalkScale(value);
          }
          this.render();
          this.querySelector('[data-walk-scale]')?.focus();
        });
      this.querySelector('[data-walk-height]')
        ?.addEventListener('change', (event) => {
          // Length field: plain numbers are metres or feet per
          // the unit system, suffixes (1.65m, 5' 5", 65in) win.
          const height = parseLengthToMetres(
            event.target.value, store.unitSystem,
          );
          if (height !== null && height > 0) {
            store.setWalkHeight(height);
          }
          this.render();
          this.querySelector('[data-walk-height]')?.focus();
        });
      this.querySelector('[data-walk-height-reset]')
        ?.addEventListener('click', () => {
          store.resetWalkHeight();
          this.render();
          // The reset button disables itself at the default, so
          // land focus on the height field it just restored.
          this.querySelector('[data-walk-height]')?.focus();
        });
    }
    if (this._category === 'diagnostics') {
      this.querySelector('[data-diag-enabled]')
        ?.addEventListener('change', (event) => {
          store.setDiagnosticSettings({ enabled: event.target.checked });
        });
      this.querySelector('[data-diag-history]')
        ?.addEventListener('change', (event) => {
          const value = Number.parseInt(event.target.value, 10);
          if (Number.isInteger(value)) {
            store.setDiagnosticSettings({ historySize: value });
          }
          event.target.value = store.diagnosticSettings.historySize;
        });
      this.querySelector('[data-diag-clear-history]')
        ?.addEventListener('click', () => {
          store.clearDiagnostics();
          this.render();
          this.querySelector('[data-prefs-category="diagnostics"]')?.focus();
        });
    }
    if (this._category === 'appearance') {
      this.querySelectorAll('[data-ghost-range]').forEach((slider) => {
        slider.addEventListener('input', () => {
          const field = slider.dataset.ghostRange;
          const value = Number.parseFloat(slider.value);
          const out = this.querySelector(`[data-ghost-out="${field}"]`);
          if (out) out.textContent = `${Math.round(value * 100)}%`;
          store.setGhostSettings({ [field]: value });
        });
      });
      this.querySelector('[data-ghost-color]')
        ?.addEventListener('input', (event) => {
          event.target.nextElementSibling.textContent = event.target.value;
          store.setGhostSettings({ color: event.target.value });
        });
      this.querySelector('[data-ghost-outline-only]')
        ?.addEventListener('change', (event) => {
          store.setGhostSettings({ outlineOnly: event.target.checked });
        });
      this.querySelector('[data-ghost-reset]')
        ?.addEventListener('click', () => {
          store.resetGhostSettings();
          this.render();
          this.querySelector('[data-ghost-reset]')?.focus();
        });
    }
    if (this._category === 'grid') {
      const content = this.querySelector('.prefs-content');
      wireGridSettingsForm(content, store, {
        onRerender: () => {
          // Reset / colour-override toggle: refresh values but
          // keep focus where it was (same control, new node).
          const active = document.activeElement;
          const selector = active?.dataset?.gsReset !== undefined
            ? '[data-gs-reset]'
            : '[data-gs-spotlight-color-override]';
          this.render();
          this.querySelector(selector)?.focus();
        },
      });
    }
  }
}
