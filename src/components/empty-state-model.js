// Empty-scene starter prompt (pure, tested).
//
// When the scene holds no content — no objects, reference
// planes or figures (empty groups don't count as content) — each Perspective
// pane shows a faint centred prompt with the three ways to get
// started. The action ids are the existing menu command ids, so
// modeler-app dispatches them through runMenuCommand exactly like
// a menu click (Import / Reference Image open the menu bar's file
// pickers). The prompt disappears as soon as any content exists.

export const EMPTY_STATE_ACTIONS = [
  { id: 'add-box', label: 'Add Box', hint: 'B' },
  { id: 'import-scene', label: 'Import', hint: null },
  { id: 'add-reference', label: 'Reference Image', hint: null },
];

// Content = anything the user can see/model: objects,
// reference planes and figures. Groups alone (even nested) are structure,
// not content, so a scene of empty groups still prompts.
export const isSceneEmpty = (scene) => !Object.values(scene?.nodes ?? {})
  .some((node) => ['object', 'reference', 'figure'].includes(node?.kind));

// The prompt for one pane, or null when it should not show:
// only Perspective panes prompt (ortho panes stay clean grid),
// and only while the scene is empty.
export const emptyStateFor = ({ scene, viewType } = {}) => (
  viewType === 'perspective' && isSceneEmpty(scene)
    ? { heading: 'Empty scene', actions: EMPTY_STATE_ACTIONS }
    : null
);
