// <library-dialog> — library item export prompt + Insert from
// Library picker, one modal with two modes (wall-in-dialog
// pattern: backdrop/Esc/Cancel, focus trap + return).
//
// Export mode prompts name / category / tags / description /
// variant name (prefilled from the item being re-exported or the
// selection); the editor stamps createdAt/updatedAt itself.
// Picker mode lists built-in items plus the browser-local
// library with search + category filter; Insert places the
// item, Delete removes a local item (built-ins are marked and
// cannot be deleted), Export Pack downloads the user's own
// items as one pack JSON. The app owns storage/downloads via events:
// 'library-export' { metadata, variantName },
// 'library-insert' { itemId }, 'library-delete' { itemId },
// 'library-export-pack'.

import { escapeHtml } from './escape-html.js';
import {
  filterLocalLibrary, localLibraryCategories,
} from '../app/library-storage.js';
import {
  isBuiltinLibraryItem, userLibraryItems,
} from '../model/builtin-library.js';

const FOCUSABLE = [
  'sed-button:not([disabled])',
  'sed-input:not([disabled])',
  'sed-select:not([disabled])',
  'button:not([disabled])',
].join(', ');

export class LibraryDialog extends HTMLElement {
  constructor() {
    super();
    this._open = false;
    this._mode = 'export';
    this._returnFocus = null;
    this._items = [];
    this._query = '';
    this._category = '';
    this._prefill = {};
    this.addEventListener('keydown', (event) => this.onKeyDown(event));
    this.addEventListener('pointerdown', (event) => {
      if (event.target.classList?.contains('library-backdrop')) {
        this.close();
      }
    });
  }

  set store(store) {
    this._store = store;
    this.render();
  }

  set items(items) {
    this._items = items ?? [];
    if (this._open && this._mode === 'picker') this.render();
  }

  get isOpen() {
    return this._open;
  }

  openExport(prefill = {}) {
    this._mode = 'export';
    this._prefill = prefill;
    return this.open();
  }

  openPicker() {
    this._mode = 'picker';
    this._query = '';
    this._category = '';
    return this.open();
  }

  open() {
    if (!this._open) this._returnFocus = document.activeElement;
    this._open = true;
    this.render();
    this.querySelector(
      this._mode === 'export'
        ? '[data-library-name]' : '[data-library-search]',
    )?.focus();
    return true;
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
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      this.close();
      return;
    }
    if (event.key === 'Enter' && this._mode === 'export'
      && !event.target.closest?.('[data-library-cancel]')) {
      if (this.submitExport()) event.preventDefault();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [...this.querySelectorAll(FOCUSABLE)]
      .filter((el) => el.offsetParent !== null
        || el === document.activeElement);
    if (!focusable.length) return;
    const index = focusable.indexOf(document.activeElement);
    const next = event.shiftKey
      ? focusable[(index <= 0 ? focusable.length : index) - 1]
      : focusable[(index + 1) % focusable.length];
    event.preventDefault();
    next.focus();
  }

  fieldValue(selector) {
    return this.querySelector(selector)?.value?.trim() ?? '';
  }

  submitExport() {
    const name = this.fieldValue('[data-library-name]');
    if (!name) {
      this.querySelector('[data-library-name]')?.focus();
      return false;
    }
    this.dispatchEvent(new CustomEvent('library-export', {
      bubbles: true,
      detail: {
        metadata: {
          name,
          category: this.fieldValue('[data-library-category]'),
          tags: this.fieldValue('[data-library-tags]'),
          description: this.fieldValue('[data-library-description]'),
        },
        variantName: this.fieldValue('[data-library-variant]')
          || 'Default',
      },
    }));
    this.close();
    return true;
  }

  render() {
    if (!this._open) {
      this.innerHTML = '';
      return;
    }
    const title = this._mode === 'export'
      ? 'Export Library Item' : 'Insert from Library';
    const body = this._mode === 'export'
      ? this.exportBody() : this.pickerBody();
    this.innerHTML = `
      <div class="library-backdrop">
        <div class="library-modal" role="dialog" aria-modal="true"
          aria-label="${title}">
          <div class="library-header">
            <span class="library-title">${title}</span>
            <sed-button data-library-close
              aria-label="Close">✕</sed-button>
          </div>
          <div class="library-body">${body}</div>
        </div>
      </div>`;
    this.querySelector('[data-library-close]')
      ?.addEventListener('click', () => this.close());
    if (this._mode === 'export') this.wireExport();
    else this.wirePicker();
  }

  exportBody() {
    const prefill = this._prefill;
    const categories = localLibraryCategories(this._items);
    const field = (label, attr, value, hint = '') => `
      <label class="field">
        <span>${label}${hint ? ` <span>${hint}</span>` : ''}</span>
        <sed-input type="text" ${attr}
          aria-label="${label}"
          value="${escapeHtml(value ?? '')}"></sed-input>
      </label>`;
    return `
      ${field('Name', 'data-library-name', prefill.name)}
      ${field('Category', 'data-library-category', prefill.category,
        categories.length
          ? `existing: ${escapeHtml(categories.join(', '))}` : '')}
      ${field('Tags', 'data-library-tags',
        Array.isArray(prefill.tags)
          ? prefill.tags.join(', ') : prefill.tags,
        'comma-separated')}
      ${field('Description', 'data-library-description',
        prefill.description)}
      ${field('Variant name', 'data-library-variant',
        prefill.variantName ?? 'Default',
        'e.g. Closed, Open Inward')}
      <p class="hint">Saved as JSON and to your local library.
        Dates are stamped by the editor. Placed items are
        transform-only; edit by opening the item JSON.</p>
      <div class="library-actions">
        <sed-button data-library-cancel>Cancel</sed-button>
        <sed-button data-library-submit>Export</sed-button>
      </div>`;
  }

  wireExport() {
    this.querySelector('[data-library-cancel]')
      ?.addEventListener('click', () => this.close());
    this.querySelector('[data-library-submit]')
      ?.addEventListener('click', () => this.submitExport());
  }

  pickerBody() {
    const categories = localLibraryCategories(this._items);
    const shown = filterLocalLibrary(
      this._items, this._query, this._category,
    );
    const rows = shown.map((item) => {
      const { metadata } = item;
      const builtin = isBuiltinLibraryItem(item);
      const detail = [
        builtin ? 'Built-in' : '',
        metadata.category,
        `${item.variants.length} variant(s)`,
        metadata.tags.join(', '),
      ].filter(Boolean).join(' · ');
      return `
      <div class="library-row">
        <div class="library-row-text">
          <span class="library-row-name">${escapeHtml(metadata.name)}</span>
          <span class="library-row-detail">${escapeHtml(detail)}</span>
          ${metadata.description
            ? `<span class="library-row-detail">${escapeHtml(metadata.description)}</span>`
            : ''}
        </div>
        <sed-button data-library-insert="${escapeHtml(metadata.id)}">
          Insert</sed-button>
        ${builtin ? '' : `<sed-button data-library-delete="${escapeHtml(metadata.id)}"
          aria-label="Delete ${escapeHtml(metadata.name)} from library"
          title="Delete from local library">✕</sed-button>`}
      </div>`;
    }).join('');
    return `
      <label class="field">
        <span>Search</span>
        <sed-input type="text" data-library-search
          aria-label="Search library"
          value="${escapeHtml(this._query)}"></sed-input>
      </label>
      <label class="field">
        <span>Category</span>
        <sed-select data-library-category-filter
          aria-label="Category filter"
          value="${escapeHtml(this._category)}">
          <sed-option value="">All categories</sed-option>
          ${categories.map((category) => `
          <sed-option value="${escapeHtml(category)}">${escapeHtml(category)}</sed-option>`).join('')}
        </sed-select>
      </label>
      <div class="library-list">
        ${rows || (this._items.length
          ? '<p class="hint">No library items match.</p>'
          : '<p class="hint">No library items yet — export '
            + 'a selection, or import an item/pack JSON.</p>')}
      </div>
      <div class="library-actions">
        <sed-button data-library-export-pack
          title="Download your own library items as one pack JSON"
          ${userLibraryItems(this._items).length ? '' : 'disabled'}>
          Export Pack…</sed-button>
        <sed-button data-library-cancel>Close</sed-button>
      </div>`;
  }

  wirePicker() {
    const search = this.querySelector('[data-library-search]');
    search?.addEventListener('input', () => {
      this._query = search.value;
      const caret = search.selectionStart;
      this.render();
      const next = this.querySelector('[data-library-search]');
      next?.focus();
      if (caret !== undefined && next) {
        try { next.selectionStart = caret; } catch { /* noop */ }
      }
    });
    this.querySelector('[data-library-category-filter]')
      ?.addEventListener('change', (event) => {
        this._category = event.target.value;
        this.render();
      });
    this.querySelectorAll('[data-library-insert]')
      .forEach((button) => button.addEventListener('click', () => {
        this.dispatchEvent(new CustomEvent('library-insert', {
          bubbles: true,
          detail: { itemId: button.dataset.libraryInsert },
        }));
        this.close();
      }));
    this.querySelectorAll('[data-library-delete]')
      .forEach((button) => button.addEventListener('click', () => {
        this.dispatchEvent(new CustomEvent('library-delete', {
          bubbles: true,
          detail: { itemId: button.dataset.libraryDelete },
        }));
      }));
    this.querySelector('[data-library-export-pack]')
      ?.addEventListener('click', () => {
        this.dispatchEvent(new CustomEvent('library-export-pack', {
          bubbles: true,
        }));
      });
    this.querySelector('[data-library-cancel]')
      ?.addEventListener('click', () => this.close());
  }
}
