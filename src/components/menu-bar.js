// <sed-menu-bar> — File / Edit / Model / View / Preferences.
// Renders the pure model in menu-model.js; activating an item
// dispatches a bubbling 'menu-action' ({ id }) that modeler-app
// handles. Import / Add Reference Image need a file first, so
// those open the OS picker here and dispatch 'import-scene'
// ({ text }) / 'add-reference-file' ({ file }) instead.
//
// Keyboard: Left/Right move between menus, Down opens + enters,
// Up/Down cycle items, Right opens a submenu, Left closes it,
// Enter/Space activates, Escape closes and refocuses the title.
// Hovering another title while a menu is open switches menus.

import { buildMenus, menuStateFromStore } from './menu-model.js';
import { escapeHtml } from './escape-html.js';
import { attachSubmenuHover } from './submenu-hover.js';

const itemHtml = (entry) => {
  if (entry.separator) return '<div class="menu-separator" role="separator"></div>';
  const role = entry.kind === 'checkbox'
    ? 'menuitemcheckbox'
    : entry.kind === 'radio'
      ? 'menuitemradio'
      : 'menuitem';
  const check = entry.kind
    ? `<span class="menu-check" aria-hidden="true">${entry.checked ? '✓' : ''}</span>`
    : '<span class="menu-check" aria-hidden="true"></span>';
  const button = `
    <button type="button" class="menu-item" role="${role}"
      data-menu-item="${escapeHtml(entry.id)}"
      ${entry.kind ? `aria-checked="${Boolean(entry.checked)}"` : ''}
      ${entry.submenu ? 'aria-haspopup="menu" aria-expanded="false"' : ''}
      ${entry.disabled ? 'disabled aria-disabled="true"' : ''}>
      ${check}<span class="menu-item-label">${escapeHtml(entry.label)}</span>
      ${entry.shortcut
        ? `<span class="menu-shortcut">${escapeHtml(entry.shortcut)}</span>` : ''}
      ${entry.submenu ? '<span class="menu-arrow" aria-hidden="true">▸</span>' : ''}
    </button>`;
  if (!entry.submenu) return button;
  return `<div class="menu-submenu-wrap">${button}
    <div class="menu-panel menu-subpanel" role="menu" hidden
      aria-label="${escapeHtml(entry.label)}">
      ${entry.submenu.map(itemHtml).join('')}
    </div></div>`;
};

export class MenuBar extends HTMLElement {
  set store(store) {
    this._store = store;
    this.openIndex = -1;
    store.addEventListener('change', ({ detail }) => {
      if (['scene', 'selection', 'mode', 'history', 'grid', 'normals',
        'cleave', 'inset', 'diagnostics', 'perspective-camera',
        'outliner', 'isolation', 'walkthrough'].includes(detail.kind)) this.render();
    });
    document.addEventListener('pointerdown', (event) => {
      if (this.openIndex >= 0 && !this.contains(event.target)) this.close();
    });
    this.render();
  }

  render() {
    const store = this._store;
    if (!store) return;
    // Re-rendering on store changes must not drop keyboard focus
    // from an open menu; remember what had it and restore.
    const active = document.activeElement;
    const focusKey = this.contains(active)
      ? (active.dataset.menuItem
        ? `[data-menu-item="${CSS.escape(active.dataset.menuItem)}"]`
        : active.dataset.menuTitle
          ? `[data-menu-title="${CSS.escape(active.dataset.menuTitle)}"]`
          : null)
      : null;
    const menus = buildMenus(menuStateFromStore(store));
    this.innerHTML = `
      <nav class="menu-bar" role="menubar" aria-label="Main menu">
        ${menus.map((menu, index) => `
        <div class="menu-wrap">
          <button type="button" class="menu-title" role="menuitem"
            data-menu-title="${escapeHtml(menu.id)}" data-menu-index="${index}"
            aria-haspopup="menu"
            aria-expanded="${this.openIndex === index}">
            ${escapeHtml(menu.label)}
          </button>
          <div class="menu-panel" role="menu" aria-label="${escapeHtml(menu.label)}"
            ${this.openIndex === index ? '' : 'hidden'}>
            ${menu.items.map(itemHtml).join('')}
          </div>
        </div>`).join('')}
      </nav>
      <input type="file" data-import-file accept="application/json,.json" hidden>
      <input type="file" data-reference-file accept="image/png,image/jpeg" hidden>
      <input type="file" data-library-file accept="application/json,.json" hidden>`;
    this.wire();
    if (focusKey) this.querySelector(focusKey)?.focus();
  }

  titles() {
    return [...this.querySelectorAll('[data-menu-title]')];
  }

  panel(index) {
    return this.titles()[index]?.nextElementSibling;
  }

  open(index, { focusFirst = false } = {}) {
    this.openIndex = index;
    this.titles().forEach((title, i) => {
      title.setAttribute('aria-expanded', String(i === index));
      const panel = this.panel(i);
      if (panel) panel.hidden = i !== index;
    });
    if (focusFirst) this.focusItem(index, 0);
  }

  close({ refocus = false } = {}) {
    const index = this.openIndex;
    this.openIndex = -1;
    this.titles().forEach((title, i) => {
      title.setAttribute('aria-expanded', 'false');
      const panel = this.panel(i);
      if (panel) panel.hidden = true;
    });
    this.querySelectorAll('.menu-subpanel').forEach((panel) => {
      panel.hidden = true;
    });
    if (refocus && index >= 0) this.titles()[index]?.focus();
  }

  // Enabled items of the open panel (or its open subpanel).
  items(panel) {
    return [...panel.querySelectorAll(':scope > .menu-item:not([disabled]),'
      + ' :scope > .menu-submenu-wrap > .menu-item:not([disabled])')];
  }

  focusItem(menuIndex, itemIndex) {
    const panel = this.panel(menuIndex);
    if (!panel) return;
    const items = this.items(panel);
    if (!items.length) return;
    items[(itemIndex + items.length) % items.length].focus();
  }

  activate(id) {
    this.close();
    if (id === 'import-scene') {
      this.querySelector('[data-import-file]').click();
      return;
    }
    if (id === 'add-reference') {
      this.querySelector('[data-library-file]')
      .addEventListener('change', async (event) => {
        const [file] = event.target.files;
        event.target.value = '';
        if (!file) return;
        this.dispatchEvent(new CustomEvent('import-library-items', {
          bubbles: true, detail: { text: await file.text() },
        }));
      });
    this.querySelector('[data-reference-file]').click();
      return;
    }
    if (id === 'import-library-items') {
      this.querySelector('[data-library-file]').click();
      return;
    }
    this.dispatchEvent(new CustomEvent('menu-action', {
      bubbles: true, detail: { id },
    }));
  }

  wire() {
    this.titles().forEach((title, index) => {
      title.addEventListener('click', () => {
        if (this.openIndex === index) this.close();
        else this.open(index);
      });
      title.addEventListener('mouseenter', () => {
        if (this.openIndex >= 0 && this.openIndex !== index) this.open(index);
      });
      title.addEventListener('keydown', (event) => {
        const count = this.titles().length;
        if (event.key === 'ArrowDown' || event.key === 'Enter'
          || event.key === ' ') {
          event.preventDefault();
          this.open(index, { focusFirst: true });
        } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
          event.preventDefault();
          const next = (index + (event.key === 'ArrowRight' ? 1 : -1)
            + count) % count;
          if (this.openIndex >= 0) this.open(next);
          this.titles()[next].focus();
        } else if (event.key === 'Escape') {
          this.close();
        }
      });
    });

    // Same hover-intent submenu behaviour as the outliner
    // context menu (Apply Transforms / Theme submenus).
    attachSubmenuHover(this);
    this.querySelectorAll('[data-menu-item]').forEach((button) => {
      const subpanel = button.parentElement.classList.contains('menu-submenu-wrap')
        ? button.nextElementSibling
        : null;
      const openSub = () => {
        if (!subpanel) return;
        subpanel.hidden = false;
        button.setAttribute('aria-expanded', 'true');
      };
      const closeSub = () => {
        if (!subpanel) return;
        subpanel.hidden = true;
        button.setAttribute('aria-expanded', 'false');
      };
      button.addEventListener('click', () => {
        if (subpanel) {
          if (subpanel.hidden) openSub();
          else closeSub();
          return;
        }
        this.activate(button.dataset.menuItem);
      });
      button.addEventListener('keydown', (event) => {
        const panel = button.closest('.menu-panel');
        const items = this.items(panel);
        const at = items.indexOf(button);
        const menuIndex = this.openIndex;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const delta = event.key === 'ArrowDown' ? 1 : -1;
          items[(at + delta + items.length) % items.length]?.focus();
        } else if (event.key === 'Home' || event.key === 'End') {
          event.preventDefault();
          items[event.key === 'Home' ? 0 : items.length - 1]?.focus();
        } else if (event.key === 'ArrowRight') {
          event.preventDefault();
          if (subpanel) {
            openSub();
            this.items(subpanel)[0]?.focus();
          } else if (menuIndex >= 0) {
            const next = (menuIndex + 1) % this.titles().length;
            this.open(next, { focusFirst: true });
          }
        } else if (event.key === 'ArrowLeft') {
          event.preventDefault();
          const parentItem = panel.closest('.menu-submenu-wrap')
            ?.querySelector(':scope > .menu-item');
          if (parentItem) {
            panel.hidden = true;
            parentItem.setAttribute('aria-expanded', 'false');
            parentItem.focus();
          } else if (menuIndex >= 0) {
            const count = this.titles().length;
            this.open((menuIndex - 1 + count) % count, { focusFirst: true });
          }
        } else if (event.key === 'Escape') {
          event.preventDefault();
          this.close({ refocus: true });
        } else if (event.key === 'Tab') {
          this.close();
        }
      });
    });

    this.querySelector('[data-import-file]')
      .addEventListener('change', async (event) => {
        const [file] = event.target.files;
        event.target.value = '';
        if (!file) return;
        this.dispatchEvent(new CustomEvent('import-scene', {
          bubbles: true, detail: { text: await file.text() },
        }));
      });
    this.querySelector('[data-reference-file]')
      .addEventListener('change', (event) => {
        const [file] = event.target.files;
        event.target.value = '';
        if (!file) return;
        this.dispatchEvent(new CustomEvent('add-reference-file', {
          bubbles: true, detail: { file },
        }));
      });
  }
}
