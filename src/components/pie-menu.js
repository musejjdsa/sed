// <pie-menu> — radial mode/gizmo picker (pie-menu-model.js).
// Alt+Q opens it at the cursor (Q alone is the Select gizmo,
// Space/right-drag pan, so Alt+Q is the free chord); View menu
// opens it centred. Flick toward a slice and release Alt, or
// click a slice, to apply; releasing Alt with the cursor still
// in the centre dead zone leaves it open for a click. Escape
// or a click outside cancels. Applying dispatches
// 'pie-menu-action' ({ kind: 'mode'|'gizmo', value }); the
// current mode/gizmo slices are marked.

import {
  PIE_LABEL_RADIUS, PIE_RADIUS, PIE_SLICES, clampPieCenter,
  isCurrentSlice, piePoint, pieSectorPath, pieSliceAt,
} from './pie-menu-model.js';
import { escapeHtml } from './escape-html.js';

export class PieMenu extends HTMLElement {
  constructor() {
    super();
    this._open = false;
    this._center = [0, 0];
    this._highlight = null;
    this._altHeld = false;
    this.addEventListener('pointermove', (event) => this.onPointerMove(event));
    this.addEventListener('pointerdown', (event) => this.onPointerDown(event));
    this.addEventListener('keydown', (event) => this.onKeyDown(event), true);
    this.addEventListener('keyup', (event) => this.onKeyUp(event), true);
  }

  set store(store) {
    this._store = store;
  }

  get isOpen() {
    return this._open;
  }

  // `altHeld`: opened by the Alt+Q chord, so releasing Alt
  // with a slice highlighted applies it (flick-and-release).
  open(x, y, { altHeld = false } = {}) {
    if (!this._store) return;
    this._open = true;
    this._altHeld = altHeld;
    this._highlight = null;
    this._center = clampPieCenter(
      x, y, window.innerWidth, window.innerHeight,
    );
    this.render();
    this.querySelector('.pie-menu')?.focus();
  }

  close() {
    if (!this._open) return;
    this._open = false;
    this._altHeld = false;
    this._highlight = null;
    this.innerHTML = '';
  }

  render() {
    const [cx, cy] = this._center;
    const size = PIE_RADIUS * 2;
    const sectors = PIE_SLICES.map((slice) => `
      <path class="pie-slice${isCurrentSlice(slice, this._store.mode, this._store.gizmoMode) ? ' pie-current' : ''}"
        data-pie-slice="${slice.id}" d="${pieSectorPath(slice)}"></path>`).join('');
    const labels = PIE_SLICES.map((slice) => {
      const [lx, ly] = piePoint(slice.angle, PIE_LABEL_RADIUS);
      return `<span class="pie-label" data-pie-label="${slice.id}"
        style="left:${PIE_RADIUS + lx}px;top:${PIE_RADIUS + ly}px">
        ${escapeHtml(slice.label)}<small>${escapeHtml(slice.shortcut)}</small>
      </span>`;
    }).join('');
    this.innerHTML = `
      <div class="pie-backdrop">
        <div class="pie-menu" role="menu" tabindex="-1"
          aria-label="Mode and gizmo pie menu"
          style="left:${cx - PIE_RADIUS}px;top:${cy - PIE_RADIUS}px;width:${size}px;height:${size}px">
          <svg viewBox="${-PIE_RADIUS} ${-PIE_RADIUS} ${size} ${size}"
            width="${size}" height="${size}" aria-hidden="true">${sectors}</svg>
          ${labels}
          <span class="pie-center">${escapeHtml(this._store.mode)}<small>Alt+Q</small></span>
        </div>
      </div>`;
  }

  setHighlight(slice) {
    if (slice?.id === this._highlight?.id) return;
    this._highlight = slice;
    this.querySelectorAll('[data-pie-slice]').forEach((path) => {
      path.classList.toggle(
        'pie-highlight', path.dataset.pieSlice === slice?.id,
      );
    });
    this.querySelectorAll('[data-pie-label]').forEach((label) => {
      label.classList.toggle(
        'pie-highlight', label.dataset.pieLabel === slice?.id,
      );
    });
  }

  sliceAtEvent(event) {
    return pieSliceAt(
      event.clientX - this._center[0],
      event.clientY - this._center[1],
    );
  }

  onPointerMove(event) {
    if (!this._open) return;
    this.setHighlight(this.sliceAtEvent(event));
  }

  onPointerDown(event) {
    if (!this._open) return;
    event.preventDefault();
    const slice = this.sliceAtEvent(event);
    if (slice) this.apply(slice);
    else this.close(); // centre / outside: cancel
  }

  onKeyDown(event) {
    if (!this._open) return;
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      this.close();
    }
  }

  onKeyUp(event) {
    if (!this._open || event.key !== 'Alt') return;
    // Flick-and-release: apply the highlighted slice. Cursor
    // still centred (tap of Alt+Q): stay open for a click.
    if (this._altHeld && this._highlight) this.apply(this._highlight);
    this._altHeld = false;
  }

  apply(slice) {
    const { kind, value } = slice;
    this.close();
    this.dispatchEvent(new CustomEvent('pie-menu-action', {
      bubbles: true, detail: { kind, value },
    }));
  }
}
