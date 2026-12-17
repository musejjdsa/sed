// Registers every custom element in one place. Importing this module is
// the only setup the components need.

import { registerControls } from './controls/register-controls.js';
import { ModelerApp } from './modeler-app.js';
import { ViewToolbar } from './view-toolbar.js';
import { ToolPanel } from './tool-panel.js';
import { SceneOutliner } from './scene-outliner.js';
import { InspectorPanel } from './inspector-panel.js';
import { ReferencePanel } from './reference-panel.js';
import { ViewPane } from './view-pane.js';

// Order matters: children first. Defining <modeler-app> upgrades the
// element in index.html immediately, and its connectedCallback assigns the
// store to its child elements — they must already be upgraded so their
// `store` setters run instead of becoming plain properties.
const ELEMENTS = {
  'view-toolbar': ViewToolbar,
  'tool-panel': ToolPanel,
  'scene-outliner': SceneOutliner,
  'inspector-panel': InspectorPanel,
  'reference-panel': ReferencePanel,
  'view-pane': ViewPane,
  'modeler-app': ModelerApp,
};

// Controls first: panel templates contain <sed-*> elements that must
// upgrade as the panels render.
registerControls();

for (const [tag, elementClass] of Object.entries(ELEMENTS)) {
  if (!customElements.get(tag)) customElements.define(tag, elementClass);
}
