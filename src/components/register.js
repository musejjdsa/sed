// Registers every custom element in one place. Importing this module is
// the only setup the components need.

import { registerControls } from './controls/register-controls.js';
import { ModelerApp } from './modeler-app.js';
import { ViewToolbar } from './view-toolbar.js';
import { MenuBar } from './menu-bar.js';
import { ToolPanel } from './tool-panel.js';
import { SceneOutliner } from './scene-outliner.js';
import { InspectorPanel } from './inspector-panel.js';
import { ViewPane } from './view-pane.js';
import { PreferencesDialog } from './preferences-dialog.js';
import { DiagnosticsPanel } from './diagnostics-panel.js';
import { CommandPalette } from './command-palette.js';
import { ToolOptionsBar } from './tool-options-bar.js';
import { PieMenu } from './pie-menu.js';
import { WallInDialog } from './wall-in-dialog.js';
import { LibraryDialog } from './library-dialog.js';
import { ScenesDialog } from './scenes-dialog.js';

// Order matters: children first. Defining <modeler-app> upgrades the
// element in index.html immediately, and its connectedCallback assigns the
// store to its child elements — they must already be upgraded so their
// `store` setters run instead of becoming plain properties.
const ELEMENTS = {
  'sed-menu-bar': MenuBar,
  'view-toolbar': ViewToolbar,
  'tool-panel': ToolPanel,
  'scene-outliner': SceneOutliner,
  'inspector-panel': InspectorPanel,
  'view-pane': ViewPane,
  'preferences-dialog': PreferencesDialog,
  'diagnostics-panel': DiagnosticsPanel,
  'command-palette': CommandPalette,
  'tool-options-bar': ToolOptionsBar,
  'pie-menu': PieMenu,
  'wall-in-dialog': WallInDialog,
  'library-dialog': LibraryDialog,
  'scenes-dialog': ScenesDialog,
  'modeler-app': ModelerApp,
};

// Controls first: panel templates contain <sed-*> elements that must
// upgrade as the panels render.
registerControls();

for (const [tag, elementClass] of Object.entries(ELEMENTS)) {
  if (!customElements.get(tag)) customElements.define(tag, elementClass);
}
