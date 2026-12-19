// <view-pane> — one of the four view panes: a header of icon toggle
// buttons (view options Front/Right/Rear/Left/Top/Perspective,
// duplicates allowed, then a separator, then rendering style
// Rendered/Solids/Wireframe — selected bright, unselected dimmed),
// zoom/frame buttons at the top-right, over the Three.js viewport.
// Reference images are scene planes now, drawn by ThreeView. The pane
// itself owns no camera/renderer — modeler-app creates a CameraRig +
// ThreeView + Controller per pane and wires them to the elements
// exposed here (`viewport`, `canvasHost`).
//
// Events (bubbling): 'pane-activate', 'pane-view-change',
// 'pane-render-mode-change', 'pane-grid-change', 'pane-zoom' and
// 'pane-frame', with detail { paneId, view?/renderMode?/visible?/
// factor? }. Clicking anywhere in the pane activates it.

import { VIEW_DEFS } from '../view/cameras.js';
import { RENDER_MODES, RENDER_MODE_DEFS } from '../view/render-modes.js';
import { VIEWS } from '../app/store.js';
import {
  VIEW_ICONS, RENDER_MODE_ICONS, PANE_ACTION_ICONS, GRID_ICON,
} from './icons.js';

const RENDER_MODE_HINTS = {
  rendered: 'Rendered — lit/shaded, masks cut',
  solids: 'Solids — flat fill, masks ghosted',
  wireframe: 'Wireframe — edges only, masks ghosted',
};

export class ViewPane extends HTMLElement {
  connectedCallback() {
    if (this.viewport) return; // already built
    const viewButtons = VIEWS.map((view) => {
      const label = `${VIEW_DEFS[view].label} view (${VIEW_DEFS[view].key})`;
      return `
        <sed-tooltip text="${label}">
          <sed-button variant="icon" toggle data-view-button="${view}"
            aria-label="${label}">${VIEW_ICONS[view]}</sed-button>
        </sed-tooltip>`;
    }).join('');
    const renderButtons = RENDER_MODES.map((mode) => `
        <sed-tooltip text="${RENDER_MODE_HINTS[mode]}">
          <sed-button variant="icon" toggle data-render-button="${mode}"
            aria-label="${RENDER_MODE_DEFS[mode].label} rendering">${RENDER_MODE_ICONS[mode]}</sed-button>
        </sed-tooltip>`).join('');
    const actionButtons = [
      ['zoom-in', 'Zoom in'],
      ['zoom-out', 'Zoom out'],
      ['frame', 'Frame selection (F)'],
    ].map(([action, label]) => `
        <sed-tooltip text="${label}">
          <sed-button variant="icon" data-pane-action="${action}"
            aria-label="${label}">${PANE_ACTION_ICONS[action]}</sed-button>
        </sed-tooltip>`).join('');
    this.innerHTML = `
      <div class="pane-header">
        <div class="pane-header-group" role="group" aria-label="View">${viewButtons}</div>
        <span class="pane-header-separator" aria-hidden="true"></span>
        <div class="pane-header-group" role="group" aria-label="Rendering style">${renderButtons}</div>
        <span class="pane-header-separator" aria-hidden="true"></span>
        <div class="pane-header-group" role="group" aria-label="Grid">
          <sed-tooltip text="Show grid in this pane">
            <sed-button variant="icon" toggle data-grid-button
              aria-label="Show grid in this pane">${GRID_ICON}</sed-button>
          </sed-tooltip>
        </div>
        <div class="pane-header-right">
          ${actionButtons}
          <span class="pane-active-dot" aria-hidden="true"></span>
        </div>
      </div>
      <div class="viewport" data-viewport>
        <div class="canvas-host" data-canvas-host></div>
      </div>`;
    this.viewport = this.querySelector('[data-viewport]');
    this.canvasHost = this.querySelector('[data-canvas-host]');

    // Any pointer press in the pane makes it the active pane (capture, so
    // it happens before the controller starts a drag / a button clicks).
    this.addEventListener('pointerdown', () => this.emit('pane-activate'), true);
    this.querySelectorAll('[data-view-button]').forEach((button) => {
      button.addEventListener('click', () => {
        this.emit('pane-view-change', { view: button.dataset.viewButton });
        // Hand keyboard focus back to the app so 1–6 / mode keys work
        // immediately instead of being swallowed by the button.
        button.blur();
      });
    });
    this.querySelectorAll('[data-render-button]').forEach((button) => {
      button.addEventListener('click', () => {
        this.emit('pane-render-mode-change', { renderMode: button.dataset.renderButton });
        button.blur();
      });
    });
    const gridButton = this.querySelector('[data-grid-button]');
    gridButton.addEventListener('click', () => {
      this.emit('pane-grid-change', { visible: !this.gridVisible });
      gridButton.blur();
    });
    this.querySelectorAll('[data-pane-action]').forEach((button) => {
      button.addEventListener('click', () => {
        const action = button.dataset.paneAction;
        if (action === 'frame') this.emit('pane-frame');
        else this.emit('pane-zoom', { factor: action === 'zoom-in' ? 1.25 : 0.8 });
        button.blur();
      });
    });
    // Reflect any view/mode set before the header was built.
    if (this.viewType) this.setViewType(this.viewType);
    if (this.renderMode) this.setRenderMode(this.renderMode);
    this.setGridVisible(this.gridVisible !== false);
  }

  emit(type, detail = {}) {
    this.dispatchEvent(new CustomEvent(type, {
      bubbles: true,
      detail: { paneId: this.paneId, ...detail },
    }));
  }

  // Reflect the pane's view type in the toggle buttons. Does not
  // emit — modeler-app calls this when it changes the view itself.
  setViewType(view) {
    this.viewType = view;
    this.querySelectorAll?.('[data-view-button]').forEach((button) => {
      button.pressed = button.dataset.viewButton === view;
    });
  }

  // Reflect the pane's rendering mode in the toggle buttons. Does
  // not emit.
  setRenderMode(mode) {
    this.renderMode = mode;
    this.querySelectorAll?.('[data-render-button]').forEach((button) => {
      button.pressed = button.dataset.renderButton === mode;
    });
  }

  // Reflect this pane's grid visibility in its header toggle.
  // Does not emit.
  setGridVisible(visible) {
    this.gridVisible = Boolean(visible);
    const button = this.querySelector?.('[data-grid-button]');
    if (button) button.pressed = this.gridVisible;
  }

  setActive(active) {
    this.classList.toggle('active', active);
  }

}
