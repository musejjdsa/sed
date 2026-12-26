// <scene-outliner> — tree of objects/groups/reference planes. Click
// selects, Shift-click toggles (for grouping). Selecting a group
// selects its whole subtree for moving/rotating; selecting a child
// inside a group is allowed here even though viewport clicks pick the
// top-level ancestor. Every row carries the tri-state eye
// (On -> Ghost -> Off -> On; model/visibility.js): Ghost/Off rows
// stay selectable here while viewport clicks pass through them.
// Reference rows also carry the lock toggle.
//
// Rename: double-click a row, F2 with one node selected, or the
// context menu's Rename opens an inline editor (Enter/blur commits,
// Escape cancels, empty reverts — store.renameNode).
//
// Groups collapse/expand via the disclosure triangle (or
// Left/Right on the focused group row): children hide in this
// list only — scene, selection and inspector are untouched, so a
// selected child inside a collapsed group stays selected and
// editable. State persists with the layout by node id
// (view/outliner-state.js; modeler-app owns storage and listens
// for 'outliner-collapse-change').
//
// Context menu: right-click a row selects it (an existing
// multi-selection containing it is preserved) and opens a themed
// menu — Rename, Duplicate, Delete, Group/Ungroup (contextual),
// Frame, Visibility On/Ghost/Off submenu, sibling reorder
// (Move Up/Down, Bring to Front/Send to Back, disabled at the
// ends), Merge & Weld when applicable. Escape/outside click closes; arrows/Home/End
// navigate, Right/Left open/close the submenu; the panel is
// clamped inside the viewport.

import {
  EYE_GHOST_ICON, EYE_ICON, EYE_OFF_ICON, LOCK_ICON, REFERENCE_ICON,
  UNLOCK_ICON,
} from './icons.js';
import {
  VISIBILITY_LABELS, effectiveVisibility, nextVisibility, nodeVisibility,
} from '../model/visibility.js';

import { escapeHtml } from './escape-html.js';
import {
  buildOutlinerContextMenu, clampMenuPosition,
} from './outliner-menu-model.js';
import { attachSubmenuHover } from './submenu-hover.js';
import { instanceCount } from '../model/scene-model.js';
import {
  collectGroupIds, expandAncestors, isGroupCollapsed,
  normalizeCollapsedGroupIds, setAllGroupsCollapsed,
  toggleCollapsedGroup,
} from '../view/outliner-state.js';

const EYE_ICONS = { on: EYE_ICON, ghost: EYE_GHOST_ICON, off: EYE_OFF_ICON };

const contextItemHtml = (entry) => {
  if (entry.separator) return '<div class="menu-separator" role="separator"></div>';
  const check = entry.kind
    ? `<span class="menu-check" aria-hidden="true">${entry.checked ? '✓' : ''}</span>`
    : '<span class="menu-check" aria-hidden="true"></span>';
  const button = `
    <button type="button" class="menu-item" role="${entry.kind ? 'menuitemradio' : 'menuitem'}"
      data-context-action="${escapeHtml(entry.id)}"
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
      ${entry.submenu.map(contextItemHtml).join('')}
    </div></div>`;
};

export class SceneOutliner extends HTMLElement {
  // Collapsed group ids (layout state, set by modeler-app).
  set collapsedGroupIds(ids) {
    this._collapsedGroupIds = normalizeCollapsedGroupIds(ids);
    if (this._store) this.render();
  }

  get collapsedGroupIds() {
    return [...(this._collapsedGroupIds ?? [])];
  }

  // Update collapse state, notify modeler-app to persist it with
  // the layout, and re-render. No store/scene event: collapsing
  // is list presentation only, never an undo step.
  setCollapsedGroupIds(ids) {
    const next = normalizeCollapsedGroupIds(ids);
    if (JSON.stringify(next) === JSON.stringify(this.collapsedGroupIds)) {
      return false;
    }
    this._collapsedGroupIds = next;
    this.dispatchEvent(new CustomEvent('outliner-collapse-change', {
      bubbles: true,
      detail: { collapsedGroupIds: [...next] },
    }));
    this.render();
    return true;
  }

  toggleGroupCollapsed(id) {
    if (this._store?.scene.nodes[id]?.kind !== 'group') return false;
    return this.setCollapsedGroupIds(
      toggleCollapsedGroup(this.collapsedGroupIds, id),
    );
  }

  setAllGroupsCollapsed(collapsed) {
    if (!this._store) return false;
    return this.setCollapsedGroupIds(setAllGroupsCollapsed(
      this.collapsedGroupIds,
      collectGroupIds(this._store.scene),
      collapsed,
    ));
  }

  set store(store) {
    this._store = store;
    this._renamingId = null;
    this._contextMenu = null; // { id, x, y }
    store.addEventListener('change', ({ detail }) => {
      if (detail.kind === 'rename-request') {
        const [id] = store.selection.nodes;
        if (id) this.startRename(id);
        return;
      }
      if (!['scene', 'selection'].includes(detail.kind)) return;
      // Don't clobber the inline rename editor mid-typing; a
      // deleted renaming target cancels the edit instead.
      if (this._renamingId) {
        if (!store.scene.nodes[this._renamingId]) {
          this._renamingId = null;
          this.render();
        }
        return;
      }
      if (this._contextMenu && !store.scene.nodes[this._contextMenu.id]) {
        this._contextMenu = null;
      }
      this.render();
    });
    // Outside click / Escape closes the context menu. Pointerdown
    // (not click) so it closes before the outside action lands;
    // the row's own contextmenu handler reopens at the new spot.
    document.addEventListener('pointerdown', (event) => {
      if (this._contextMenu
        && !event.composedPath().some(
          (el) => el.classList?.contains('outliner-context-menu'),
        )) this.closeContextMenu();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this._contextMenu
        && !this.contains(document.activeElement)) {
        this.closeContextMenu();
      }
    });
    window.addEventListener('resize', () => this.closeContextMenu());
    this.render();
  }

  startRename(id) {
    if (!this._store?.scene.nodes[id]) return;
    this._contextMenu = null;
    // A selected node inside a collapsed group renames in place:
    // expand its ancestors so the inline editor has a row.
    const expanded = expandAncestors(
      this.collapsedGroupIds, this._store.scene, id,
    );
    if (JSON.stringify(expanded) !== JSON.stringify(this.collapsedGroupIds)) {
      this._collapsedGroupIds = expanded;
      this.dispatchEvent(new CustomEvent('outliner-collapse-change', {
        bubbles: true,
        detail: { collapsedGroupIds: [...expanded] },
      }));
    }
    this._renamingId = id;
    this.render();
    const input = this.querySelector('[data-rename-input]');
    if (input) {
      input.focus();
      input.selectAll?.();
    }
  }

  finishRename(commit) {
    const id = this._renamingId;
    if (!id) return;
    const input = this.querySelector('[data-rename-input]');
    this._renamingId = null;
    if (commit && input) this._store.renameNode(id, input.value);
    // renameNode emits scene/selection, but the renaming guard
    // above may have skipped that render; render unconditionally.
    this.render();
    this.querySelector(`[data-node="${CSS.escape(id)}"]`)?.focus();
  }

  openContextMenu(id, x, y) {
    const store = this._store;
    if (!store.scene.nodes[id]) return;
    this._renamingId = null;
    this._contextMenu = { id, x, y };
    // Right-click selects the row, unless it is already part of
    // a multi-selection — then the selection is preserved so
    // Duplicate/Delete/Group act on all of it. selectNodes emits
    // synchronously and render() picks up _contextMenu.
    if (!store.selection.nodes.includes(id)) store.selectNodes([id]);
    else this.render();
    this.querySelector('[data-context-action]')?.focus();
  }

  closeContextMenu({ refocus = false } = {}) {
    if (!this._contextMenu) return;
    const { id } = this._contextMenu;
    this._contextMenu = null;
    this.render();
    if (refocus) {
      this.querySelector(`[data-node="${CSS.escape(id)}"]`)?.focus();
    }
  }

  contextMenuState() {
    const store = this._store;
    const { id } = this._contextMenu;
    const groupIds = collectGroupIds(store.scene);
    return {
      selectionCount: store.selection.nodes.length,
      rootCount: store.selectedRootIds().length,
      hasGroup: store.selection.nodes.some(
        (nodeId) => store.scene.nodes[nodeId]?.kind === 'group',
      ),
      canMergeWeld: store.mode === 'object'
        && store.mergeableObjectCount() > 0,
      canMakeSingleUser: store.canMakeSingleUser(),
      visibility: nodeVisibility(store.scene.nodes[id]),
      siblingIndex: store.siblingOrder(id)?.index ?? 0,
      siblingCount: store.siblingOrder(id)?.count ?? 1,
      isGroup: store.scene.nodes[id]?.kind === 'group',
      groupCollapsed: isGroupCollapsed(this.collapsedGroupIds, id),
      hasAnyGroup: groupIds.length > 0,
      anyGroupCollapsed: groupIds.some(
        (groupId) => isGroupCollapsed(this.collapsedGroupIds, groupId),
      ),
      anyGroupExpanded: groupIds.some(
        (groupId) => !isGroupCollapsed(this.collapsedGroupIds, groupId),
      ),
    };
  }

  activateContextAction(action) {
    const store = this._store;
    const { id } = this._contextMenu ?? {};
    if (!id) return;
    if (action === 'rename') {
      this.startRename(id);
      return;
    }
    this._contextMenu = null;
    if (action.startsWith('visibility-')) {
      store.setVisibilityMany(
        store.selection.nodes, action.slice('visibility-'.length),
      );
    } else if (action === 'duplicate') store.duplicateSelected();
    else if (action === 'duplicate-linked') store.duplicateLinkedSelected();
    else if (action === 'make-single-user') store.makeSingleUserSelected();
    else if (action === 'delete') store.deleteSelectedNodes();
    else if (action === 'group') store.groupSelected();
    else if (action === 'ungroup') store.ungroupSelected();
    else if (action === 'merge-weld') store.mergeAndWeldSelected();
    else if (action === 'move-up') store.reorderNode(id, 'up');
    else if (action === 'move-down') store.reorderNode(id, 'down');
    else if (action === 'bring-to-front') store.reorderNode(id, 'front');
    else if (action === 'send-to-back') store.reorderNode(id, 'back');
    else if (action === 'toggle-collapse-group') {
      this.toggleGroupCollapsed(id);
    } else if (action === 'collapse-all-groups') {
      this.setAllGroupsCollapsed(true);
    } else if (action === 'expand-all-groups') {
      this.setAllGroupsCollapsed(false);
    } else if (action === 'frame') {
      // modeler-app frames the active pane on this event (same
      // route as View > Frame Selection).
      this.dispatchEvent(new CustomEvent('frame', { bubbles: true }));
    }
    this.render();
  }

  render() {
    const store = this._store;
    if (!store) return;
    const focusKey = this.contains(document.activeElement)
      ? document.activeElement.dataset?.focusKey : null;
    const contextFocus = this._contextMenu
      && this.contains(document.activeElement)
      ? document.activeElement.dataset?.contextAction : null;
    const row = (id, depth, parentId = null) => {
      const node = store.scene.nodes[id];
      const selected = store.selection.nodes.includes(id);
      const swatch = node.kind === 'object'
        ? `<span class="swatch" style="background:${escapeHtml(node.color)}"></span>`
        : node.kind === 'reference'
          ? `<span class="swatch reference-swatch">${REFERENCE_ICON}</span>`
          : '<span class="swatch group-swatch"></span>';
      const collapsed = node.kind === 'group'
        && isGroupCollapsed(this.collapsedGroupIds, id);
      const children = node.kind === 'group' && !collapsed
        ? node.children.map((child) => row(child, depth + 1, id)).join('')
        : '';
      const maskTarget = node.kind === 'object' && node.maskFor
        ? store.scene.nodes[node.maskFor]
        : null;
      const label = maskTarget
        ? `${node.name} — mask → ${maskTarget.name}`
        : node.name;
      const instances = node.kind === 'object'
        ? instanceCount(store.scene, id) : 0;
      const title = (instances > 1
        ? `Instance — shares mesh/materials with ${instances - 1} other`
          + `${instances > 2 ? 's' : ''}; edits propagate to all`
          + ' — Shift-click to add to selection'
        : maskTarget
          ? `Mask for ${maskTarget.name} — hidden in Rendered panes, cuts its target there`
        : node.kind === 'reference'
          ? `Reference plane${node.locked ? ' (locked — viewport clicks pass through)' : ''}`
            + ' — Shift-click to add to selection'
          : `${node.kind === 'group' ? 'Group' : 'Object'} — Shift-click to add to selection`)
        + (node.kind === 'group'
          ? ` — ${collapsed ? 'collapsed' : 'expanded'}`
            + ` (${node.children.length} child${node.children.length === 1 ? '' : 'ren'}`
            + `${collapsed ? ' hidden in list' : ''}); Left/Right collapses/expands`
          : '')
        + ' — double-click or right-click to rename';
      const ownVisibility = nodeVisibility(node);
      const effective = effectiveVisibility(store.scene, id);
      const next = nextVisibility(ownVisibility);
      const eyeTitle = `Visibility: ${VISIBILITY_LABELS[ownVisibility]}`
        + (effective !== ownVisibility
          ? ` (effective ${VISIBILITY_LABELS[effective]} via group)`
          : '')
        + ` — click for ${VISIBILITY_LABELS[next]}`;
      const eye = `
          <sed-tooltip text="${escapeHtml(eyeTitle)}">
            <sed-button variant="icon" data-visibility="${escapeHtml(id)}"
              data-visibility-state="${ownVisibility}"
              data-effective-visibility="${effective}"
              class="visibility-eye visibility-${ownVisibility}"
              data-focus-key="eye-${escapeHtml(id)}"
              aria-label="${escapeHtml(`${node.name} visibility ${VISIBILITY_LABELS[ownVisibility]}`
                + (effective !== ownVisibility
                  ? `, effective ${VISIBILITY_LABELS[effective]} via group`
                  : '')
                + `; activate for ${VISIBILITY_LABELS[next]}`)}">
              ${EYE_ICONS[ownVisibility]}</sed-button>
          </sed-tooltip>`;
      const lock = node.kind === 'reference' ? `
          <sed-tooltip text="${node.locked ? 'Unlock (viewport clicks select it)' : 'Lock (viewport clicks pass through)'}">
            <sed-button variant="icon" toggle data-ref-locked="${escapeHtml(id)}"
              data-focus-key="lock-${escapeHtml(id)}" ${node.locked ? 'pressed' : ''}
              aria-label="${node.locked ? 'Unlock' : 'Lock'} ${escapeHtml(node.name)}">
              ${node.locked ? LOCK_ICON : UNLOCK_ICON}</sed-button>
          </sed-tooltip>` : '';
      const toggles = eye + lock;
      const disclosure = node.kind === 'group' ? `
          <sed-button variant="icon" data-disclosure="${escapeHtml(id)}"
            class="outliner-disclosure"
            data-focus-key="disclosure-${escapeHtml(id)}"
            aria-expanded="${!collapsed}"
            aria-label="${collapsed ? 'Expand' : 'Collapse'} ${escapeHtml(node.name)}"
            title="${collapsed ? 'Expand' : 'Collapse'} group">
            <span aria-hidden="true">${collapsed ? '▸' : '▾'}</span>
          </sed-button>`
        : '<span class="outliner-disclosure-spacer" aria-hidden="true"></span>';
      const main = this._renamingId === id ? `
            <span class="outliner-rename" style="--depth:${depth}">
              ${swatch}
              <sed-input type="text" data-rename-input
                aria-label="Rename ${escapeHtml(node.name)}"
                value="${escapeHtml(node.name)}"></sed-input>
            </span>` : `
            <sed-button variant="row" toggle data-node="${escapeHtml(id)}"
              data-parent="${escapeHtml(parentId ?? '')}"
              data-focus-key="row-${escapeHtml(id)}"
              class="outliner-row${effective !== 'on' ? ` outliner-${effective}` : ''}" ${selected ? 'pressed' : ''}
              style="--depth:${depth}" title="${escapeHtml(title)}"
              ${node.kind === 'group' ? `aria-expanded="${!collapsed}"` : ''}
              aria-haspopup="menu">
              ${swatch}<span>${escapeHtml(label)}</span>
              ${instances > 1
                ? `<span class="instance-badge" aria-label="instance, ${instances} sharing">⧉ ×${instances}</span>`
                : ''}
              <span class="kind">${escapeHtml(node.kind)}</span>
            </sed-button>`;
      return `
        <li role="treeitem"
          ${node.kind === 'group' ? `aria-expanded="${!collapsed}"` : ''}>
          <div class="outliner-row-wrap" data-row-wrap="${escapeHtml(id)}"
            style="--depth:${depth}">
            ${disclosure}
            ${main}
            ${toggles}
          </div>
          ${children ? `<ul role="group">${children}</ul>` : ''}
        </li>`;
    };
    const contextMenu = this._contextMenu
      && store.scene.nodes[this._contextMenu.id] ? `
      <div class="outliner-context-menu">
        <div class="menu-panel outliner-context-panel" role="menu"
          aria-label="Actions for ${escapeHtml(store.scene.nodes[this._contextMenu.id].name)}">
          ${buildOutlinerContextMenu(this.contextMenuState())
            .map(contextItemHtml).join('')}
        </div>
      </div>` : '';
    this.innerHTML = `
      <h2>Scene</h2>
      ${store.scene.roots.length
        ? `<ul class="outliner" role="tree" aria-label="Scene">${store.scene.roots.map((id) => row(id, 0)).join('')}</ul>`
        : '<p class="hint">Empty scene — add a primitive to begin.</p>'}
      ${contextMenu}`;
    this.wire();
    if (this._contextMenu) this.positionContextMenu();
    if (contextFocus) {
      this.querySelector(
        `[data-context-action="${CSS.escape(contextFocus)}"]`,
      )?.focus();
    } else if (focusKey) {
      this.querySelector(`[data-focus-key="${CSS.escape(focusKey)}"]`)?.focus();
    }
  }

  positionContextMenu() {
    const panel = this.querySelector('.outliner-context-panel');
    if (!panel || !this._contextMenu) return;
    const { x, y } = this._contextMenu;
    const rect = panel.getBoundingClientRect();
    const { left, top } = clampMenuPosition(
      x, y, rect.width, rect.height,
      { width: window.innerWidth, height: window.innerHeight },
    );
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
    // Submenu opens leftward when the panel sits near the right edge.
    panel.classList.toggle(
      'submenu-left', left + rect.width + 240 > window.innerWidth,
    );
  }

  wire() {
    const store = this._store;
    this.querySelectorAll('[data-node]').forEach((button) => {
      const id = button.dataset.node;
      button.addEventListener('click', (event) => {
        if (event.shiftKey) store.toggleNode(id);
        else store.selectNodes([id]);
      });
      button.addEventListener('dblclick', (event) => {
        event.preventDefault();
        store.selectNodes([id]);
        this.startRename(id);
      });
      button.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
          // Tree keys: Right expands a collapsed group (or steps
          // into its first child), Left collapses an expanded
          // group (or steps out to the parent row).
          const node = store.scene.nodes[id];
          const collapsed = node?.kind === 'group'
            && isGroupCollapsed(this.collapsedGroupIds, id);
          if (event.key === 'ArrowRight' && collapsed) {
            event.preventDefault();
            this.toggleGroupCollapsed(id);
            this.querySelector(
              `[data-focus-key="row-${CSS.escape(id)}"]`,
            )?.focus();
          } else if (event.key === 'ArrowRight'
            && node?.kind === 'group' && node.children.length) {
            event.preventDefault();
            this.querySelector(
              `[data-focus-key="row-${CSS.escape(node.children[0])}"]`,
            )?.focus();
          } else if (event.key === 'ArrowLeft'
            && node?.kind === 'group' && !collapsed) {
            event.preventDefault();
            this.toggleGroupCollapsed(id);
            this.querySelector(
              `[data-focus-key="row-${CSS.escape(id)}"]`,
            )?.focus();
          } else if (event.key === 'ArrowLeft' && button.dataset.parent) {
            event.preventDefault();
            this.querySelector(
              `[data-focus-key="row-${CSS.escape(button.dataset.parent)}"]`,
            )?.focus();
          }
        } else if (event.key === 'F2') {
          event.preventDefault();
          store.selectNodes([id]);
          this.startRename(id);
        } else if (event.key === 'ContextMenu'
          || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault();
          const rect = button.getBoundingClientRect();
          this.openContextMenu(id, rect.left, rect.bottom);
        }
      });
    });
    // Disclosure triangle toggles list collapse only — selection
    // is deliberately unchanged.
    this.querySelectorAll('[data-disclosure]').forEach((button) => {
      button.addEventListener('click', () => {
        this.toggleGroupCollapsed(button.dataset.disclosure);
      });
    });
    // Right-click anywhere on the row (label, eye, lock) opens
    // the menu for that row; the native menu never shows here.
    this.querySelectorAll('[data-row-wrap]').forEach((wrap) => {
      wrap.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        this.openContextMenu(
          wrap.dataset.rowWrap, event.clientX, event.clientY,
        );
      });
    });
    const renameInput = this.querySelector('[data-rename-input]');
    if (renameInput) {
      // sed-input commits on Enter/blur (change) and reverts on
      // Escape; focus leaving without a change is the cancel path.
      let committed = false;
      renameInput.addEventListener('change', () => {
        committed = true;
        this.finishRename(true);
      });
      renameInput.addEventListener('focusout', () => {
        if (!committed) this.finishRename(false);
      });
    }
    this.querySelectorAll('[data-visibility]').forEach((button) => {
      button.addEventListener('click', () => {
        store.cycleVisibility(button.dataset.visibility);
      });
    });
    this.querySelectorAll('[data-ref-locked]').forEach((button) => {
      button.addEventListener('click', () => {
        const id = button.dataset.refLocked;
        const node = store.scene.nodes[id];
        store.updateReference(id, { locked: !node.locked });
        store.setStatus(`${node.name}: locked ${node.locked ? 'on' : 'off'}`);
      });
    });
    this.wireContextMenu();
  }

  wireContextMenu() {
    const panel = this.querySelector('.outliner-context-panel');
    if (!panel) return;
    const itemsOf = (scope) => [...scope.querySelectorAll(
      ':scope > .menu-item:not([disabled]),'
      + ' :scope > .menu-submenu-wrap > .menu-item:not([disabled])',
    )];
    // Hover open/close with intent delay (submenu-hover.js):
    // crossing a sibling diagonally toward Visibility's
    // submenu must not close it before the pointer arrives.
    attachSubmenuHover(panel);
    panel.querySelectorAll('[data-context-action]').forEach((button) => {
      const subpanel = button.parentElement.classList
        .contains('menu-submenu-wrap')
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
        this.activateContextAction(button.dataset.contextAction);
      });
      button.addEventListener('keydown', (event) => {
        const scope = button.closest('.menu-panel');
        const items = itemsOf(scope);
        const at = items.indexOf(button);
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
            itemsOf(subpanel)[0]?.focus();
          }
        } else if (event.key === 'ArrowLeft') {
          event.preventDefault();
          const parentItem = scope.closest('.menu-submenu-wrap')
            ?.querySelector(':scope > .menu-item');
          if (parentItem) {
            scope.hidden = true;
            parentItem.setAttribute('aria-expanded', 'false');
            parentItem.focus();
          }
        } else if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          this.closeContextMenu({ refocus: true });
        } else if (event.key === 'Tab') {
          this.closeContextMenu();
        }
      });
    });
  }
}
