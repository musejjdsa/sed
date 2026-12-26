// <command-palette> — Ctrl+K / Cmd+K search over every menu
// command (command-palette-model.js flattens menu-model.js).
// Type to filter (substring + fuzzy), Up/Down move (wrapping,
// disabled rows included so their reason stays readable),
// Enter runs the highlighted command, Escape or a backdrop
// click closes. Empty query lists recent commands first.
// Activating dispatches 'command-palette-action' ({ id });
// modeler-app records the recent and executes through the same
// dispatch as the menu bar (file-picker commands included).
//
// The search field is a <sed-input type="text"> like every
// other field; its Enter/Escape handling is intercepted in the
// capture phase below, before the field's commit/revert runs.

import { buildMenus, menuStateFromStore } from './menu-model.js';
import {
  defaultPaletteSelection, flattenMenuCommands, movePaletteSelection,
  searchCommands,
} from './command-palette-model.js';
import { escapeHtml } from './escape-html.js';

export class CommandPalette extends HTMLElement {
  constructor() {
    super();
    this._open = false;
    this._commands = [];
    this._results = [];
    this._selected = -1;
    this._recentIds = [];
    this._returnFocus = null;
    // Capture: runs before the sed-input field's own keydown
    // (which would commit on Enter / revert+blur on Escape).
    this.addEventListener('keydown', (event) => this.onKeyDown(event), true);
    this.addEventListener('pointerdown', (event) => {
      if (event.target.classList?.contains('palette-backdrop')) this.close();
    });
  }

  set store(store) {
    this._store = store;
  }

  set recentIds(ids) {
    this._recentIds = ids ?? [];
  }

  get isOpen() {
    return this._open;
  }

  open() {
    if (!this._store) return;
    if (!this._open) this._returnFocus = document.activeElement;
    this._open = true;
    // Snapshot enabled/checked state at open, like a menu.
    this._commands = flattenMenuCommands(
      buildMenus(menuStateFromStore(this._store)),
    );
    this.render();
    this.updateResults('');
    this.querySelector('[data-palette-input]')?.focus();
  }

  close({ refocus = true } = {}) {
    if (!this._open) return;
    this._open = false;
    this.innerHTML = '';
    if (refocus) this._returnFocus?.focus?.();
    this._returnFocus = null;
  }

  toggle() {
    if (this._open) this.close();
    else this.open();
  }

  render() {
    this.innerHTML = `
      <div class="palette-backdrop">
        <div class="palette-modal" role="dialog" aria-modal="true"
          aria-label="Command palette">
          <sed-input type="text" data-palette-input
            placeholder="Type a command…" aria-label="Search commands">
          </sed-input>
          <ul class="palette-list" role="listbox"
            aria-label="Commands" data-palette-list></ul>
        </div>
      </div>`;
    const input = this.querySelector('[data-palette-input]');
    input.addEventListener('input', () => this.updateResults(input.value));
    const list = this.querySelector('[data-palette-list]');
    list.addEventListener('click', (event) => {
      const row = event.target.closest('[data-palette-index]');
      if (row) this.activate(Number(row.dataset.paletteIndex));
    });
    list.addEventListener('pointermove', (event) => {
      const row = event.target.closest('[data-palette-index]');
      if (row) this.select(Number(row.dataset.paletteIndex), { scroll: false });
    });
  }

  updateResults(query) {
    this._results = searchCommands(this._commands, query, this._recentIds);
    this._selected = defaultPaletteSelection(this._results);
    this.renderResults();
  }

  renderResults() {
    const list = this.querySelector('[data-palette-list]');
    if (!list) return;
    if (!this._results.length) {
      list.innerHTML = '<li class="palette-empty">No matching commands</li>';
      return;
    }
    list.innerHTML = this._results.map((command, index) => `
      <li class="palette-item${index === this._selected ? ' palette-selected' : ''}"
        role="option" id="palette-option-${index}"
        aria-selected="${index === this._selected}"
        ${command.disabled ? 'aria-disabled="true"' : ''}
        data-palette-index="${index}">
        <span class="palette-check" aria-hidden="true">${
          command.kind && command.checked ? '✓' : ''
        }</span>
        <span class="palette-main">
          <span class="palette-label">${escapeHtml(command.label)}</span>
          <span class="palette-path">${escapeHtml(command.path)}${
            command.recent ? ' · Recent' : ''
          }</span>
          ${command.disabled && command.disabledReason
            ? `<span class="palette-reason">${escapeHtml(command.disabledReason)}</span>`
            : ''}
        </span>
        ${command.shortcut
          ? `<span class="palette-shortcut">${escapeHtml(command.shortcut)}</span>`
          : ''}
      </li>`).join('');
    this.scrollSelectedIntoView();
  }

  scrollSelectedIntoView() {
    this.querySelector(`#palette-option-${this._selected}`)
      ?.scrollIntoView({ block: 'nearest' });
  }

  select(index, { scroll = true } = {}) {
    if (index === this._selected || !this._results[index]) return;
    this._selected = index;
    this.querySelectorAll('[data-palette-index]').forEach((row) => {
      const active = Number(row.dataset.paletteIndex) === index;
      row.classList.toggle('palette-selected', active);
      row.setAttribute('aria-selected', String(active));
    });
    if (scroll) this.scrollSelectedIntoView();
  }

  activate(index = this._selected) {
    const command = this._results[index];
    if (!command || command.disabled) return;
    const { id } = command;
    this.close();
    this.dispatchEvent(new CustomEvent('command-palette-action', {
      bubbles: true, detail: { id },
    }));
  }

  onKeyDown(event) {
    if (!this._open) return;
    // Modelling shortcuts must not fire behind the modal.
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      this.close();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      this.select(movePaletteSelection(
        this._selected,
        event.key === 'ArrowDown' ? 1 : -1,
        this._results.length,
      ));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      this.activate();
    } else if (event.key === 'Tab') {
      // Single-field dialog: keep focus in the search box.
      event.preventDefault();
      this.querySelector('[data-palette-input]')?.focus();
    }
  }
}
