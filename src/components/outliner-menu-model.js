// Pure model for the outliner right-click context menu
// (scene-outliner.js renders it). Keeping structure + clamping
// here makes it unit-testable without a DOM, like menu-model.js.
//
// Item shape matches menu-model.js: { id, label, shortcut?,
// disabled?, checked?, kind?: 'radio', submenu?: [items] };
// separator: { separator: true }.

import { VISIBILITY_LABELS } from '../model/visibility.js';

// state: { selectionCount, rootCount, hasGroup, canMergeWeld,
//          locked, lockLabel,
//          canMakeSingleUser, visibility, siblingIndex,
//          siblingCount, isGroup, groupCollapsed, hasAnyGroup,
//          anyGroupCollapsed, anyGroupExpanded, moveTargets,
//          canMoveToRoot, hasTransformClipboard } — visibility
// is the right-clicked row's own state, checked in the submenu.
// Merge & Weld appears only when applicable; Group/Ungroup only
// when they can act (group -> Ungroup, multi-selected -> Group).
// Reorder is sibling order within the parent only (no layers);
// Move Up/Bring to Front disable at the top, Down/Back at the end.
export const buildOutlinerContextMenu = (state) => {
  const item = (id, label, extra = {}) => ({ id, label, ...extra });
  // A locked row is not selected (it cannot be), so selection-
  // acting items would hit the wrong nodes: its menu is Rename,
  // Unlock, collapse and sibling reorder (all row-local) only.
  if (state.locked) {
    const lockedItems = [
      item('rename', 'Rename', { shortcut: 'F2' }),
      item('toggle-lock', state.lockLabel ?? 'Unlock'),
      ...(state.isLibraryInstance
        ? [item('toggle-library-subtree',
          state.librarySubtreeShown ? 'Hide Subtree' : 'Show Subtree')]
        : []),
      { separator: true },
      // Copying a locked row's transform is read-only; pasting
      // onto it would modify it, so Paste stays disabled here.
      item('copy-transforms', 'Copy Transforms'),
      item('paste-transforms', 'Paste Transforms', { disabled: true }),
    ];
    if (state.isGroup || state.hasAnyGroup
      || state.isInstanceParent || state.hasAnyInstanceParent) {
      const filtering = Boolean(state.filtering);
      lockedItems.push({ separator: true });
      if (state.isGroup) {
        lockedItems.push(item(
          'toggle-collapse-group',
          state.groupCollapsed ? 'Expand Group' : 'Collapse Group',
          { disabled: filtering },
        ));
      }
      if (state.isInstanceParent) {
        lockedItems.push(item(
          'toggle-collapse-instances',
          state.instancesCollapsed ? 'Expand Instances' : 'Collapse Instances',
          { disabled: filtering },
        ));
      }
      if (state.hasAnyGroup) {
        lockedItems.push(item('collapse-all-groups', 'Collapse All Groups', {
          disabled: filtering || !state.anyGroupExpanded,
        }));
        lockedItems.push(item('expand-all-groups', 'Expand All Groups', {
          disabled: filtering || !state.anyGroupCollapsed,
        }));
      }
      if (state.hasAnyInstanceParent) {
        lockedItems.push(item(
          'collapse-all-instances', 'Collapse All Instances', {
            disabled: filtering || !state.anyInstancesExpanded,
          },
        ));
        lockedItems.push(item(
          'expand-all-instances', 'Expand All Instances', {
            disabled: filtering || !state.anyInstancesCollapsed,
          },
        ));
      }
    }
    const atTopLocked = !(state.siblingIndex > 0);
    const atBottomLocked = !(state.siblingIndex
      < (state.siblingCount ?? 1) - 1);
    lockedItems.push({ separator: true });
    lockedItems.push(item('move-up', 'Move Up', { disabled: atTopLocked }));
    lockedItems.push(item('move-down', 'Move Down', {
      disabled: atBottomLocked,
    }));
    lockedItems.push(item('bring-to-front', 'Bring to Front', {
      disabled: atTopLocked,
    }));
    lockedItems.push(item('send-to-back', 'Send to Back', {
      disabled: atBottomLocked,
    }));
    return lockedItems;
  }
  const items = [
    item('rename', 'Rename', { shortcut: 'F2' }),
    item('duplicate', 'Duplicate', { shortcut: 'Ctrl+D' }),
    item('duplicate-linked', 'Duplicate Linked', { shortcut: 'Alt+D' }),
    ...(state.canMakeSingleUser
      ? [item('make-single-user', 'Make Single User')] : []),
    item('delete', 'Delete', { shortcut: 'Del' }),
    item('toggle-lock', state.lockLabel ?? 'Lock'),
    ...(state.isLibraryInstance
      ? [item('toggle-library-subtree',
        state.librarySubtreeShown ? 'Hide Subtree' : 'Show Subtree')]
      : []),
    { separator: true },
    item('copy-transforms', 'Copy Transforms'),
    item('paste-transforms', 'Paste Transforms', {
      disabled: !state.hasTransformClipboard,
    }),
    { separator: true },
  ];
  if (state.rootCount >= 2) {
    items.push(item('group', 'Group', { shortcut: 'Ctrl+G' }));
  }
  if (state.hasGroup) {
    items.push(item('ungroup', 'Ungroup', { shortcut: 'Ctrl+Shift+G' }));
  }
  if (state.rootCount >= 2 || state.hasGroup) items.push({ separator: true });
  // Keyboard alternative to outliner drag-and-drop: Move to
  // Group lists every group (current parent checked, cycle
  // destinations disabled — store.moveToGroupTargets), Move to
  // Root lifts the selection out of its group(s).
  const moveTargets = state.moveTargets ?? [];
  items.push(item('move-to-group', 'Move to Group', {
    disabled: !moveTargets.some((target) => !target.disabled),
    submenu: moveTargets.map((target) => item(
      `move-to-group:${target.id}`,
      target.label,
      {
        kind: 'radio',
        checked: Boolean(target.checked),
        disabled: Boolean(target.disabled),
      },
    )),
  }));
  items.push(item('move-to-root', 'Move to Root', {
    disabled: !state.canMoveToRoot,
  }));
  items.push(item('frame', 'Frame Selection', { shortcut: 'F' }));
  items.push(item('visibility', 'Visibility', {
    submenu: ['on', 'ghost', 'off'].map((value) => item(
      `visibility-${value}`,
      VISIBILITY_LABELS[value],
      { kind: 'radio', checked: state.visibility === value },
    )),
  }));
  // Outliner collapse (list only; scene/selection untouched):
  // toggle for a right-clicked group / instance parent, plus
  // Collapse/Expand All whenever the scene has groups or nested
  // instance parents, disabled when already so — and disabled
  // while filtering, which overrides collapse for display only.
  if (state.isGroup || state.hasAnyGroup
    || state.isInstanceParent || state.hasAnyInstanceParent) {
    const filtering = Boolean(state.filtering);
    items.push({ separator: true });
    if (state.isGroup) {
      items.push(item(
        'toggle-collapse-group',
        state.groupCollapsed ? 'Expand Group' : 'Collapse Group',
        { disabled: filtering },
      ));
    }
    if (state.isInstanceParent) {
      items.push(item(
        'toggle-collapse-instances',
        state.instancesCollapsed ? 'Expand Instances' : 'Collapse Instances',
        { disabled: filtering },
      ));
    }
    if (state.hasAnyGroup) {
      items.push(item('collapse-all-groups', 'Collapse All Groups', {
        disabled: filtering || !state.anyGroupExpanded,
      }));
      items.push(item('expand-all-groups', 'Expand All Groups', {
        disabled: filtering || !state.anyGroupCollapsed,
      }));
    }
    if (state.hasAnyInstanceParent) {
      items.push(item('collapse-all-instances', 'Collapse All Instances', {
        disabled: filtering || !state.anyInstancesExpanded,
      }));
      items.push(item('expand-all-instances', 'Expand All Instances', {
        disabled: filtering || !state.anyInstancesCollapsed,
      }));
    }
  }
  const atTop = !(state.siblingIndex > 0);
  const atBottom = !(state.siblingIndex < (state.siblingCount ?? 1) - 1);
  items.push({ separator: true });
  items.push(item('move-up', 'Move Up', { disabled: atTop }));
  items.push(item('move-down', 'Move Down', { disabled: atBottom }));
  items.push(item('bring-to-front', 'Bring to Front', { disabled: atTop }));
  items.push(item('send-to-back', 'Send to Back', { disabled: atBottom }));
  if (state.canMergeWeld) {
    items.push({ separator: true });
    items.push(item('merge-weld', 'Merge & Weld'));
  }
  return items;
};

// Clamp a fixed-position panel inside the viewport (8px margin).
export const clampMenuPosition = (x, y, width, height, viewport) => ({
  left: Math.max(8, Math.min(x, viewport.width - width - 8)),
  top: Math.max(8, Math.min(y, viewport.height - height - 8)),
});
