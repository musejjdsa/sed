// <scenes-dialog> — File > Scenes…: the multi-scene library
// (IndexedDB, see src/app/scene-library.js). Lists named scenes
// with updated time + size; Open / New / Duplicate / Rename /
// Delete / Export per scene, storage usage in the footer.
// The app owns storage via events: 'scene-open' {id},
// 'scene-new', 'scene-duplicate' {id}, 'scene-rename' {id,name},
// 'scene-delete' {id}, 'scene-export' {id}.

import { escapeHtml } from './escape-html.js';
import { formatBytes } from '../app/scene-library.js';

const FOCUSABLE = [
  'sed-button:not([disabled])',
  'sed-input:not([disabled])',
  'button:not([disabled])',
].join(', ');

const formatUpdated = (updatedAt) => {
  if (!Number.isFinite(updatedAt)) return '';
  return new Date(updatedAt).toLocaleString([], {
    dateStyle: 'medium', timeStyle: 'short',
  });
};

export class ScenesDialog extends HTMLElement {
  constructor() {
    super();
    this._open = false;
    this._returnFocus = null;
    this._scenes = [];
    this._currentId = null;
    this._usage = null;
    this._backend = '';
    this._renamingId = null;
    this._confirmDeleteId = null;
    this.addEventListener('keydown', (event) => this.onKeyDown(event));
    this.addEventListener('pointerdown', (event) => {
      if (event.target.classList?.contains('scenes-backdrop')) {
        this.close();
      }
    });
  }

  set store(store) {
    this._store = store;
    this.render();
  }

  // { scenes, currentId, usage: {usage, quota, scenesBytes},
  //   backend }
  set data({ scenes, currentId, usage, backend }) {
    this._scenes = scenes ?? [];
    this._currentId = currentId ?? null;
    this._usage = usage ?? null;
    this._backend = backend ?? '';
    if (this._open) this.render();
  }

  get isOpen() {
    return this._open;
  }

  open() {
    if (!this._open) this._returnFocus = document.activeElement;
    this._open = true;
    this._renamingId = null;
    this._confirmDeleteId = null;
    this.render();
    this.querySelector('[data-scenes-new]')?.focus();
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
      if (this._renamingId || this._confirmDeleteId) {
        this._renamingId = null;
        this._confirmDeleteId = null;
        this.render();
      } else this.close();
      return;
    }
    if (event.key === 'Enter' && this._renamingId) {
      event.preventDefault();
      this.submitRename();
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

  dispatch(name, detail) {
    this.dispatchEvent(new CustomEvent(name, { bubbles: true, detail }));
  }

  submitRename() {
    const input = this.querySelector('[data-scenes-rename-input]');
    const name = input?.value?.trim() ?? '';
    if (!name) {
      input?.focus();
      return;
    }
    const id = this._renamingId;
    this._renamingId = null;
    this.dispatch('scene-rename', { id, name });
  }

  usageText() {
    if (!this._usage) return '';
    const { usage, quota, scenesBytes } = this._usage;
    const backend = this._backend === 'indexedDB'
      ? 'IndexedDB' : 'localStorage (IndexedDB unavailable)';
    const quotaText = quota
      ? ` of ${formatBytes(quota)} available` : '';
    return `${this._scenes.length} scene(s), `
      + `${formatBytes(scenesBytes)} of scenes · `
      + `${formatBytes(usage)} used${quotaText} · stored locally (${backend})`;
  }

  rowHtml(record) {
    const current = record.id === this._currentId;
    const detail = [
      current ? 'Current' : '',
      formatUpdated(record.updatedAt),
      formatBytes(record.size),
    ].filter(Boolean).join(' · ');
    if (this._renamingId === record.id) {
      return `
      <div class="scenes-row">
        <sed-input type="text" data-scenes-rename-input
          aria-label="Scene name"
          value="${escapeHtml(record.name)}"></sed-input>
        <sed-button data-scenes-rename-save>Save</sed-button>
        <sed-button data-scenes-rename-cancel>Cancel</sed-button>
      </div>`;
    }
    if (this._confirmDeleteId === record.id) {
      return `
      <div class="scenes-row">
        <div class="scenes-row-text">
          <span class="scenes-row-name">Delete “${escapeHtml(record.name)}”?</span>
          <span class="scenes-row-detail">This cannot be undone. Export first for a backup.</span>
        </div>
        <sed-button data-scenes-delete-confirm="${escapeHtml(record.id)}">Delete</sed-button>
        <sed-button data-scenes-delete-cancel>Cancel</sed-button>
      </div>`;
    }
    return `
      <div class="scenes-row${current ? ' scenes-row-current' : ''}">
        <div class="scenes-row-text">
          <span class="scenes-row-name">${escapeHtml(record.name)}</span>
          <span class="scenes-row-detail">${escapeHtml(detail)}</span>
        </div>
        <sed-button data-scenes-open="${escapeHtml(record.id)}"
          ${current ? 'disabled' : ''}>Open</sed-button>
        <sed-button data-scenes-duplicate="${escapeHtml(record.id)}"
          title="Duplicate scene">Duplicate</sed-button>
        <sed-button data-scenes-rename="${escapeHtml(record.id)}"
          title="Rename scene">Rename</sed-button>
        <sed-button data-scenes-export="${escapeHtml(record.id)}"
          title="Download this scene as JSON">Export…</sed-button>
        <sed-button data-scenes-delete="${escapeHtml(record.id)}"
          aria-label="Delete ${escapeHtml(record.name)}"
          title="Delete scene">✕</sed-button>
      </div>`;
  }

  render() {
    if (!this._open) {
      this.innerHTML = '';
      return;
    }
    this.innerHTML = `
      <div class="scenes-backdrop">
        <div class="scenes-modal" role="dialog" aria-modal="true"
          aria-label="Scenes">
          <div class="scenes-header">
            <span class="scenes-title">Scenes</span>
            <sed-button data-scenes-close aria-label="Close">✕</sed-button>
          </div>
          <div class="scenes-body">
            <div class="scenes-list">
              ${this._scenes.map((r) => this.rowHtml(r)).join('')
                || '<p class="hint">No scenes yet.</p>'}
            </div>
            <p class="hint">${escapeHtml(this.usageText())}</p>
            <div class="scenes-actions">
              <sed-button data-scenes-new>New Scene</sed-button>
              <sed-button data-scenes-cancel>Close</sed-button>
            </div>
          </div>
        </div>
      </div>`;
    this.wire();
    if (this._renamingId) {
      const input = this.querySelector('[data-scenes-rename-input]');
      input?.focus();
      input?.select?.();
    }
  }

  wire() {
    this.querySelector('[data-scenes-close]')
      ?.addEventListener('click', () => this.close());
    this.querySelector('[data-scenes-cancel]')
      ?.addEventListener('click', () => this.close());
    this.querySelector('[data-scenes-new]')
      ?.addEventListener('click', () => {
        this.dispatch('scene-new');
        this.close();
      });
    const on = (selector, fn) => {
      this.querySelectorAll(selector).forEach((button) => {
        button.addEventListener('click', () => fn(button));
      });
    };
    on('[data-scenes-open]', (button) => {
      this.dispatch('scene-open', { id: button.dataset.scenesOpen });
      this.close();
    });
    on('[data-scenes-duplicate]', (button) => {
      this.dispatch('scene-duplicate', {
        id: button.dataset.scenesDuplicate,
      });
    });
    on('[data-scenes-rename]', (button) => {
      this._renamingId = button.dataset.scenesRename;
      this._confirmDeleteId = null;
      this.render();
    });
    on('[data-scenes-export]', (button) => {
      this.dispatch('scene-export', { id: button.dataset.scenesExport });
    });
    on('[data-scenes-delete]', (button) => {
      this._confirmDeleteId = button.dataset.scenesDelete;
      this._renamingId = null;
      this.render();
    });
    this.querySelector('[data-scenes-rename-save]')
      ?.addEventListener('click', () => this.submitRename());
    this.querySelector('[data-scenes-rename-cancel]')
      ?.addEventListener('click', () => {
        this._renamingId = null;
        this.render();
      });
    on('[data-scenes-delete-confirm]', (button) => {
      this._confirmDeleteId = null;
      this.dispatch('scene-delete', {
        id: button.dataset.scenesDeleteConfirm,
      });
    });
    this.querySelector('[data-scenes-delete-cancel]')
      ?.addEventListener('click', () => {
        this._confirmDeleteId = null;
        this.render();
      });
  }
}
