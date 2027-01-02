// <scene-outliner> — tree of objects/groups/reference planes. Click
// selects, Shift-click toggles (for grouping). Selecting a group
// selects its whole subtree for moving/rotating; selecting a child
// inside a group is allowed here even though viewport clicks pick the
// top-level ancestor. Every row carries the tri-state eye
// (On -> Ghost -> Off -> On; model/visibility.js): Ghost/Off rows
// stay selectable here while viewport clicks pass through them.
// Every row also carries the lock toggle (padlock): a locked
// item/group cannot be selected anywhere — viewport clicks pass
// through it, this row only unlocks/renames/reorders it, and a
// locked group locks its subtree effectively (locking.js).
//
// Rename: double-click a row, F2 with one node selected, or the
// context menu's Rename opens an inline editor (Enter/blur commits,
// Escape cancels, empty reverts — store.renameNode).
//
// Filter: the search box under the Scene heading matches names by
// case-insensitive substring as you type; matches, their display
// ancestors and descendants of matches stay, context rows dim,
// and a count + clear (×) button show while filtering. Escape in
// the box (or ×) clears it. Filtering overrides collapse for
// display only (disclosures disable; persisted collapse state is
// untouched) and the query is session-only component state.
//
// Groups collapse/expand via the disclosure triangle (or
// Left/Right on the focused group row): children hide in this
// list only — scene, selection and inspector are untouched, so a
// selected child inside a collapsed group stays selected and
// editable. State persists with the layout by node id
// (view/outliner-state.js; modeler-app owns storage and listens
// for 'outliner-collapse-change').
//
// Instances nest beneath their earliest-created display parent
// (View > Nest Instances in Outliner, on by default), likewise
// collapsible via the parent row's disclosure. Nesting is
// display only: rows keep their actual parent/sibling index for
// drag reparent, reorder, eye inheritance and context actions,
// so an instance shown under its parent still drags into/out of
// real groups exactly as before.
//
// Drag a row (pointer events, touch included) into a group
// (drop on the group's middle), between siblings (drop on a
// row's top/bottom edge — reorder, or reparent when the row
// lives elsewhere), or out to the root (drop zone under the
// list, or between root rows). Dragging a row in a
// multi-selection drags the whole selection. The insertion
// indicator paints valid / no-op / invalid (own descendant)
// from planReparent; world transforms are preserved by the
// store. Escape cancels; a plain click still just selects.
//
// Library instances are one row by default (subtree hidden,
// no chevron; right-click Show/Hide Subtree, or the
// Auto-expand Library Subtrees preference). Search matches
// the instance row only while hidden.
//
// Context menu: right-click a row selects it (an existing
// multi-selection containing it is preserved) and opens a themed
// menu — Rename, Duplicate, Delete, Group/Ungroup (contextual),
// Move to Group submenu / Move to Root (keyboard alternative to
// dragging), Frame, Visibility On/Ghost/Off submenu, sibling
// reorder (Move Up/Down, Bring to Front/Send to Back, disabled
// at the ends), Merge & Weld when applicable. Escape/outside
// click closes; arrows/Home/End navigate, Right/Left open/close
// the submenu; the panel is clamped inside the viewport.

import {
  EYE_GHOST_ICON, EYE_ICON, EYE_OFF_ICON, FIGURE_ICON, LOCK_ICON,
  REFERENCE_ICON,
  UNLOCK_ICON,
} from './icons.js';
import {
  VISIBILITY_LABELS, effectiveVisibility, nextVisibility, nodeVisibility,
} from '../model/visibility.js';
import {
  effectiveLocked, isLibraryInternal, lockingNodeId, nodeLocked,
} from '../model/locking.js';

import { escapeHtml } from './escape-html.js';
import {
  buildOutlinerContextMenu, clampMenuPosition,
} from './outliner-menu-model.js';
import { attachSubmenuHover } from './submenu-hover.js';
import {
  linkedGroupCount, normalizeNodeSelection, planReparent,
} from '../model/scene-model.js';
import {
  formatGroupCountBadge, formatGroupCountBreakdown, groupCounts,
} from '../model/group-counts.js';
import { resolveOutlinerDrop } from './outliner-drop-model.js';
import {
  collectGroupIds, collectInstanceParentIds, expandOutlinerAncestors,
  filteredOutlinerDisplayTree, flattenOutlinerDisplayTree,
  instanceDisplayRelations, isGroupCollapsed, isInstanceCollapsed,
  normalizeCollapsedGroupIds, normalizeCollapsedInstanceIds,
  isLibraryInstance, isLibrarySubtreeShown,
  normalizeOutlinerFilter, setAllGroupsCollapsed,
  setAllInstancesCollapsed, toggleCollapsedGroup,
  toggleCollapsedInstance,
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

  // Collapsed instance-parent ids (layout state, set by
  // modeler-app): nested instances hide under their parent row.
  set collapsedInstanceIds(ids) {
    this._collapsedInstanceIds = normalizeCollapsedInstanceIds(ids);
    if (this._store) this.render();
  }

  get collapsedInstanceIds() {
    return [...(this._collapsedInstanceIds ?? [])];
  }

  // Update collapse state, notify modeler-app to persist it with
  // the layout, and re-render. No store/scene event: collapsing
  // is list presentation only, never an undo step.
  setCollapsedState({ collapsedGroupIds, collapsedInstanceIds }) {
    const nextGroups = normalizeCollapsedGroupIds(
      collapsedGroupIds ?? this.collapsedGroupIds,
    );
    const nextInstances = normalizeCollapsedInstanceIds(
      collapsedInstanceIds ?? this.collapsedInstanceIds,
    );
    if (JSON.stringify(nextGroups) === JSON.stringify(this.collapsedGroupIds)
      && JSON.stringify(nextInstances)
        === JSON.stringify(this.collapsedInstanceIds)) {
      return false;
    }
    this._collapsedGroupIds = nextGroups;
    this._collapsedInstanceIds = nextInstances;
    this.dispatchEvent(new CustomEvent('outliner-collapse-change', {
      bubbles: true,
      detail: {
        collapsedGroupIds: [...nextGroups],
        collapsedInstanceIds: [...nextInstances],
      },
    }));
    this.render();
    return true;
  }

  setCollapsedGroupIds(ids) {
    return this.setCollapsedState({ collapsedGroupIds: ids });
  }

  setCollapsedInstanceIds(ids) {
    return this.setCollapsedState({ collapsedInstanceIds: ids });
  }

  toggleGroupCollapsed(id) {
    if (this._store?.scene.nodes[id]?.kind !== 'group') return false;
    return this.setCollapsedGroupIds(
      toggleCollapsedGroup(this.collapsedGroupIds, id),
    );
  }

  toggleInstanceCollapsed(id) {
    if (!collectInstanceParentIds(this._store?.scene)
      .includes(id)) return false;
    return this.setCollapsedInstanceIds(
      toggleCollapsedInstance(this.collapsedInstanceIds, id),
    );
  }

  // Reveal a group a drop/move just landed in, so the moved row
  // is visible in the list afterwards.
  expandGroup(id) {
    if (!isGroupCollapsed(this.collapsedGroupIds, id)) return;
    this.setCollapsedGroupIds(
      this.collapsedGroupIds.filter((groupId) => groupId !== id),
    );
  }

  // Reveal nested instances under their display parent (after a
  // drag/move of one of them, so its row is visible).
  expandInstanceParent(id) {
    if (!id || !isInstanceCollapsed(this.collapsedInstanceIds, id)) return;
    this.setCollapsedInstanceIds(
      this.collapsedInstanceIds.filter((parentId) => parentId !== id),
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

  setAllInstancesCollapsed(collapsed) {
    if (!this._store) return false;
    return this.setCollapsedInstanceIds(setAllInstancesCollapsed(
      this.collapsedInstanceIds,
      collectInstanceParentIds(this._store.scene),
      collapsed,
    ));
  }

  // Type-to-filter query (raw text as typed; matching normalizes
  // in outliner-state.js). Session-only: never persisted, never
  // in scene JSON, and clearing restores the unfiltered list
  // exactly (collapse state included).
  get filterQuery() {
    return this._filterQuery ?? '';
  }

  get filtering() {
    return normalizeOutlinerFilter(this.filterQuery) !== '';
  }

  setFilterQuery(query, { focusFilter = false } = {}) {
    const next = typeof query === 'string' ? query : '';
    if (next === this.filterQuery && !focusFilter) return false;
    this._filterQuery = next;
    this._focusFilterAfterRender = focusFilter;
    this.render();
    return true;
  }

  clearFilter() {
    return this.setFilterQuery('', { focusFilter: true });
  }

  set store(store) {
    this._store = store;
    this._filterQuery = '';
    this._renamingId = null;
    this._contextMenu = null; // { id, x, y }
    store.addEventListener('change', ({ detail }) => {
      if (detail.kind === 'rename-request') {
        const [id] = store.selection.nodes;
        if (id) this.startRename(id);
        return;
      }
      if (!['scene', 'selection', 'outliner'].includes(detail.kind)) return;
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
    // A node the filter hides renames in place too: clear the
    // filter so the inline editor has a row (collapse expansion
    // below handles the rest).
    if (this.filtering) {
      const shown = flattenOutlinerDisplayTree(
        filteredOutlinerDisplayTree(this._store.scene, {
          nestInstances: this._store.nestInstancesInOutliner !== false,
          autoExpandLibrarySubtrees:
            this._store.autoExpandLibrarySubtrees === true,
          filterQuery: this.filterQuery,
        }).tree,
      ).map((entry) => entry.id);
      if (!shown.includes(id)) this._filterQuery = '';
    }
    // A selected node hidden by a collapsed group (or nested
    // under a collapsed instance parent) renames in place:
    // expand whatever hides it so the inline editor has a row.
    const expanded = expandOutlinerAncestors(
      {
        collapsedGroupIds: this.collapsedGroupIds,
        collapsedInstanceIds: this.collapsedInstanceIds,
      },
      this._store.scene,
      id,
      { nestInstances: this._store.nestInstancesInOutliner !== false },
    );
    this.setCollapsedState(expanded);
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
    // Duplicate/Delete/Group act on all of it. A locked row is
    // never selected; its menu is row-local (Unlock/Rename/…).
    // selectNodes emits synchronously and render() picks up
    // _contextMenu.
    if (effectiveLocked(store.scene, id)) this.render();
    else if (!store.selection.nodes.includes(id)) store.selectNodes([id]);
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
    const nestInstances = store.nestInstancesInOutliner !== false;
    const instanceParentIds = nestInstances
      ? collectInstanceParentIds(store.scene) : [];
    const locked = effectiveLocked(store.scene, id);
    const viaId = lockingNodeId(store.scene, id);
    return {
      locked,
      lockLabel: locked
        ? (viaId && viaId !== id
          ? `Unlock (locked via ${store.scene.nodes[viaId].name})`
          : 'Unlock')
        : (store.selection.nodes.length > 1
          ? 'Lock Selection' : 'Lock'),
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
      isInstanceParent: instanceParentIds.includes(id),
      instancesCollapsed: isInstanceCollapsed(this.collapsedInstanceIds, id),
      hasAnyInstanceParent: instanceParentIds.length > 0,
      anyInstancesCollapsed: instanceParentIds.some(
        (parentId) => isInstanceCollapsed(this.collapsedInstanceIds, parentId),
      ),
      anyInstancesExpanded: instanceParentIds.some(
        (parentId) => !isInstanceCollapsed(this.collapsedInstanceIds, parentId),
      ),
      moveTargets: store.moveToGroupTargets(),
      canMoveToRoot: store.canMoveSelectionToRoot(),
      filtering: this.filtering,
      isLibraryInstance: isLibraryInstance(store.scene.nodes[id]),
      librarySubtreeShown: isLibrarySubtreeShown(
        store.scene.nodes[id], store.autoExpandLibrarySubtrees === true,
      ),
      hasTransformClipboard: store.canPasteTransforms(),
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
    } else if (action === 'toggle-lock') {
      // Locked row: unlock it (clearing locked ancestors).
      // Unlocked row: it is the selection (or part of it), so
      // lock the whole selection.
      if (effectiveLocked(store.scene, id)) store.toggleLocked(id);
      else store.lockSelection();
    } else if (action === 'toggle-library-subtree') {
      store.setShowLibrarySubtree(id, !isLibrarySubtreeShown(
        store.scene.nodes[id], store.autoExpandLibrarySubtrees === true,
      ));
    } else if (action === 'copy-transforms') {
      store.copyTransforms(id);
    } else if (action === 'paste-transforms') {
      // Right-click preserved any multi-selection, so Paste
      // lands on the whole selection (one undo in the store).
      store.pasteTransforms(
        store.selection.nodes.length ? store.selection.nodes : [id],
      );
    } else if (action === 'duplicate') store.duplicateSelected();
    else if (action === 'duplicate-linked') store.duplicateLinkedSelected();
    else if (action === 'make-single-user') store.makeSingleUserSelected();
    else if (action === 'delete') store.deleteSelectedNodes();
    else if (action === 'group') store.groupSelected();
    else if (action === 'ungroup') store.ungroupSelected();
    else if (action === 'merge-weld') store.mergeAndWeldSelected();
    else if (action === 'move-to-root') {
      store.moveNodesToParent(store.selection.nodes, null);
    } else if (action.startsWith('move-to-group:')) {
      const parentId = action.slice('move-to-group:'.length);
      const result = store.moveNodesToParent(
        store.selection.nodes, parentId,
      );
      if (result.changed) {
        this.expandGroup(parentId);
        this.revealNestedSelection();
      }
    }
    else if (action === 'move-up') store.reorderNode(id, 'up');
    else if (action === 'move-down') store.reorderNode(id, 'down');
    else if (action === 'bring-to-front') store.reorderNode(id, 'front');
    else if (action === 'send-to-back') store.reorderNode(id, 'back');
    else if (action === 'toggle-collapse-group') {
      this.toggleGroupCollapsed(id);
    } else if (action === 'toggle-collapse-instances') {
      this.toggleInstanceCollapsed(id);
    } else if (action === 'collapse-all-groups') {
      this.setAllGroupsCollapsed(true);
    } else if (action === 'expand-all-groups') {
      this.setAllGroupsCollapsed(false);
    } else if (action === 'collapse-all-instances') {
      this.setAllInstancesCollapsed(true);
    } else if (action === 'expand-all-instances') {
      this.setAllInstancesCollapsed(false);
    } else if (action === 'frame') {
      // modeler-app frames the active pane on this event (same
      // route as View > Frame Selection).
      this.dispatchEvent(new CustomEvent('frame', { bubbles: true }));
    }
    this.render();
  }

  // After moving nested instance(s), expand their display
  // parent so the moved rows are visible where they now sit in
  // the list (their actual group may have just changed).
  revealNestedSelection() {
    if (this._store.nestInstancesInOutliner === false) return;
    const { parentById } = instanceDisplayRelations(this._store.scene);
    for (const id of this._store.selection.nodes) {
      this.expandInstanceParent(parentById.get(id));
    }
  }

  render() {
    const store = this._store;
    if (!store) return;
    const focusKey = this.contains(document.activeElement)
      ? document.activeElement.dataset?.focusKey : null;
    const contextFocus = this._contextMenu
      && this.contains(document.activeElement)
      ? document.activeElement.dataset?.contextAction : null;
    // The filter box re-renders with the list on every keystroke;
    // capture its caret so typing continues where it left off
    // (focus restore alone would select-all — see sed-input.js).
    const filterCaret = focusKey === 'outliner-filter'
      ? this.querySelector('[data-outliner-filter]')?.selectionOffsets?.()
      : null;
    const filtered = filteredOutlinerDisplayTree(store.scene, {
      nestInstances: store.nestInstancesInOutliner !== false,
      autoExpandLibrarySubtrees: store.autoExpandLibrarySubtrees === true,
      collapsedGroupIds: this.collapsedGroupIds,
      collapsedInstanceIds: this.collapsedInstanceIds,
      filterQuery: this.filterQuery,
    });
    const displayTree = filtered.tree;
    const filtering = filtered.query !== '';
    const row = (entry) => {
      const { id, depth } = entry;
      const node = store.scene.nodes[id];
      const selected = store.selection.nodes.includes(id);
      const swatch = node.kind === 'object'
        ? `<span class="swatch" style="background:${escapeHtml(node.color)}"></span>`
        : node.kind === 'reference'
          ? `<span class="swatch reference-swatch">${REFERENCE_ICON}</span>`
          : node.kind === 'figure'
            ? `<span class="swatch figure-swatch">${FIGURE_ICON}</span>`
          : '<span class="swatch group-swatch"></span>';
      const collapsed = entry.groupCollapsed || entry.instanceCollapsed;
      const libraryHidden = Boolean(entry.librarySubtreeHidden);
      const collapsible = (node.kind === 'group' && !libraryHidden)
        || entry.isInstanceParent;
      const collapseKind = node.kind === 'group' ? 'group' : 'instance';
      const children = entry.displayChildren.map(row).join('');
      const maskTarget = node.kind !== 'reference' && node.kind !== 'figure' && node.maskFor
        ? store.scene.nodes[node.maskFor]
        : null;
      const intersectTarget = node.kind !== 'reference' && node.kind !== 'figure' && node.intersectFor
        ? store.scene.nodes[node.intersectFor]
        : null;
      const label = maskTarget
        ? `${node.name} — mask → ${maskTarget.name}`
        : intersectTarget
          ? `${node.name} — Intersection → ${intersectTarget.name}`
          : node.name;
      const counts = node.kind === 'group' && !node.library
        ? groupCounts(store.scene, id) : null;
      const instances = entry.instanceCount;
      const linkedCopies = linkedGroupCount(store.scene, id);
      const instanceParent = entry.instanceParentId
        ? store.scene.nodes[entry.instanceParentId]
        : null;
      const ownLocked = nodeLocked(node);
      const libraryInternal = isLibraryInternal(store.scene, id);
      const locked = effectiveLocked(store.scene, id);
      const lockedViaId = lockingNodeId(store.scene, id);
      const lockedVia = lockedViaId && lockedViaId !== id
        ? store.scene.nodes[lockedViaId].name : null;
      const title = (linkedCopies > 1
        ? `Linked group — ${linkedCopies} copies; structure edits `
          + '(add/remove/rename/reparent inside) and geometry/material '
          + 'edits propagate to all copies; root transform/name are '
          + 'per-copy — Shift-click to add to selection'
        : instances > 1
        ? `${instanceParent
            ? `Instance of ${instanceParent.name} (shown nested under it; actual hierarchy unchanged)`
            : entry.isInstanceParent
              ? `Instance parent — earliest-created of ${instances} sharing one mesh; the others nest beneath it in this list`
              : 'Instance'}`
          + ` — shares mesh/materials with ${instances - 1} other`
          + `${instances > 2 ? 's' : ''}; edits propagate to all`
          + ' — Shift-click to add to selection'
        : maskTarget
          ? `Mask for ${maskTarget.name} — hidden in Rendered panes, cuts its target there`
        : intersectTarget
          ? `Intersection for ${intersectTarget.name} — hidden in Rendered panes, only the inside of its target shows there`
        : node.kind === 'reference'
          ? 'Reference plane — Shift-click to add to selection'
          : node.kind === 'figure'
            ? `${node.variant === 'child' ? 'Child' : 'Adult'} scale figure — Shift-click to add to selection`
          : `${node.kind === 'group' ? 'Group' : 'Object'} — Shift-click to add to selection`)
        + (node.library
          ? ` — library item${libraryHidden
            ? ', subtree hidden; right-click Show Subtree' : ', subtree shown; right-click Hide Subtree'}`
          : node.kind === 'group'
          ? ` — ${formatGroupCountBreakdown(counts)}`
            + ` — ${collapsed ? 'collapsed' : 'expanded'}`
            + `${collapsed ? ' (children hidden in list)' : ''}`
            + `${entry.nestedElsewhereCount
              ? `; ${entry.nestedElsewhereCount} shown under instance parent`
              : ''}; Left/Right collapses/expands`
          : entry.isInstanceParent
            ? ` — instances ${collapsed ? 'collapsed' : 'expanded'}`
              + ` (${instances - 1} nested${collapsed ? ' hidden in list' : ''});`
              + ' Left/Right collapses/expands'
            : '')
        + (libraryInternal
          ? ' — inside a library item: transform-only, open the item JSON to edit it'
          : locked
            ? ` — locked${lockedVia ? ` via ${lockedVia}` : ''}: cannot be selected, clicks pass through; padlock or right-click to unlock`
            : ' — drag to move into/out of a group; double-click or right-click to rename');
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
      const lockTitle = libraryInternal
        ? 'Inside a library item — transform-only'
        : locked
          ? `Locked${lockedVia ? ` via ${lockedVia}` : ''} — cannot be selected; click to unlock`
          : 'Lock (cannot be selected; clicks pass through)';
      const lock = `
          <sed-tooltip text="${escapeHtml(lockTitle)}">
            <sed-button variant="icon" toggle data-locked="${escapeHtml(id)}"
              data-locked-state="${ownLocked ? 'own' : locked ? 'inherited' : 'off'}"
              class="lock-toggle${locked ? ' lock-on' : ''}"
              data-focus-key="lock-${escapeHtml(id)}" ${locked ? 'pressed' : ''}
              aria-label="${escapeHtml(`${locked ? 'Unlock' : 'Lock'} ${node.name}`
                + (lockedVia ? ` (locked via ${lockedVia})` : ''))}">
              ${locked ? LOCK_ICON : UNLOCK_ICON}</sed-button>
          </sed-tooltip>`;
      const toggles = eye + lock;
      const disclosure = collapsible ? `
          <sed-button variant="icon" data-disclosure="${escapeHtml(id)}"
            data-disclosure-kind="${collapseKind}"
            class="outliner-disclosure"
            data-focus-key="disclosure-${escapeHtml(id)}"
            ${filtering ? 'disabled' : ''}
            aria-expanded="${!collapsed}"
            aria-label="${collapsed ? 'Expand' : 'Collapse'} ${escapeHtml(node.name)}${collapseKind === 'instance' ? ' instances' : ''}"
            title="${filtering
              ? 'Clear the filter to collapse/expand'
              : `${collapsed ? 'Expand' : 'Collapse'} ${collapseKind === 'instance' ? 'instances' : 'group'}`}">
            <span aria-hidden="true">${collapsed ? '▸' : '▾'}</span>
          </sed-button>`
        : '<span class="outliner-disclosure-spacer" aria-hidden="true"></span>';
      const badgeLabel = entry.isInstanceParent
        ? `instance parent, ${instances} sharing`
        : instanceParent
          ? `instance of ${instanceParent.name}, ${instances} sharing`
          : `instance, ${instances} sharing`;
      const main = this._renamingId === id ? `
            <span class="outliner-rename" style="--depth:${depth}">
              ${swatch}
              <sed-input type="text" data-rename-input
                aria-label="Rename ${escapeHtml(node.name)}"
                value="${escapeHtml(node.name)}"></sed-input>
            </span>` : `
            <sed-button variant="row" toggle data-node="${escapeHtml(id)}"
              data-parent="${escapeHtml(entry.actualParentId ?? '')}"
              data-display-parent="${escapeHtml(entry.displayParentId ?? '')}"
              data-first-display-child="${escapeHtml(entry.displayChildren[0]?.id ?? '')}"
              data-collapse-kind="${collapsible ? collapseKind : ''}"
              data-collapsed="${collapsed}"
              data-focus-key="row-${escapeHtml(id)}"
              ${filtering ? `data-filter-match="${Boolean(entry.filterMatch)}"` : ''}
              class="outliner-row${effective !== 'on' ? ` outliner-${effective}` : ''}${locked ? ' outliner-locked' : ''}${filtering && !entry.filterMatch ? ' outliner-filter-context' : ''}" ${selected ? 'pressed' : ''}
              ${locked ? 'aria-disabled="true"' : ''}
              style="--depth:${depth}" title="${escapeHtml(title)}"
              ${collapsible ? `aria-expanded="${!collapsed}"` : ''}
              aria-haspopup="menu">
              ${swatch}<span>${escapeHtml(label)}</span>
              ${node.library
                ? `<span class="locked-badge" aria-label="library item, variant ${escapeHtml(node.library.variantId)}">library</span>`
                : locked
                  ? `<span class="locked-badge" aria-label="locked${lockedVia ? ` via ${escapeHtml(lockedVia)}` : ''}">locked</span>`
                  : ''}
              ${counts
                ? `<span class="group-count-badge" aria-label="${escapeHtml(formatGroupCountBreakdown(counts))}">${escapeHtml(formatGroupCountBadge(counts))}</span>`
                : ''}
              ${linkedCopies > 1
                ? `<span class="instance-badge linked-group-badge" aria-label="linked group, ${linkedCopies} copies, structure edits propagate">⛓ ×${linkedCopies}</span>`
                : instances > 1
                ? `<span class="instance-badge${entry.isInstanceParent ? ' instance-parent-badge' : ''}${instanceParent ? ' nested-instance-badge' : ''}" aria-label="${escapeHtml(badgeLabel)}">⧉ ×${instances}</span>`
                : ''}
              <span class="kind">${escapeHtml(node.library ? 'object' : node.kind)}</span>
            </sed-button>`;
      return `
        <li role="treeitem"
          ${collapsible ? `aria-expanded="${!collapsed}"` : ''}>
          <div class="outliner-row-wrap" data-row-wrap="${escapeHtml(id)}"
            data-parent="${escapeHtml(entry.actualParentId ?? '')}"
            data-display-parent="${escapeHtml(entry.displayParentId ?? '')}"
            data-sibling-index="${entry.actualSiblingIndex}" data-depth="${depth}"
            ${instanceParent ? 'data-nested-instance="true"' : ''}
            ${entry.isInstanceParent ? 'data-instance-parent="true"' : ''}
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
    const filterBar = filtered.totalCount > 0 || this.filterQuery ? `
      <div class="outliner-filter">
        <sed-input type="text" data-outliner-filter
          data-focus-key="outliner-filter"
          aria-label="Filter scene by name"
          placeholder="Filter by name…"
          value="${escapeHtml(this.filterQuery)}"></sed-input>
        ${filtering ? `
        <span class="outliner-filter-count" role="status"
          aria-label="${filtered.matchCount} of ${filtered.totalCount} items match the filter">${filtered.matchCount} / ${filtered.totalCount}</span>
        <sed-button variant="icon" data-outliner-filter-clear
          data-focus-key="outliner-filter-clear"
          aria-label="Clear filter" title="Clear filter (Escape)">×</sed-button>` : ''}
      </div>` : '';
    this.innerHTML = `
      <h2>Scene</h2>
      ${filterBar}
      ${displayTree.length
        ? `<ul class="outliner" role="tree" aria-label="Scene">${displayTree.map(row).join('')}</ul>
      <div class="outliner-root-drop" data-root-drop hidden>Drop here to move to root</div>`
        : filtering
          ? `<p class="hint">No matches for “${escapeHtml(this.filterQuery.trim())}”.</p>`
          : '<p class="hint">Empty scene — add a primitive to begin.</p>'}
      ${contextMenu}`;
    this.wire();
    if (this._contextMenu) this.positionContextMenu();
    if (contextFocus) {
      this.querySelector(
        `[data-context-action="${CSS.escape(contextFocus)}"]`,
      )?.focus();
    } else if (this._focusFilterAfterRender) {
      this._focusFilterAfterRender = false;
      const input = this.querySelector('[data-outliner-filter]');
      input?.focus();
      // Caret to the end, after sed-input's focus select-all.
      requestAnimationFrame(() => input?.setSelectionRange?.(input.value.length));
    } else if (focusKey) {
      this.querySelector(`[data-focus-key="${CSS.escape(focusKey)}"]`)?.focus();
      if (focusKey === 'outliner-filter' && filterCaret) {
        const input = this.querySelector('[data-outliner-filter]');
        requestAnimationFrame(
          () => input?.setSelectionRange?.(filterCaret[0], filterCaret[1]),
        );
      }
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

  // --- drag-and-drop reparenting -------------------------------------------
  // Pointer events throughout (mouse + touch + pen). The drag
  // state lives outside the rendered DOM (ghost/indicator are
  // fixed-position elements on document.body), so a re-render
  // mid-drag cannot strand it; in practice nothing emits until
  // the drop lands in the store.
  startRowDrag(event, id) {
    if (event.button !== 0 || event.shiftKey || event.metaKey
      || event.ctrlKey || event.altKey || this._renamingId
      || this._drag) return;
    // Locked rows don't drag (they can't be selected either).
    if (effectiveLocked(this._store.scene, id)) return;
    const store = this._store;
    const ids = store.selection.nodes.includes(id)
      ? normalizeNodeSelection(store.scene, store.selection.nodes)
      : [id];
    const drag = {
      pointerId: event.pointerId,
      ids,
      startX: event.clientX,
      startY: event.clientY,
      active: false,
      target: null,
      plan: null,
      ghost: null,
      indicator: null,
    };
    this._drag = drag;
    const move = (moveEvent) => {
      if (moveEvent.pointerId !== drag.pointerId) return;
      if (!drag.active) {
        const distance = Math.hypot(
          moveEvent.clientX - drag.startX,
          moveEvent.clientY - drag.startY,
        );
        if (distance < 5) return;
        this.beginRowDrag(drag);
      }
      moveEvent.preventDefault();
      this.updateRowDrag(drag, moveEvent.clientX, moveEvent.clientY);
    };
    const finish = (upEvent, cancelled) => {
      if (upEvent.pointerId !== drag.pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key, true);
      this._drag = null;
      if (!drag.active) return; // plain click: selection proceeds
      this.endRowDrag(drag, cancelled);
    };
    const up = (upEvent) => finish(upEvent, false);
    const cancel = (cancelEvent) => finish(cancelEvent, true);
    const key = (keyEvent) => {
      if (keyEvent.key !== 'Escape' || !drag.active) return;
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      finish({ pointerId: drag.pointerId }, true);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key, true);
  }

  beginRowDrag(drag) {
    drag.active = true;
    this.closeContextMenu();
    this.classList.add('outliner-dragging');
    for (const id of drag.ids) {
      this.querySelector(`[data-row-wrap="${CSS.escape(id)}"]`)
        ?.classList.add('outliner-drag-source');
    }
    const rootDrop = this.querySelector('[data-root-drop]');
    if (rootDrop) rootDrop.hidden = false;
    const names = drag.ids.map(
      (id) => this._store.scene.nodes[id]?.name ?? id,
    );
    drag.ghost = document.createElement('div');
    drag.ghost.className = 'outliner-drag-ghost';
    drag.ghost.textContent = names.length === 1
      ? names[0]
      : `${names[0]} + ${names.length - 1} more`;
    drag.indicator = document.createElement('div');
    drag.indicator.className = 'outliner-drop-indicator';
    drag.indicator.hidden = true;
    document.body.append(drag.ghost, drag.indicator);
  }

  updateRowDrag(drag, x, y) {
    drag.ghost.style.left = `${x + 12}px`;
    drag.ghost.style.top = `${y + 10}px`;
    this.autoScrollOutliner(y);
    const rootDrop = this.querySelector('[data-root-drop]');
    const rootRect = rootDrop?.getBoundingClientRect();
    let target = null;
    if (rootRect && x >= rootRect.left && x <= rootRect.right
      && y >= rootRect.top && y <= rootRect.bottom) {
      target = { kind: 'root', targetId: null, parentId: null, index: null };
    } else {
      const bounds = this.getBoundingClientRect();
      if (x >= bounds.left - 8 && x <= bounds.right + 8) {
        const rows = [...this.querySelectorAll('[data-row-wrap]')]
          .map((wrap) => {
            const rect = wrap.getBoundingClientRect();
            return {
              id: wrap.dataset.rowWrap,
              parentId: wrap.dataset.parent || null,
              kind: this._store.scene.nodes[wrap.dataset.rowWrap]?.kind,
              siblingIndex: Number(wrap.dataset.siblingIndex),
              depth: Number(wrap.dataset.depth),
              top: rect.top,
              bottom: rect.bottom,
              left: rect.left,
              right: rect.right,
            };
          });
        target = resolveOutlinerDrop(rows, y);
        if (target) {
          target.row = rows.find((row) => row.id === target.targetId);
        }
      }
    }
    drag.target = target;
    drag.plan = target
      ? planReparent(this._store.scene, drag.ids, target.parentId, target.index)
      : null;
    this.paintDropIndicator(drag, rootDrop);
  }

  paintDropIndicator(drag, rootDrop) {
    const { target, plan, indicator } = drag;
    const state = !plan ? 'invalid'
      : !plan.ok ? 'invalid'
        : plan.changed ? 'valid' : 'noop';
    drag.ghost.classList.toggle('outliner-drag-invalid', state === 'invalid');
    if (rootDrop) {
      rootDrop.classList.toggle(
        'outliner-root-drop-hot', target?.kind === 'root' && state === 'valid',
      );
      rootDrop.classList.toggle(
        'outliner-root-drop-invalid',
        target?.kind === 'root' && state !== 'valid',
      );
    }
    if (!target || target.kind === 'root' || !target.row) {
      indicator.hidden = true;
      return;
    }
    const { row } = target;
    indicator.hidden = false;
    indicator.className = `outliner-drop-indicator outliner-drop-${state}`
      + (target.kind === 'into' ? ' outliner-drop-into' : '');
    indicator.style.left = `${row.left + row.depth * 18}px`;
    indicator.style.width = `${Math.max(24, row.right - row.left - row.depth * 18)}px`;
    if (target.kind === 'into') {
      indicator.style.top = `${row.top}px`;
      indicator.style.height = `${row.bottom - row.top}px`;
    } else {
      indicator.style.top = `${target.kind === 'before' ? row.top : row.bottom}px`;
      indicator.style.height = '0px';
    }
  }

  autoScrollOutliner(y) {
    let element = this.parentElement;
    while (element) {
      const { overflowY } = getComputedStyle(element);
      if ((overflowY === 'auto' || overflowY === 'scroll')
        && element.scrollHeight > element.clientHeight) {
        const rect = element.getBoundingClientRect();
        if (y < rect.top + 28) element.scrollTop -= 14;
        else if (y > rect.bottom - 28) element.scrollTop += 14;
        return;
      }
      element = element.parentElement;
    }
  }

  endRowDrag(drag, cancelled) {
    drag.ghost?.remove();
    drag.indicator?.remove();
    this.classList.remove('outliner-dragging');
    // The click that follows pointerup must not re-select (or
    // toggle) after a drag; wire() checks this stamp.
    this._suppressClickUntil = Date.now() + 250;
    if (cancelled || !drag.target) {
      this.render();
      return;
    }
    const result = this._store.moveNodesToParent(
      drag.ids, drag.target.parentId, drag.target.index,
    );
    if (result.changed && drag.target.parentId) {
      this.expandGroup(drag.target.parentId);
    }
    if (result.changed) this.revealNestedSelection();
    this.render();
    const [first] = drag.ids;
    if (first) {
      this.querySelector(`[data-focus-key="row-${CSS.escape(first)}"]`)
        ?.focus();
    }
  }

  wire() {
    const store = this._store;
    const filterInput = this.querySelector('[data-outliner-filter]');
    if (filterInput) {
      filterInput.addEventListener('input', () => {
        this.setFilterQuery(filterInput.value);
      });
      // Escape clears the filter and keeps focus in the box.
      // Capture on the host runs before sed-input's own Escape
      // (revert + blur), which is the wrong verb here.
      filterInput.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || !this.filterQuery) return;
        event.preventDefault();
        event.stopPropagation();
        this.clearFilter();
      }, true);
    }
    this.querySelector('[data-outliner-filter-clear]')
      ?.addEventListener('click', () => this.clearFilter());
    this.querySelectorAll('[data-node]').forEach((button) => {
      const id = button.dataset.node;
      button.addEventListener('pointerdown', (event) => {
        this.startRowDrag(event, id);
      });
      button.addEventListener('click', (event) => {
        if (Date.now() < (this._suppressClickUntil ?? 0)) return;
        if (effectiveLocked(store.scene, id)) {
          const viaId = lockingNodeId(store.scene, id);
          const via = viaId && viaId !== id
            ? ` via ${store.scene.nodes[viaId].name}` : '';
          store.setStatus(
            `${store.scene.nodes[id].name} is locked${via} — padlock or right-click to unlock`,
          );
          return;
        }
        if (event.shiftKey) store.toggleNode(id);
        else store.selectNodes([id]);
      });
      button.addEventListener('dblclick', (event) => {
        if (Date.now() < (this._suppressClickUntil ?? 0)) return;
        event.preventDefault();
        if (!effectiveLocked(store.scene, id)) store.selectNodes([id]);
        this.startRename(id);
      });
      button.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
          // Tree keys: Right expands a collapsed group/instance
          // parent (or steps into its first display child), Left
          // collapses an expanded one (or steps out to the
          // display parent row — the instance parent for a
          // nested instance, else the actual group).
          const collapseKind = button.dataset.collapseKind;
          const collapsed = button.dataset.collapsed === 'true';
          const toggle = () => (collapseKind === 'instance'
            ? this.toggleInstanceCollapsed(id)
            : this.toggleGroupCollapsed(id));
          // While filtering, collapse is overridden for display:
          // Left/Right only step out/in, never toggle state.
          if (event.key === 'ArrowRight' && collapseKind && collapsed
            && !this.filtering) {
            event.preventDefault();
            toggle();
            this.querySelector(
              `[data-focus-key="row-${CSS.escape(id)}"]`,
            )?.focus();
          } else if (event.key === 'ArrowRight'
            && button.dataset.firstDisplayChild) {
            event.preventDefault();
            this.querySelector(
              `[data-focus-key="row-${CSS.escape(button.dataset.firstDisplayChild)}"]`,
            )?.focus();
          } else if (event.key === 'ArrowLeft'
            && collapseKind && !collapsed && !this.filtering) {
            event.preventDefault();
            toggle();
            this.querySelector(
              `[data-focus-key="row-${CSS.escape(id)}"]`,
            )?.focus();
          } else if (event.key === 'ArrowLeft'
            && button.dataset.displayParent) {
            event.preventDefault();
            this.querySelector(
              `[data-focus-key="row-${CSS.escape(button.dataset.displayParent)}"]`,
            )?.focus();
          }
        } else if (event.key === 'F2') {
          event.preventDefault();
          if (!effectiveLocked(store.scene, id)) store.selectNodes([id]);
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
        if (button.dataset.disclosureKind === 'instance') {
          this.toggleInstanceCollapsed(button.dataset.disclosure);
        } else {
          this.toggleGroupCollapsed(button.dataset.disclosure);
        }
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
    this.querySelectorAll('[data-locked]').forEach((button) => {
      button.addEventListener('click', () => {
        store.toggleLocked(button.dataset.locked);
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
