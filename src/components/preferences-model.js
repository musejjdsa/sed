// Pure model for Preferences > All Preferences…: the sidebar
// categories the modal enumerates. preferences-dialog.js renders
// this; keeping the list here makes it unit-testable without a
// DOM. Appearance holds ghost-visibility presentation, Grid the
// grid form, Walkthrough the player scale; General holds the theme
// placeholder (Dark active, Light disabled — not implemented).

export const PREFERENCE_CATEGORIES = Object.freeze([
  Object.freeze({ id: 'general', label: 'General' }),
  Object.freeze({ id: 'appearance', label: 'Appearance' }),
  Object.freeze({ id: 'grid', label: 'Grid' }),
  Object.freeze({ id: 'diagnostics', label: 'Diagnostics' }),
  Object.freeze({ id: 'walkthrough', label: 'Walkthrough' }),
]);

export const DEFAULT_PREFERENCE_CATEGORY = 'grid';

// Unknown/absent category ids land on the default, so a stale
// caller can never open the modal on a blank panel.
export const normalizePreferenceCategory = (id) => (
  PREFERENCE_CATEGORIES.some((category) => category.id === id)
    ? id
    : DEFAULT_PREFERENCE_CATEGORY
);
