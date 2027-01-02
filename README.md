# SED

SED is a basic 3D modeling webapp with four view panes on screen at once —
three stacked on the left, one large pane on the right — each showing
any of five orthographic views (Front, Right, Rear, Left, Top) or a free
perspective camera. Editable mesh topology (shared vertices + polygon
faces), grid snapping, face split/extrude/inset, grouping, rotation,
per-pane Rendered/Solids/Wireframe rendering, mask objects (boolean
difference in Rendered panes), a material library (per-object and
per-face assignment), and reference image planes (inspector crop preview with Apply/Reset Crop).

No build step. Modern JavaScript ES modules, custom web elements, native
CSS nesting with custom properties. Three.js is pinned via an import map
in `index.html` (currently 0.170.0 from jsDelivr), so first load needs
internet access for the CDN.

- Live: https://musejjdsa.github.io/sed/
- Source: https://github.com/musejjdsa/sed

The version number at the bottom of the sidebar links to that
version's GitHub release.

## Run it (Windows)

From this folder in PowerShell or Command Prompt:

```powershell
npx --yes serve .
```

Then open the printed URL (usually http://localhost:3000). Any static
server works; opening `index.html` as a `file://` URL does not, because
ES modules require http(s).

## Project structure

```
index.html                  import map + <modeler-app>
css/style.css               all styling (native nesting, custom properties)
src/main.js                 bootstrap: registers custom elements
src/version.js              VERSION + release URL (bump with package.json)
.github/workflows/
  test.yml                    CI test gate (PRs + main; required check)
  pages.yml                   Pages deploy, gated by the test job
src/model/                  pure logic — no DOM, no Three.js, unit-tested
  mat4.js                   4x4 matrices, XYZ Euler (matches Three.js)
  mesh-data.js              shared-vertex/polygon-face topology, primitives
  operations.js             snap math, split/cleave face, edge dissolve,
                            face delete, extrude, inset, weld, pull vertices
  cleave.js                 cleave plane/ghost-edge math, polygon clip, snap
  drag-snap.js              grid + Shift alignment snapping (tested)
  csg.js                    BSP boolean difference for masks (tested)
  scene-model.js            objects/groups/masks, transforms, JSON
  align.js                  Align/Center in ortho view (tested)
  materials.js              material library + assignment rules (tested)
  textures.js               image textures: planar world UVs (tested)
  bump.js                   procedural bump presets + normal PNG (tested)
  gltf-export.js            binary glTF (.glb) export (tested)
  walkthrough.js            first-person walk physics/collision (tested)
  wall-in.js                Wall In box planner (tested)
  group-counts.js           group member counts for outliner/inspector (tested)
  reference.js              reference image planes: defaults, orientation
  visibility.js             tri-state On/Ghost/Off visibility (tested)
  locking.js                selection locks, group-effective (tested)
  duplicate-placement.js    duplicate lands in current view (tested)
  add-placement.js          Add primitives land in current view (tested)
  figure.js                 human scale figure sprites (tested)
  selection-area.js         selection coverage/surface area (tested)
  library-item.js           library item schema/variants (tested)
  builtin-library.js        built-in library items, generated (tested)
src/app/
  store.js                  state, selection, actions, undo history
  autosave.js               debounced autosave (tested)
  scene-library.js          multi-scene library, IndexedDB (tested)
  library-storage.js        browser-local library (tested)
  diagnostics.js            action log ring buffer + formatting (tested)
  controller.js             per-pane pointer/keyboard: picking, dragging
  reference-image.js        load/downscale reference images, bake crop
src/view/
  layout.js                 pure 4-pane layout/separator math (tested)
  render-modes.js           per-pane Rendered/Solids/Wireframe (tested)
  cameras.js                5 ortho views + perspective orbit rig
  grid.js                   configurable grid + coloured axis lines
  floor-grid.js             Perspective floor disc + spotlight math (tested)
  grid-coverage.js          pure grid-rebuild decision (pan reuse, tested)
  grid-settings.js          grid colours/opacity/major-every + contrast (tested)
  ghost-settings.js         ghost-visibility presentation prefs (tested)
  normals.js                face-normal arrows for View > Normals (tested)
  perspective-camera.js  Perspective camera frustum overlay geometry
  face-picking.js           edge-on face screen-distance picking (tested)
  picking.js                occlusion picking + click cycling (tested)
  highlight.js              selected/hover element appearance (tested)
  cursor.js                 pane cursor affordances (tested)
  marquee.js                marquee rectangle inclusion math (tested)
  cleave-overlay.js         cleave SVG overlay show/hide (tested)
  gizmo.js                  transform gizmo handles + drag math (tested)
  three-view.js             Three.js rendering, overlays, picking helpers
src/components/             custom web elements (light DOM panels)
  controls/                 SED control library (shadow DOM, themed)
    base.js                   shared plumbing + --sed-* token contract
    sed-button.js             button (default/danger/row, pressed)
    sed-checkbox.js           checkbox with slotted label
    sed-select.js             drop-down menu + <sed-option>
    sed-input.js              text/number field with steppers
    sed-slider.js             range slider
    sed-file-button.js        file picker button
    sed-tooltip.js            themed tooltip for icon buttons
    register-controls.js      registers the control set
  register.js               registers all elements (children before app)
  modeler-app.js            4-pane layout, separators, persistence, wiring
  view-pane.js              one pane: view drop-down, header toggles, viewport
  icons.js                  inline SVG icons (render styles, modes)
  view-toolbar.js           top bar: menus, mode/gizmo icons
  tool-options-bar.js       contextual options bar under the top menu
  tool-options-model.js     pure options-bar contents (tested)
  grid-settings-form.js     shared grid form (popover + preferences modal)
  preferences-dialog.js     All Preferences modal (category sidebar)
  wall-in-dialog.js         Wall In generator modal
  preferences-model.js      preference categories (tested)
  diagnostics-panel.js      View > Diagnostics log panel
  menu-bar.js               File/Edit/Model/View/Preferences menus
  menu-model.js             pure menu structure + enabled states (tested)
  command-palette.js        Ctrl+K command search modal
  command-palette-model.js  pure palette flatten/search/recents (tested)
  pie-menu.js               Alt+Q radial mode/gizmo picker
  pie-menu-model.js         pure pie slices/geometry (tested)
  status-hint-model.js      pure status-bar tool hint (tested)
  empty-state-model.js      pure empty-scene starter prompt (tested)
  tool-panel.js             sidebar Materials library
  scene-outliner.js         object/group tree, tri-state eye, rename + context menu
  outliner-menu-model.js    pure context-menu structure + clamping (tested)
  outliner-drop-model.js    pure drag drop-target resolution (tested)
  view/outliner-state.js    pure outliner display tree + collapse state (tested)
  inspector-panel.js        numeric position/rotation, move up/down
  inspector-sections-model.js pure collapsible-section state (tested)
scripts/bundle.mjs          zero-dependency single-file bundler (Try-It)
tests/                      node --test suites (model, layout, render modes, CSG/masks, reference, version, bundle)
preview/                    verification screenshots (local only, gitignored)
```

The model layer is the source of truth; the Three.js scene graph is
rebuilt from it on every change. Scene data is plain JSON, which is what
makes undo snapshots and Export/Import trivial.

## Controls

Layout: four panes — Front, Top and Right stacked on the left (top to
bottom) and a large Perspective pane on the right by default. Each pane
has a view drop-down at the top-left of its header showing only the
active view (Front, Right, Rear, Left, Top or Perspective; duplicates
allowed, e.g. two Front panes at different zooms) — click it to reveal
the others and choose one. Then a separator, then rendering-style icon
toggle buttons. The selected rendering-style button is bright/accent,
the unselected ones dimmed; hovering (or keyboard-focusing) an icon
shows a themed tooltip naming it. Zoom-in, zoom-out and frame buttons sit
at the header's top-right (they drop out on very narrow panes — wheel
zoom and `F` still work). Rendering styles:

- **Rendered** — lit, shaded faces with edges (material colour,
  roughness, metalness, opacity and emissive).
- **Solids** — flat unlit face fill in the material colour with edges;
  the classic CAD shaded-solid read, especially clear in ortho panes.
- **Wireframe** — edges only, no face fill. Picking sees through
  objects: faces/edges/vertices on the far side are selectable,
  and repeated clicks at one spot cycle through the stack of
  matches nearest-first (front face, then the face behind it,
  wrapping around; Shift-click cycles while adding to the
  selection).

Picking is occlusion-aware: in Rendered and Solids panes only
directly visible faces, edges and vertices can be hovered or
selected — anything hidden behind an object surface is not
pickable (a cube's back corners can't be grabbed from the front,
and their vertex dots aren't drawn). Marquee selection and
cleave's ghost vertex and object-cleave vertex/midpoint snap follow the same rule in those panes;
Wireframe sweeps and snaps through everything. The one exception
is a mask ghosting translucent in a Solids pane: it stays visible
and pickable through its target. Hover and selection read differently:
hover is a pale highlight, a selected element is strong accent
with a marker (ringed vertex dot, edge endpoint dots, face
outline), and selected+hovered is the selected treatment
brightened. Edge highlight is the edge itself redrawn in the
highlight colour at normal edge width, in every pane; unselected
edges keep the default dark colour over Rendered/Solids fills and
a subdued slate in Wireframe (dark-on-dark was indiscernible
there), and ordinary edges always draw above the grid, so a
grid-aligned cube stays readable in ortho panes. The selected
edge still stands out. The hovered element is the element a
click at that spot selects. Whole items pre-highlight the same
way: hovering an object or reference plane (Object mode, or an
object body in an element mode) redraws its edges/border pale,
brightened when already selected — for a grouped item the whole
top-level group outlines, narrowing to the item itself while
Ctrl/Cmd is held (group drill, below). The cursor names the next
action: crosshair for cleave/marquee, ew-resize for inset,
grab over anything hovered, the pivot, the face arrow, gizmo
handles (nwse-resize for Scale) and while Space arms pan,
grabbing during drags.

Rendering mode belongs to the pane, not the view: changing a pane's
view keeps its mode. Defaults are Solids in the three stacked panes and
Rendered in the large pane. Selection/hover highlights (accent selected
element, pale hover, tinted fill) stay legible in all three
modes. Each pane keeps its own camera (ortho zoom/pan, perspective
orbit) and editing works in every pane.

Click a pane to make it the active pane (accent frame + lit dot in its
header). Each pane header sets its own view/render style/grid visibility; keys `1` Front,
`2` Right, `3` Rear, `4` Left, `5` Top, `6` Perspective and `F` (frame
selection — the whole scene when nothing is selected) act on the
active pane / its view type. The top bar holds the
menu bar (File: New Scene/Import/Export JSON/Export GLB; Edit: undo/duplicate/
duplicate linked/make single user/delete/
group/Lock Selection/Unlock All/Merge & Weld/Boolean Union/Cleanup/Join Faces/Align; Model: add
primitives/reference, cleave/inset/extrude/split/create face/join faces/bake/
Boolean Union/Cleanup/Align, Apply Transforms,
Pivot, Flip Faces/Recalculate Outside; View: frame,
Isolate Selection/Re-isolate Selection, Walkthrough,
Normals/Perspective Camera in Ortho Views/Grid/Snap toggles,
Diagnostics, Reset Layout; Preferences: Theme — Dark, Light not yet available, Spotlight
Grid, All Preferences… `Ctrl+,`) and edit-mode and transform-gizmo icons.
Under it, a slim **tool options bar** follows the active tool/mode:
armed cleave/inset state with Cancel/Commit, gizmo snap hint and
custom-pivot toggle, Face-mode extrude/inset distances with
Split/Extrude/Inset/Cleave/Join, vertex/edge Create Face, object
Duplicate/Group/Cleave/Delete — plus a selection summary and the
grid group (show active pane/snap/cell-size/settings) pinned right. **Command Palette** (`Ctrl+K` / `Cmd+K`, also
View menu) searches every menu command by name, menu path, or
shortcut (substring + fuzzy): type to filter, `↑`/`↓` move,
`Enter` runs, `Esc` closes. Disabled commands show greyed with
what they need; an empty query lists recent commands first
(persisted with the layout). **Mode / Gizmo Pie Menu**
(`Alt+Q` at the cursor, also View menu centred; `Q` alone is the
Select gizmo) is a radial picker: edit modes across the top half,
gizmo tools across the bottom, current ones marked. Flick toward
a slice and release `Alt`, or click a slice, to apply; releasing
`Alt` with the cursor still centred leaves it open for a click,
and `Esc` or a click outside cancels. The sidebar
holds the outliner, inspector and Materials (collapsed to a swatch
row until expanded). Inspector fields group into collapsible
sections — Transform, Dimensions, Material, Texture, Visibility, Segments,
Reference, Mask, Actions, Pivot (only the ones the selection has);
Transform/Dimensions/Material/Visibility and the
selection-specific sections start open, Mask and Pivot start
collapsed, and the fold state persists with the layout.

Visibility: every Scene-list row (object, group, reference plane)
has an eye button cycling **On → Ghost → Off → On** (also a
Visibility drop-down in the inspector). On renders and picks
normally. Ghost draws a faint outline/fill in every pane/render
mode but viewport clicks pass through it and it never occludes —
select it in the Scene list to edit it. Off is not rendered or
pickable. A group's state combines with descendants', most
restrictive wins (Off > Ghost > On): an Off group hides its
subtree, a Ghost group ghosts On descendants, a child set Off
stays Off, and each node's own state is preserved underneath.
Ghost presentation (fill opacity, colour, outline-only, edge
opacity) lives in Preferences > All Preferences > Appearance and
persists with the layout. Visibility is saved in Export/Import
JSON and autosave; legacy `visible: false` migrates to Off. Mask
cutting is display-independent: a Ghost/Off mask still cuts its
target in Rendered panes, and a Ghost target shows its cut result
ghosted.

**Locks:** every Scene-list row (object, group, reference
plane) has a padlock toggle, and the inspector's Visibility
section has a **Locked** checkbox. A locked item cannot be
selected in any mode — viewport clicks, hover, marquee and
Ctrl-drill skip it and pass through to whatever is behind, its
vertices/edges/faces are unpickable, and locking a selected
item deselects it. Locking a group locks its whole subtree
(descendants keep their own lock flags underneath, restored
when the group unlocks); locked rows dim and carry a `locked`
badge. Unlock from the row padlock or right-click **Unlock**
(a row locked via its group names the group and unlocks it);
**Edit > Lock Selection** locks the selection, **Edit >
Unlock All** clears every lock. Locked items still render,
cut/be cut as boolean modifiers, collide in Walkthrough, and
move with an unlocked ancestor group — the lock bars selection
only. Locks are undoable and saved in Export/Import JSON and
autosave (reference planes' older lock flag is the same flag).

**Isolate Selection** (View menu, `Alt+I`; `I` alone is Inset)
hides everything except the selected object(s), group descendants,
or a selected face/edge/vertex's whole object, in every pane's
rendering and viewport picking, and frames it in the active pane
(other panes keep their cameras). A banner above the status bar
names the isolated item(s) with an **Exit Isolation** button;
`Alt+I` or `Escape` (once no drag/tool cancel is pending) also
exits. Exit restores every pane camera and the layout exactly as
they were before isolating. The isolated set is fixed at entry —
selection changes do not widen it; **View > Re-isolate Selection**
replaces it with the current selection (keeping the original
restore snapshot). Editing works normally while isolated, and
nodes created then (add/duplicate/cleave halves) join the set so
they do not vanish as they are made. Isolated items display On
even when Ghost/Off (an external mask does not cut an isolated
target; an isolated mask alone still shows); stored visibility
is never mutated, so exit restores it exactly. The outliner and
inspector still reach the whole scene. Isolation is editor state
only — never in scene JSON, autosave, or the layout; New Scene /
Import end it.

**Walkthrough** (top-bar **Play** button, View menu, or `Alt+W`;
`W` alone is the Move gizmo) drops you inside the scene
first-person in the large (main) pane — always that pane,
whatever was active, switching it to Perspective for the walk
if needed and keeping its render mode. The stacked panes stay
visible beside it, each drawing the player as a pink box
(capsule diameter × height, nose arrow at eye height showing
the facing way) that tracks you live as you move, turn and
rescale; they are view-only while walking. Pointer lock drives
mouse look (click the view to capture the mouse; drag-look
works if pointer lock is refused), eye height 1.7m at player
scale 1. **All Preferences > Walkthrough** sets the
player scale — presets (1/100, 1/20, 1/10, 1/4, 1/2, 1x, 2x,
5x, 10x), any numeric scale, or a custom **Player height**
(unit-aware length field: metres, or ft/in in Imperial) —
so a 1/10-scale building gets a 1/10-scale player (height
0.18m, eye 0.17m). Height and scale are two names for the same
player (scale = height ÷ 1.8m): setting one updates the other,
and **Reset to Default** returns to the standard 1.8m player
(eye 1.7m, scale 1). Eye height, capsule radius/height,
step-up, walk/sprint/fly speed, gravity and jump all scale in
proportion. The HUD shows e.g. `Player 1/10 · height 0.18m
(eye 0.17m)` with −/+ buttons, and `[` / `]` step presets
while walking (feet stay put); the scale/height persists with
the layout.
`WASD`/arrows move, `Space` jumps, `Shift` sprints, `F` toggles
fly mode (`Space`/`C` up/down while flying), `Esc` (or `Alt+W`,
or the HUD Exit button) returns to the editor with every pane
camera and the layout restored exactly as before (including
the large pane's previous view). You spawn at the large pane's
view centre/target, feet on whatever supports them, facing the
way it was looking — moved clear if that spot is inside
geometry. The player box is an overlay only: never picked,
saved or exported. Collision runs against the triangulated
faces of effectively-On objects (step up 0.45m, ceilings clamp
jumps, the y = 0 ground plane is solid); Ghost/Off objects and
reference planes do not collide, mask objects do not collide
and their targets collide raw (Bake Mask first for a walkable
cut doorway), and under isolation only the isolated set
collides. Fly mode ignores gravity and collision — the escape
hatch for inspecting from inside geometry. Walkthrough is
editor state only, never in scene JSON/autosave (player scale
persists with the layout).

**Units** (Preferences > All Preferences > General > Units:
**Metric** / **Imperial**, persisted with the layout, switchable
any time while designing) is a display/input facade — the scene
is always metres internally, so scene JSON, autosave and GLB
export never change and switching never alters the model. Metric
shows bare metres and reads a plain number as metres; Imperial
shows feet/inches with fractions (`5' 9 1/2"`, nearest 1/32") and
reads a plain number as feet. Explicit suffixes parse the same in
both (`2.5m`, `250cm`, `23.75ft`, `5' 9 1/2"`, `6in`). Inspector
position/dimensions/pivot, reference size, grid cell, tool-options
extrude/inset distances, status readouts (drag deltas, positions,
extrude/inset/face-arrow amounts, union volume in ft³), and the
Walkthrough HUD/preferences eye-height readout all follow the
system. Length-field stepping follows too: arrow keys step 1m /
1ft (Shift ×10), wheel 0.1m / 1in per notch, drag-scrub 0.01m /
1/16in per pixel. Diagnostics details follow the system for the
lengths they name; coordinates there are readouts, not storage.

Separators: drag the vertical separator to resize the left column vs
the large pane; drag either horizontal separator to resize the two
stacked panes it divides. Double-click the vertical separator to reset
to 50/50; double-click a horizontal separator to equalize the two panes
it divides (the third pane is untouched — double-click both for equal
thirds). Panes can't be dragged below a usable minimum (180px wide,
120px tall, shrinking proportionally on very small windows). A focused
separator also responds to arrow keys (nudge) and Enter (reset). Pane
view choices, rendering modes, grid visibility, separator positions,
the active pane and the Spotlight Grid preference are remembered in
`localStorage` across reloads (layouts saved before those existed load
with the defaults: grids on, spotlight off); double-click
resets are the way back to separator defaults. On narrow screens the
right panel moves to a strip along the bottom so the panes keep usable
width.

**Show Perspective Camera in Ortho Views** (View menu, or
Preferences > All Preferences > General; off by default, persisted
with the layout) draws every Perspective pane's camera in the ortho
panes: an oriented position marker with a `Perspective · Pane N`
label, the frustum cone (near + target-plane rectangles, faint
fill) out to its orbit target, and the centre view direction with
a cone and target diamond. Depth-test is off so it reads through
the model; multiple Perspective panes each get their own colour
and label, and orbiting/panning/zooming/framing/resizing a
Perspective pane updates the ortho overlays live. It is never
drawn in a Perspective pane itself.

Navigation per pane: mouse wheel zooms (to the cursor in ortho views).
Ortho panes pan with middle/right-drag or Space/Alt-drag (while
cleave is armed, Alt+left-drag is cleave's edge-intersection snap
instead). In
Perspective those drags orbit; hold Shift with any of them
(Shift+right/middle-drag, Shift+Space/Alt-drag) to pan instead.
`F`, View > Frame Selection and the pane frame button fit the
current selection (object, group, elements or reference plane) in
the active pane, or the whole scene when nothing is selected.

Edit modes: `O` Object, `V` Vertex, `E` Edge, `A` Face (or the top
bar icons). Hover highlights; click selects; drag pulls:

- Object mode: drag moves the object (or group) in the view plane;
  Shift-click adds to the selection (Shift-clicking a selected object
  toggles it back out), and Shift-drag adds the object if needed and
  moves the whole selection together. `PageUp`/`PageDown` move up/down by
  one grid cell (Shift for a tenth). Inspector has numeric X/Y/Z position
  and rotation (degrees) plus Move Up/Down buttons. **Dimensions**
  (Width/Height/Depth) show the selection's world bounding-box size;
  editing one sets that axis exactly, scaling about the bbox centre
  (other axes unchanged) — works for objects, groups (descendants
  scale with their separation) and element sets. Dimension, position
  and reference-width fields accept units: plain numbers are the
  current unit system's base unit (see Units below), and explicit
  suffixes always win — `2.5m`, `250cm`, `2500mm`, `23.75ft`,
  `23'9"`, `6in`. Zero/negative/invalid sizes refuse with a
  status + diagnostics entry.
- Vertex mode: only the active object's vertices are shown and
  selectable — click an object (or select it in the outliner) to make
  it active, then drag its vertices. A selected group makes all its
  objects active. This keeps coincident corners of neighbouring
  objects from being grabbed by mistake.
- Edge mode: drag edges in the view plane. Adjacent faces follow
  because vertices are shared. In Perspective, vertex/edge dragging
  happens on a camera-facing plane (no grid snap there; Shift
  edge-line alignment still applies within the view plane).
- **Create Face** (`Shift+F`, Model menu — plain `F` frames): in
  Vertex mode, select 3+ vertices of one object in any order
  (marquee works) and a surface is created between them, ordered
  around their centroid; in Edge mode, select edges forming a
  closed loop. Winding is auto-oriented — shared edges with
  existing faces force consistent normals when closing a hole, a
  free-standing face faces the active pane's camera — so clockwise
  vs counter-clockwise selection never matters. Non-planar loops
  are allowed and noted; duplicate faces, open loops, collinear
  vertices and multi-object selections refuse with a reason in the
  status bar and diagnostics log. The new face (object-default
  material) becomes the selection; one undo step.
- Face mode: click a face, then Split (`S`) divides it across the
  midpoints of two opposite edges — midpoints propagate into neighbouring
  faces so the mesh stays watertight — or Extrude (`X`) pushes it along
  its normal by the distance in the tool panel (negative = inward).
  An accent **face arrow** also appears at the selected face(s)'
  centroid along the (average) face normal: drag it to translate
  the face(s) along the normal — shared vertices move once (on
  the bisector for adjacent faces), neighbouring faces stretch,
  and no topology is created (tenth-cell grid snap, negative moves
  inward, release commits as one undo step, Escape cancels; when
  the normal points at the camera, drag up/down instead). That
  includes an extrusion cap: the arrow moves the cap face, while
  Extrude (`X`) remains the topology-creating push/pull. **Inset** (`I`, or the
  tool options bar button) creates a coplanar frame ring inside the
  selected face(s) without extruding: drag horizontally to adjust the
  inset amount (or set the exact distance in the options bar), click/
  Enter commits, Escape cancels; the inner face stays selected, ready
  to move/extrude — inset a rectangle, then pull the inner face in for a
  window frame and glass recess. Amounts clamp below the collapse
  point; non-planar faces refuse. **Join Faces** (`J`, Edit/Model
  menu, tool options bar) merges 2+ selected adjacent coplanar
  faces of one object into a single n-gon — the scoped version
  of Cleanup's seam dissolving: shared edges dissolve (including
  T-junction partial edges), collinear outline vertices are
  removed only where no other face still needs them, and
  interior vertices the join orphans are pruned. Differing
  materials keep the first selected face's, reported in the
  status bar. Non-adjacent, non-coplanar, opposite-facing,
  overlapping, hole-enclosing or multi-object selections refuse
  with the reason; the joined face becomes the selection, one
  undo step, instances propagate. Dragging in Face mode moves the
  object; Shift-dragging moves the whole selection (adding the face's
  object first if needed).

Transform gizmo (Transform section, or `W` Move / `R` Rotate /
`T` Scale / `Q` Select — `E` is Edge mode, so Maya's W/E/R cluster
can't be used verbatim): traditional axis handles at the selection
centroid in every pane, screen-constant size, drawn on top
(depth-test off, never frustum-culled), with picking precedence
over elements. The gizmo is visible in a pane exactly when the
selected object is: it hides for Ghost/Off/isolated-out
selections and when no part of the selection is in view, and
when the centroid is off-screen or behind the Perspective
camera while part of the object is still visible, the drawn
centre clamps into the pane so a handle stays grabbable (drag
math still uses the true centroid; a handle reaching behind
the camera drops out alone instead of hiding the whole gizmo).
The whole gizmo — every arrow tip included — is also fitted
inside the pane: zoomed in near an edge, the drawn centre
shifts the minimum amount that keeps all tips comfortably
on-screen, and in a pane too short/narrow for the full
screen-constant size the gizmo shrinks to fit. Move has axis arrows, plane
squares and a centre free-move handle; Rotate has axis rings;
Scale has axis cube tips, plane squares and a centre uniform
handle (drag up/down). Applies to objects, groups, element sets
and single elements about their combined centroid; reference
planes move/rotate but size by Width. Grid snap on Move is
vertex-based (below); rotate snaps 15°, scale 0.1 (Shift during
either = fine: 1° / 0.01; Shift during a face-arrow drag =
hundredth-cell). Holding **Shift** during any move drag — Move
gizmo (axis, plane and centre handles), object drag, or
element drag — alignment-snaps instead. Two alignments compete
on screen correction and the nearer click wins: *vertex
alignment* (per drag axis, any dragged vertex clicks into exact
coordinate alignment with a visible vertex of any object, e.g.
drag Z with Shift to match another vertex's Z) and *edge-line
alignment* (a dragged edge clicks when its line in the pane's
projection becomes collinear with a visible edge's line —
near-parallel directions, segments overlapping along the line —
regardless of where the vertices sit, so diagonal edges align
with no shared coordinate; Wireframe aligns through everything,
Solids/Rendered only to directly visible edges). Both work
within 18 screen pixels, occlusion per pane render mode,
dragged geometry excluded as its own source. A cyan guide/ring
marks the source in every pane (both edge segments for a line
snap), the status bar names it (`Snap Z = 1.25 (vertex 3 of
Box B)` / `Snap edge line (edge 6–7 of Box B)`), axes with no
alignment in range fall back to grid/free, and pressing or
releasing Shift mid-drag re-snaps live. Hover
highlights the handle, the status bar reads the axis and amount
while dragging, Escape cancels the drag restoring the scene, and
each drag is one undo step. Clicking elsewhere still selects
normally; the gizmo follows.

Apply Transforms (Model menu): **Apply Rotation**, **Apply
Position** and **Apply All** bake the selection's local rotation
and/or position into what it holds — object vertices, group
children's local transforms, a reference plane's quad offset —
and reset the baked component(s) to zero with the world
appearance identical, descendants included (nested groups too).
Scale has no item: it is already baked by the inspector/gizmo.
Apply Position keeps rotation (the origin lands on the parent
origin); Apply Rotation keeps position. One undo step; a
selection already at zero is a no-op with no history entry.

Align (Edit/Model > Align) has two semantics. **Center in
View**, **Align Center Horizontally** and **Align Center
Vertically** keep the active/reference split: select the
reference object(s) or group first, then Shift-select the
object to move **last** — the active (last-selected) node is
the only thing that moves, the rest of the selection is a
stationary reference frame whose combined bounding box it
centres on along the active ortho view's axes (Top centres
X/Z, Front centres X/Y). **Align Left / Right / Bottom / Top**
instead move almost every selected item: all bounding-box
edges land on the extreme item's screen edge — right-align
leaves the rightmost item in place and moves the rest to its
right edge, top-align leaves the topmost, and so on (items
tied at the extreme all stay). Edge alignment needs 2+ items
and has no active/reference split. Either way the depth axis
is never touched, groups and reference planes take part (a
locked reference plane refuses if it would have to move, but
may sit at the extreme), perspective refuses with the reason,
and one undo step covers the move; already aligned is a
no-op.
**Distribute Horizontally / Vertically** (same submenu) takes
3+ selected items with no active/reference split: items sort by
bounding-box centre along the chosen screen axis, the outermost
two never move, and the interior items move on that axis only so
centres are evenly spaced — centre-to-centre spacing, not equal
edge-to-edge gaps, so differently sized items keep different
gaps. The other view axis and depth are untouched; groups and
reference planes take part (a locked plane may sit at an end,
but refuses as an interior item); perspective, fewer than three
items, element selections, and ancestor-plus-descendant
selections refuse with the reason. One undo step; already even
is a no-op.

Custom pivot (Model > Pivot, or the inspector's Pivot fieldset):
enable **Custom Pivot** and the Rotate (`R`) and Scale (`T`)
gizmos — and the inspector's Rotation Δ / Scale fields, for node
and element selections alike — act about a placed world point
instead of the selection centroid; the Move gizmo is unchanged.
A magenta octahedron-and-cross marker shows the pivot in every
pane: drag it in an ortho pane (view plane) or Perspective
(ground plane through the pivot) with the usual snapping — an
exact visible vertex within 14px wins, Shift aligns a coordinate
to a visible vertex, otherwise grid snap (Snap toggle respected);
Escape cancels the drag. Numeric X/Y/Z fields (units parse) place
it exactly, **Set to Centroid** puts it on the selection centroid,
and **Reset Pivot** returns to centroid behaviour (the point is
kept for re-enabling). **Set Origin to Pivot** permanently moves
the selected object/group/reference origin(s) onto the pivot —
parent-adjusted, rotation kept, contents offset so the world
appearance is identical; an instance is made single-user first
and says so. One undo step; an origin already on the pivot is a
no-op. The pivot is editor state: it persists with the layout
across sessions, and is deliberately not written to scene
Export/Import JSON or autosave.

Normals: **Flip Faces** (`Shift+N`, Model menu) reverses the
winding of the selected face(s), or every face of the selected
objects/groups. **Recalculate Outside** (`N`) makes winding
consistent across shared edges per connected component and
orients each component outward — by signed volume when closed;
open components are best-effort (normals away from the component
centroid) and reported in the status/diagnostics, as are
non-manifold conflicts. Already-outward is a no-op. Winding is
saved exactly as-is in Export/Import JSON and autosave, so a
flipped object stays flipped; View > Normals shows the arrows.

Materials (sidebar, expand the swatch row): a scene library of named materials (colour,
roughness, metalness, opacity, emissive) — select one there to edit it.
Apply from the inspector **Material** dropdown, which shows the
selection's effective material (Mixed / Default color when applicable)
and applies the chosen material immediately: in Face mode it assigns
the selected face(s); Edge/Vertex mode assigns the adjacent faces;
Object mode sets each selected object's default material (groups
expand) and clears face overrides. Default color clears back to the
flat colour. Library instances refuse (transform-only).
Editing a material updates every assigned face live; deleting one
falls back to the object default (or the object's flat colour).
Split/extrude/inset/cleave halves inherit the source face's material, the
cleave cap and mask-bake cavity take the object default, and
dissolving a seam between two materials falls back to the default.
Old scenes migrate their flat object colours into shared materials.

**Image textures** (JED/JKEdit style): a material can carry an image
(Materials panel > Texture > Add image…; embedded in scene JSON as a
data URL, downscaled to at most 2048px like reference planes) plus a
**default size** — the tile width in metres (height follows the image
aspect). The material carries no offset/scale/rotation; that transform
is **per face** (`mesh.faceTextures`, parallel to `faceMaterials`):
select faces (Edge/Vertex select their adjacent faces) and edit
Offset U/V, Scale U/V and Rotation in the inspector **Texture**
section. Scale multiplies the repeat count (2 = tiles twice as often);
negative flips. UVs are generated by **world-space planar projection**
(face normal picks the plane, texture-up is world +Y for walls, -Z for
floors), so coplanar neighbouring faces — even on different objects —
share one continuous texture space and brick/panel lines continue
across seams; moving an object through the world slides the texture
over it, JED-style. Textures show in Solids and Rendered panes;
Wireframe stays outline-only. **Copy Texture / Paste Texture**
(Edit menu, `Ctrl+Shift+C` / `Ctrl+Shift+V`) is mode-aware: Object
mode copies whole objects (default material + face overrides +
transforms), Face mode the selected faces, Edge/Vertex their adjacent
faces — paste onto a neighbouring surface, even on another object, and
it lines up. Split/extrude/inset/cleave halves inherit the source
face's transform; Cleanup will not dissolve a seam between
differently-transformed faces. Instances share transforms with their
mesh; library items embed textured materials and per-face transforms.
Only embedded `data:image` URLs are accepted on import — a scene or
library file can never point the renderer at a remote image. GLB
export embeds the image with a repeat sampler and `TEXCOORD_0` from
the same world-space UVs (textured instances get their own glTF mesh,
since world UVs differ per placement).

**Bump / relief** (Materials panel > Bump / Relief): a material can
carry an optional procedural bump preset — None, Orange Peel, Fine
Grain, Coarse Grain, Brushed, Canvas / Woven, Leather, Concrete or
Diamond Plate (Custom, for your own image, is reserved and disabled
for now) — with **Strength** and **Scale** sliders. The heightfield
is generated from tileable periodic noise, so nothing is stored in
the scene but `{ preset, strength, scale }`; it rides the same
world-space planar UVs as image textures, works on an untextured
material, and the per-face texture transform applies to it too.
Relief shades in **Rendered** panes only (Solids is unlit flat
colour; Wireframe stays outline-only). GLB export converts the
heightfield to a tangent-space normal map (`normalTexture`, with
`KHR_texture_transform` carrying a non-1 scale), since glTF has no
bump map. Library items carry bump with their materials.

**Export GLB** (File menu) writes binary glTF 2.0 (`sed-scene.glb`)
for Blender, Unity, Unreal and web viewers. Hierarchy, names and
local transforms are preserved; instances share one glTF mesh;
polygon faces triangulate (ear-clipped, flat normals) into one
primitive per effective material, with colour/roughness/metalness/
opacity/emissive as PBR factors. Only effectively-visible (On)
objects export — Ghost/Off objects (including under Ghost/Off
groups) and reference image planes are excluded, and groups left
empty are dropped. Masks export raw: mask and target both export
uncut, so Bake Mask first for a cut result. Coordinates are
already Y-up metres, glTF's convention, so nothing is rescaled.

Cleave (`C`): in Face mode, with a face selected, press `C` and a
ghost vertex rides the nearest visible edge of the face as you move
the mouse (occluded edges don't count in Rendered/Solids panes;
Wireframe sees through). Ghost, placed marker and dotted chord draw
in every pane — ortho panes included, dimmed where the point is on
the far side of the solid in that view. Click to place it, then a
dotted line follows the ghost to another edge; click again and the
face splits between the two points, inserting vertices that
propagate into neighbouring faces so the mesh stays watertight.
Points snap to grid increments along the edge, and to the edge's
midpoint (exactly 50%, `Snap midpoint` status, green marker) when
the ghost is near it — midpoint wins over grid; hold Shift to snap
to an existing corner (diagonal corner-to-corner cleaves), or —
away from corners — to alignment-snap: the new vertex takes the X
or Y (view-plane axes; any axis in Perspective) of a vertex on
another edge, with a cyan guide to that vertex and a status readout
(`Snap Y = 1 (vertex 7)`). Hold Alt in an ortho pane to snap to
where another visible edge crosses a face edge on screen
(`Snap edge intersection`, magenta marker) — Alt wins over every
other snap while held. Both points on one edge refuses
and keeps the first point placed. Works in the Perspective pane too.
In Object mode cleave is JED's sector cleave: drag a straight line in
an orthographic pane and each selected object is cut into two objects
along the line's plane, keeping both halves (the piece left of the
drag direction is selected, ready to move or delete — cleave a corner
off and delete it); the Perspective pane refuses there, since the grid
must be aligned to the view. A hover dot shows where the cleave would
begin, and during the drag start/end dots plus the line between them
draw in every pane (dimmed where a snapped point is on the far side
of the solid in that view). Both endpoints snap to the selected
object(s): a visible vertex within 14px wins (solid accent dot), then
an edge midpoint — exactly 50% — within 12px (solid green dot), then
grid snap (hollow dot); the status bar names the snap
(`Snap vertex 6 of Box A`, `Snap midpoint of edge 6–7 of Box A`).
Hold Shift for alignment snap below those: one endpoint coordinate
takes a vertex's matching X/Y/Z, with a cyan guide to that vertex.
Hold Alt to snap an endpoint to the nearest projected intersection
of two visible edges in the pane (magenta dot, `Snap edge
intersection`), overriding vertex/midpoint/alignment/grid while
held; pressing or releasing Alt mid-drag re-snaps live, and
Alt+left-drag cleaves instead of panning while the tool is armed
(Space/middle/right-drag still pan). Crossings follow the pane's
occlusion rules — Solids/Rendered only where both edges are
directly visible, Wireframe through everything — and meetings at
a shared vertex stay vertex snap, not intersection snap.
Release cuts through exactly the snapped dots shown. Escape or
right-click cancels. Object
halves are polygon-clipped against the plane, so untouched faces
stay quads and only the cut gains a cap face (CSG remains a
fallback for meshes clipping can't handle cleanly); a mask's halves both
keep masking its target, while masks pointing at a cleaved object are
cleared. Reference planes don't cleave. One undo step — undoing a face
cleave removes the new edge and both inserted vertices entirely.

Delete (`Del`) acts on what the mode selects: Object mode deletes
the selected item(s); Edge mode dissolves the selected edge(s) —
the two faces sharing an edge merge into one polygon, and vertices
still used by other faces are always retained (only orphaned
vertices are pruned), which cleans up bake triangulation seams;
Face mode deletes the selected face(s), leaving a hole; Vertex
mode dissolves the selected vertex/vertices when removal
preserves the shape — collinear degree-2, interior planar
(grid intersection, fan centre), duplicate, unused, or a
T-junction vertex once its coplanar seam dissolves — and refuses
real corners whose removal would change the shape, rather than
deleting the object. Boundary or non-manifold edges refuse with
a status note. Marquee-selected element sets act as one undo step.

Grid: cell size (default 1 m) and snap toggle in the top bar (also
View menu). Grid visibility is per pane — the grid toggle in each
pane header (the top-bar/View-menu Grid toggle acts on the active
pane) — and persists with the layout; all panes default on. Ortho
panes draw their view-plane grid; Perspective panes draw a circular
floor grid on the XZ plane at y = 0, feathered to transparent at
its rim and sized to the orbit distance. Preferences > Spotlight
Grid instead shows the Perspective floor grid only as a feathered
disc around the selection (centred under it on the floor, radius =
its footprint diagonal, so the diameter is ~2x the selection; no
selection, no grid). Spotlight never affects ortho panes. The grid
icon beside the cell-size field opens a settings popover (cell,
major-line spacing, minor/major/axis colours + opacity, snap,
spotlight, reset) that applies live and persists with the layout;
Escape or clicking elsewhere closes it. Preferences > All
Preferences… (`Ctrl+,`) opens a modal with a category sidebar
(General: theme; Diagnostics: record on/off, history size, clear
history; Grid: the same settings plus spotlight size —
radius multiplier, default 1 = diameter ~2x the selection —
feather start, opacity, and an optional spotlight colour
override); it live-applies and persists the same way, and closes
with the ✕, Escape, or a backdrop click. Diagnostics are on by
default: major actions (cleave with its snapped endpoints and
plane, extrude, inset, merge/weld, bake, delete, import/export,
new scene, undo/redo, material apply) record timestamp, outcome
(success/refused/failed/cancelled) and details to a session-only
log, last 100 actions by default (configurable 10–1000 in All
Preferences > Diagnostics, settings persist, entries don't).
View > Diagnostics docks the log above the status bar, newest
first, with Copy / Export / Clear for bug reports. With
snapping on, dragging snaps by the selection's nearest vertex:
every vertex of the dragged object/group/element set is a snap
candidate, and the smallest correction (within 0.35 cell) that
puts one exactly on a grid intersection of the drag plane wins —
so a cube in Top view clicks onto the grid by its corner even
when its centre is at a half-cell offset. The centroid is the
fallback when no vertex is close. A green ring marks the snapped
vertex/grid point and the status bar names it. This applies to
object/element drags in ortho panes, Perspective ground-plane
object drags, and the Move gizmo (axis handles snap the nearest
vertex coordinate to a grid plane). Snap off = free drag; the
grid itself never moves.

**Snap modifiers, standardized:** no modifier = grid snap (Snap
toggle); **Shift** held during a drag = alignment snap (vertex
coordinates + edge lines, above; pivot drags align to vertices;
cleave points align below vertex/midpoint). Shift at press time
keeps its selection meaning (add to selection, marquee
additive) — holding it through the drag is what aligns. Where
alignment has no meaning, Shift = fine (Rotate 1°, Scale 0.01,
face arrow hundredth-cell). **Alt** is cleave's
edge-intersection snap and nothing else in editing: elsewhere
Alt+left-drag is camera navigation, so a move drag cannot start
with Alt held. (Walkthrough Shift = sprint and number-field
Shift = coarse step are their own contexts.) Axis lines are coloured X red, Y green,
Z blue.

Objects: Add Box (`B`), Sphere (`P`), Cylinder (`Y`), Plane (`L`),
Circle (`K`) — all editable shared-vertex meshes — Duplicate
(`Ctrl+D`), Duplicate Linked (`Alt+D`), Delete (`Del`). A new
primitive lands within the active pane's current view: centred
first, successive adds stepping sideways along the view's right
(step shrunk to keep the whole primitive in frame in a narrow
view) so they don't stack. Solids rest on y = 0 and Plane/Circle
lie on y = 0 when the ground is in frame; a view moved away from
the ground centres the primitive on the view instead. Ortho depth
(the facing-axis coordinate) comes from the view centre, Top view
grounds at its centre x/z, and Perspective places at the orbit
target's x/z. Pure model in add-placement.js. Duplicates
take the first free numbered suffix (`Box (1)`, `Box (2)`, …),
including group descendants and materials; duplicating `Box (1)`
continues the series rather than appending another suffix.

**Human scale figures** (Model > **Add Adult Figure** / **Add Child
Figure**): a flat silhouette sprite standing with arms at its side,
always facing the viewer in every pane (cylindrical billboard,
2.5D-sprite style — it yaws to the camera, never tilts). Adult
defaults to 5'11" (1.8034m), child to 4'8" (1.4224m), with child
proportions (bigger head, shorter legs), not a scaled adult. A new
figure lands standing on y = 0 at the active pane's view centre;
successive figures step sideways so they don't stack. Select one
to set its **Height** in the inspector (unit-aware, width follows
the proportions, Reset Height restores the default). Wireframe
panes draw the outline only; Solids/Rendered draw a solid fill
with a distinct bright border (accent when selected). From
directly above or below (Top view, or a Perspective camera
overhead/underneath) the sprite would project to a sliver, so
it swaps to a plan drawing instead: a shoulders ellipse, the
head as a centred circle, and two feet marks — symmetric
front-to-back (the billboard has no facing), so top and bottom
read the same, with the same outline/solid/border treatment. Figures select,
move, duplicate, group, lock and hide/ghost like other items
(Object mode picking; clicks pass through when locked/ghost), and
persist in scene JSON/autosave. They are scale references, not
solids: no Walkthrough collision, excluded from GLB export, and
never boolean modifiers/targets.

**Selection area** (inspector **Area** section, object / group /
multi-selection / selected faces): **Coverage** is the horizontal
footprint — the union of the up-facing surfaces' projections, so
overlapping or stacked items count shared floor once — beside
total **Surface area** (every face; overlapping solids count both
shells). Readouts follow the unit system (m² Metric, ft²
Imperial). When Mask/Intersection modifiers apply, the
boolean-applied numbers headline as **Coverage (clipped)** — what
Rendered panes draw — with the raw modelled numbers beside them:
selecting a tatame-mat group clipped by a Room Space Intersection
reports the square footage inside the room and the unclipped
total. Modifier volumes mixed into a larger selection are
excluded (selecting one alone measures it); face selections show
face area + footprint, clipped the same way. Pure model in
selection-area.js (exact scanline footprint union).

**Library items** (File menu): reusable objects/groups with
metadata and variants, saved as JSON. **Export Library Item…**
prompts name/category/tags/description/variant name for the
selected object/group (the editor stamps createdAt/updatedAt),
downloads `<name>.json` and saves the item to the browser-local
library. **Add Library Variant…** captures the current subtree
as another named variant (a door Closed / Open Inward / Open
Outward). **Import Library Item(s)…** places an item file — or
a whole pack — in the current view and saves it locally;
**Insert from Library…** searches/filters by name/category/tags
and inserts. It always offers the built-in **Standard Door
(ADA)** — 36in × 80in off-white slab, lever handles, hinge-left
and hinge-right Closed / Slightly Open / Open Inward / Open
Outward variants — marked **Built-in**; built-ins cannot be
deleted and are not stored locally. Your own items can be
deleted, or exported as one pack file (built-ins excluded —
they ship with SED; a local item reusing a built-in id is
shadowed by the built-in in the picker). File format (schemaVersion 1; newer versions are
refused with a clear message):

```json
{ "schema": "sed-library-item", "schemaVersion": 1,
  "metadata": { "id", "name", "category", "tags", "description",
                "createdAt", "updatedAt" },
  "materials": [ ...embedded material definitions... ],
  "defaultVariant": "closed",
  "variants": [ { "id", "name", "nodes": [ ...subtree... ] } ] }
{ "schema": "sed-library-pack", "schemaVersion": 1,
  "items": [ ...items... ] }
```

Variant nodes are ordinary scene subtrees (first node = root,
root transform zeroed). Embedded materials merge into the scene
library on import: exact matches reuse, name collisions import
numbered rather than overwriting. A placed item is a
**transform-only** instance group embedding the whole item (so
variant switching works offline and survives scene export):
move/rotate/scale it, switch **Variant** in the inspector
(existing transform reapplies, one undo), duplicate/delete/
hide/lock it — but its insides cannot be selected (Ctrl-drill
included, Unlock All does not clear this) or edited, and
Union/Cleanup/Cleave/Apply/ungroup/material edits refuse. In the Scene list it is one row by default (subtree hidden, search matches the instance only); right-click **Show Subtree** / **Hide Subtree** per instance, or All Preferences > General > Outliner > **Auto-expand Library Subtrees** (default off; an explicit per-instance choice wins).
To edit an item, open its JSON directly (File > Import…): the
default variant loads as an editable scene and re-export
preserves id/createdAt and the other variants, bumping
updatedAt. Pure model in library-item.js; local storage in
app/library-storage.js.

**Wall In** (Model menu or inspector Actions, single object/group
selected): generates wall/ceiling/floor boxes surrounding the
selection's world axis-aligned bounding box — a rotated reference
walls in its world bbox, so generated boxes are axis-aligned. The
dialog sets a unit-aware thickness, side checkboxes (West/East/
North/South Wall, Ceiling, Floor; North is -Z) with Walls /
Walls + Ceiling / All presets, and placement: **Inside** (default;
boxes inside the reference bounds, thickness eats inward) or
**Outside** (boxes wrap the bounds, interior keeps the reference
size). North/South span the full width, East/West fit between them,
and slabs span the full footprint with walls running between them,
so nothing overlaps. Boxes land in a "<reference> Walls" group
beside the reference, inheriting its default material; one undo
step, selection lands on the group. Oversized inside thickness
refuses with the reason in the dialog.

Group rows in the Scene list carry a muted count badge
("12 objects" — descendant objects at any depth); hovering the
row breaks it down (subgroups, reference planes, direct
children), and a selected group's inspector header repeats the
breakdown under its name.

Duplicate (plain or linked; object, group or reference plane)
lands at the usual small offset when that keeps the copy's
bounding-box centre inside the active pane; otherwise the copy is
shifted to the centre of the current view instead (status notes
"placed in current view"), preserving ortho depth, Top-view
height, or perspective depth. A multi-selection shares one offset
from its combined bounds, so relative layout is kept. Pure model
in duplicate-placement.js.

Instances: **Duplicate Linked** (Edit menu, outliner context menu,
`Alt+D`) clones the selection as instances sharing one mesh — face
materials, default material and Plane/Circle segment counts included —
so editing vertices/edges/faces, extruding, cleaving a face, insetting,
flipping, changing segments or applying a material through any
instance changes all of them. Position, rotation, name, visibility
and mask assignment stay per-instance. The outliner marks instances
with a ⧉ ×N badge (tooltip gives the count) and, by default, nests
every other instance beneath the earliest-created node sharing its
mesh (the display parent; if it is deleted the next-earliest
survivor takes over), collapsible via the parent row's disclosure
triangle, Left/Right keys, or the context menu's Collapse/Expand
Instances. **View > Nest Instances in Outliner** (also All
Preferences > General) turns nesting off; the setting and collapse
state persist with the layout. Nesting is display only — actual
group membership is unchanged, so drag reparent, reorder, eye
inheritance, selection, rename and context actions on a nested row
still operate on its real hierarchy. **Make Single User**
(Edit/outliner menu, enabled when the selection holds an instance)
breaks the link with a deep copy, appearance unchanged; plain
Duplicate is always independent (instances inside a plain-duplicated
group stay instances of each other, not of the originals). Deleting
one instance leaves the others untouched. **Duplicate Linked on a
group** makes a linked group instance (outliner ⛓ ×N badge): copies
share structure as well as meshes, so adding, removing, renaming or
reparenting a part inside one copy propagates to every copy, while
each copy's root name, transform and visibility stay its own.
Make Single User unlinks a copy (structure and meshes); deleting
one of two copies unlinks the survivor. Sharing survives
Export/Import, autosave and undo (nodes carry a `meshId` and each
shared mesh is written once in a top-level `meshes` table; older
scenes with inline meshes, or without a meshId, still import). Operations whose
result would make one instance's geometry diverge from its siblings —
object cleave, Merge & Weld's and Boolean Union's kept object, a
mask-bake target, Apply Transforms — make that node single-user
first and say so in the status/diagnostics, so siblings keep the
original mesh. Plane and Circle land flat on the ground
(XZ, normal up, 2 m across); while untouched they are parametric —
the inspector's segment fields (Plane Width/Depth segments 1–64,
Circle Segments 3–64) regenerate the vertex grid/disc live at the
current size, one undo step per change, so a plane can be split
into cells and its vertices pulled up/down into terrain. Editing
vertices/elements (or otherwise breaking the generated grid) clears
the segment params and it becomes a plain mesh; Dimensions/Scale
resizing keeps it parametric and segment changes preserve the size. Group two
or more items with `Ctrl+G` (Shift-click to select several, in
the viewport or outliner) — including two groups into a nested
parent group, or siblings inside a group into a subgroup (in the
outliner, Shift-click a child of a selected group to drill into it,
then Shift-click its siblings). Groups move/rotate as a unit and
Ungroup (`Ctrl+Shift+G`) dissolves the selected group(s), restoring
children in place with world transforms preserved — ungrouping an
inner group leaves the outer group intact.
Clicking a grouped object in the viewport selects its top-level
group; the outliner can select a child or inner group inside it.
`Ctrl+Click` (`Cmd+Click` on macOS) ignores groups and selects the
first item beneath the pointer itself — the object/reference in
Object mode, the face/edge/vertex in the element modes (Vertex
mode included, even when the grouped object is not active yet) —
however deeply nested. `Ctrl+Shift+Click` adds that item to the
selection (drilling out of a selected group when needed), and
`Ctrl+drag` moves the drilled item without its group; a
`Ctrl+marquee` likewise sweeps items, not groups. Hover previews
the click: plain hover outlines the whole top-level group, holding
Ctrl/Cmd narrows the outline to the drilled item (pressing or
releasing it under a stationary cursor updates the preview live).
The outliner is unaffected.
Drag an outliner row to move it into a group (drop on the
group's middle), between siblings (drop on a row's top/bottom
edge — reorder, or reparent when that row lives elsewhere), or
out to the root (the drop zone under the list, or between root
rows); dragging a row in a multi-selection drags the whole
selection, the insertion indicator shows valid / no-op / invalid
(a group cannot drop into itself or its own descendant), world
transforms are preserved, and Escape cancels. The context
menu's Move to Group submenu (current parent checked, cycle
destinations disabled) and Move to Root are the keyboard
alternative. One undo step either way.
Groups collapse/expand in the outliner via the disclosure triangle
on the group row (or `Left`/`Right` on the focused row; right-click
offers Collapse/Expand Group and Collapse/Expand All Groups) —
children hide in the list only, scene/selection/inspector are
untouched, and the collapsed state persists with the layout by
node id (never in scene JSON). The filter box under the Scene
heading type-to-filters rows by name (case-insensitive substring):
matches stay with their display ancestors and descendants, context
rows dim, a match count and clear (×) button show while filtering,
and `Escape` in the box clears it. Filtering overrides collapse
for display only — the persisted collapsed state is untouched, so
clearing restores the exact previous list — and the query itself is
session-only.
Rename any object/group/reference plane by double-clicking its
outliner row, pressing `F2` with it selected, right-clicking it
(context menu: Rename, Duplicate, Duplicate Linked, Make Single
User when applicable, Delete, Copy Transforms / Paste Transforms
— paste applies the copied position/rotation/scale to the whole
selection as one undo, disabled until something is copied —
Group/Ungroup, Move to Group /
Move to Root, Frame,
Visibility On/Ghost/Off, Collapse/Expand Group + All Groups,
Move Up/Down and Bring to Front/Send
to Back within the parent, Merge & Weld when applicable), or editing
the inspector Name field. Names are labels only — duplicates are
allowed, empty names are refused, and renames are one undo step. **Merge & Weld** (Objects
section, Object mode) joins the selected objects — groups expand to
their objects — into the first one and welds coincident vertices
(within 0.1mm, averaged), so two open shells placed back-to-back with
coincident boundary loops become a single watertight object, and two
solids pressed face-to-face lose their internal coincident faces.
Face materials are preserved; mask assignments retarget to the merged
object where they pointed at merged-away geometry. With one object
selected it welds in place as cleanup. One undo step. **Boolean
Union** (Edit/Model menu, inspector button, Object mode) is the
real boolean: selected objects/groups — groups expand, Ghost/Off
included, reference planes skipped — union sequentially (BSP CSG)
into the first object, which keeps its id/name/default
material/transform/parent. Internal faces where solids overlap or
one contains another are removed and the surface meets along new
intersection edges; disjoint solids become separate shells of the
one result; faces come out triangulated, like a mask bake. Face
materials carry per source face (absorbed objects' inheriting
faces pin their own default). A single joined object holding
several intersecting shells (e.g. three overlapping objects joined
with Merge & Weld) self-cleans the same way; a single shell that
intersects itself is refused — select the original objects or
split it first — as are open (boundary-edge) and non-manifold
meshes, with the reason in the status bar and the scene untouched.
Solids modelled flush but a fraction of a millimetre off exact
coplanar have their near-coincident coordinates snapped together
(within 2mm, across meshes only) before the boolean, so flush
boxes union cleanly instead of exploding into slivers; a split
budget refuses pathological cases rather than hanging.
Status/diagnostics report volume before → after. One undo step.
**Cleanup** (Edit/Model menu, inspector button, Object mode) is
the shape-preserving tidy-up for bake/CSG residue: selected
objects/groups — groups expand, Ghost/Off included, reference
planes skipped — dissolve collinear degree-2 vertices (the
midpoints split edges leave behind) and interior planar
vertices, dissolve coplanar seam edges where both faces share
the same effective material, and remove duplicate/unused
vertices. Instances clean once per shared mesh and propagate to
every sibling (counts are per unique mesh). The result is
validated before it lands — a watertight solid stays watertight,
volume/area/bounds hold — or the mesh is refused unchanged with
the reason; a clean mesh is a no-op with no undo step.
Parametric Plane/Circle grids are skipped, since their segment
vertices are deliberate. Status/diagnostics report the counts
removed. One undo step. Merged faces may be concave n-gons;
rendering, picking and CSG ear-clip them, so a notch is never
filled by a fan across it (v1.40.1).

Masks: select an object or group and set **Mask for** in the inspector
to another object or group. A group mask's volume is the union of its
descendant objects (nested groups included; the assignment lives on
the group, so adding/removing children updates the volume live, and
a descendant with its own assignment is a separate modifier). The mask is a non-destructive render modifier: in
panes set to Rendered, the target is drawn as target-minus-mask-volume
(real BSP CSG recomputed from the live transforms — e.g. a sphere
centred in a cube, wider than the cube, leaves only the cube's corners
with the spherical cavity visible), and the mask object itself is not
drawn or pickable there. In Solids/Wireframe panes both objects show
normally so the mask can be positioned: the mask ghosts translucent
magenta in Solids (visible through its target; clicking the ghost
selects it) and draws magenta edges in Wireframe. A group target cuts
every object in the group; several masks can target the same
object/group; moving/rotating/editing either side updates the cut
immediately. Setting Mask for back to None restores normal rendering.
Deleting a target (or ungrouping a target group) clears masks pointing
at it; deleting a mask restores its target. **Bake Mask** (inspector,
when a mask is selected) makes the cut permanent: the target's mesh is
replaced in place by the CSG result — triangulated, vertices welded —
and the mask is removed; **Bake All Masks** on a masked object/group
applies every mask on it at once. A target (or mask) joined from
overlapping shells is split back into its shells and self-unioned
before subtracting, so internal faces resolve instead of the cut
being misread as no-intersection. A mask that doesn't intersect its
target is simply removed; one that swallows the target removes both.
Baking is one undo step. Mask assignments are
undoable and saved in Export/Import JSON. The outliner labels masks as
"Sphere 1 — mask → Cube". Note a mask completely inside its target
leaves the outer surface intact (the cavity is enclosed); the mask
must reach a surface to open it. A mask that is itself masked renders
cut by its own mask; mutual masks cut each other.

Intersections (the anti-mask): select an object or group and set
**Intersection for** in the inspector to another object or group.
A group Intersection volume keeps the part of the target inside
*any* descendant object (their union — unlike separate Intersection
volumes, which narrow).
In Rendered panes only the part of the target *inside* the
Intersection volume is drawn (boolean intersection, live from the
transforms); the volume itself is not drawn or pickable there, and
ghosts translucent mint in Solids / mint edges in Wireframe for
positioning. Several Intersection volumes narrow the result
(target ∩ A ∩ B), and masks and Intersections compose as
(target ∩ I…) − M…. An object is a mask or an Intersection volume,
never both — setting one clears the other. **Bake Intersection** /
**Bake All Intersections** (inspector, Model menu) make it
permanent like Bake Mask: a volume that already contains the whole
target is simply removed; one that misses it entirely removes
both. Assignments are undoable, saved in Export/Import JSON, and
labelled in the outliner as "Box 1 — Intersection → Cube".
Walkthrough collision and GLB export treat Intersections like
masks: the volume does not collide/export as a boolean, the target
collides/exports raw — Bake first for the boolean result.
Cleaving an Intersection volume (or its target) clears the
assignment, since both halves applying would keep only the cleave
plane (cleaving a volume object inside a modifier group is fine —
the halves stay in the group and its union volume is unchanged).
A modifier cannot target its own descendant. Ungrouping a mask
group transfers the assignment to its direct children; an
Intersection group's transfers only to a single child (several
children would narrow instead of keeping the union), otherwise it
dissolves with the group. Baking a group modifier removes the
whole group; duplicating one retargets to the copied target when
the target is copied too.

Reference image planes: **Add Reference Image…** (Objects section)
loads a JPEG/PNG as a flat plane in the scene, facing the active
pane's view, fitted to 90% of its visible height and centered on
the view — it pans and zooms with
the environment in every pane. Several planes can coexist (front +
side + top blueprint setup). Select one (Object mode; Vertex/Edge/
Face clicks pass through it) to drag it with grid snapping, or edit
it in the inspector: replace image, width in metres (height follows
the aspect ratio), opacity, depth (behind model / normal 3D
occlusion / in front for tracing), side (front only / both), show in
Perspective, flip horizontal/vertical, locked, visibility, and
align-to-view buttons. Eye (On/Ghost/Off) and lock toggles sit on its Scene-list
row; a locked plane ignores viewport clicks (unlock it in the list). Planes group, duplicate and delete like objects, are
saved in Export/Import JSON (image embedded, downscaled to at most
2048px), and old scenes with per-view reference images import as
planes facing their views.

Undo/redo: `Ctrl+Z` / `Ctrl+Shift+Z` (or `Ctrl+Y`). Scenes live in a
multi-scene library in IndexedDB (File > **Scenes…**: open, new,
duplicate, rename, delete, export; name/updated/size listed, storage
usage shown; the current scene name sits in the header). Switching,
New Scene and Import all save the current scene first, and Import
creates a new named scene instead of overwriting — so a main scene
and object files can be edited side by side. Undo history never
crosses scenes. The pre-v1.81 single `localStorage` autosave migrates
on first run into a scene named “Restored scene”, verified in
IndexedDB before the old slot is removed; any failure leaves the old
autosave untouched. Where IndexedDB is unavailable the library falls
back to `localStorage` (same UI, ~5 MB quota). When the scene is empty (everything deleted, or an empty
scene imported — empty groups don't count as content), Perspective
panes show a faint centred starter prompt — Add Box (B), Import,
Reference Image — which disappears as soon as any object or
reference plane exists; ortho panes stay clean grid. File > Export/Import saves/loads the whole scene (`sed-scene.json`; scene
files exported before the rename import unchanged; serialized
coordinates round to 6 decimal places, with a per-mesh guard that
keeps sub-micron sliver geometry unrounded rather than collapsing
it). The open scene
also autosaves into its library record after every change (debounced,
and flushed when the tab hides/closes), so a refresh restores it;
selection, mode and undo history are not persisted. A corrupt
hierarchy in an autosave or imported scene (missing group children,
orphan nodes, duplicate claims, cycles) is repaired on load —
missing references dropped, orphans recovered to the roots,
repair-emptied groups removed — with the repair noted in the
status bar and diagnostics, and the repaired scene written back
to its library record; serialization repairs in place first, so a corrupt
hierarchy is never persisted. If storage is
full (large embedded reference images), the status bar says so once
and editing continues unsaved until a save succeeds again.

### Interface controls

No OS-styled native form controls are visible anywhere in the UI.
Every button, checkbox, drop-down, number field, slider and file
picker is a custom element from `src/components/controls/`
(`<sed-button>`, `<sed-checkbox>`, `<sed-select>` + `<sed-option>`,
`<sed-input>`, `<sed-slider>`, `<sed-file-button>`, and
`<sed-tooltip>` for icon-button tooltips in place of native `title`), each with shadow
DOM so its look comes from the theme, not the operating system. The
one native piece that remains is the OS file dialog itself, opened
by `<sed-file-button>` through a hidden file input — there is no web
API to replace that dialog.

The controls follow native conventions: `value` / `checked` /
`disabled` properties and attributes, `input` / `change` / `click`
events (bubbling, with a `detail` payload), `focus()` / `blur()`,
full keyboard support (arrows/Home/End/Enter/Escape/type-ahead in
drop-downs, steppers and ArrowUp/Down in number fields, arrows on
sliders), ARIA roles/states, and a visible focus ring. They are
form-associated via `ElementInternals` where supported, so they
behave correctly inside a `<form>` and with `<label>`; SED itself
has no form submission, so that is for correctness rather than need.

Theming lives in one place: the `--sed-*` custom properties in
`css/style.css` (`:root` — `--sed-bg`, `--sed-panel`,
`--sed-surface`, `--sed-border`, `--sed-text`, `--sed-muted`,
`--sed-accent`, `--sed-accent-ink`, `--sed-danger`, `--sed-radius`,
plus per-instance knobs like `--sed-button-padding` and
`--sed-select-min-width`). The controls consume those tokens through
their shadow trees, so a future skin (say, a late-1990s editor look)
is a token swap in that one block, not a control rewrite.

For automated tests, `window.__sed` (alias `window.__modeler`) exposes `{ store, panes,
layout, rig, view, controller, activatePane, setPaneView,
setPaneRenderMode }` (`rig` / `view` / `controller` are the active
pane's). It is a test/console handle, not part of the UI.

## Development

Work happens through pull requests, gated by tests:

1. Branch from `main`, make the change, run the tests (below).
2. Open a PR. The `test` workflow
   (`.github/workflows/test.yml`) runs the full unit suite; branch
   protection requires that check to pass before merging, so a red
   suite blocks the merge. No direct pushes to `main`.
3. Merging to `main` deploys to GitHub Pages
   (https://musejjdsa.github.io/sed/) via
   `.github/workflows/pages.yml`, which runs the same test job first
   and only deploys if it passes. Only the app (`index.html`, `css/`,
   `src/`) is published.

Versioning: `src/version.js` is the single source of truth; the
version link at the bottom of the sidebar points at
`https://github.com/musejjdsa/sed/releases/tag/vX.Y.Z`. To cut a
release, bump `VERSION` in `src/version.js` and `"version"` in
`package.json` together (a unit test fails if they drift), merge via
PR, then tag `vX.Y.Z` and create the GitHub release for that tag.

## Try-It bundle

```powershell
npm run bundle  # -> dist/sed-single.html
```

Inlines `index.html`, `css/style.css` and every module reachable from
`src/main.js` into one HTML file for the Try-It Space, so it runs
identical code to the GitHub Pages build — no parallel
reimplementation. Three.js still loads from the pinned CDN via the
import map. `dist/` is gitignored; regenerate after any source change.

## Tests

```powershell
npm test        # same as: node --test
```

Node 22+; there are no dependencies to install.

Covers the pure model layer (box/sphere/cylinder topology, watertightness
and volumes, snap math, split watertightness and vertex counts, extrude
volume/face counts, matrix round-trips, group/ungroup world-transform
preservation, duplicate/delete, serialization round-trip), mask CSG
(cube-minus-sphere volume and cavity, protruding/disjoint/containing/
multiple masks, mask assignment clearing and remapping, baking masks
into targets with welded watertight results), the pure
layout math (separator drag clamps, double-click reset semantics,
minimum pane sizes, stored-layout normalization), render-mode
defaults/normalization (including layouts saved before render modes
existed) and the version sync between `src/version.js` and
`package.json`.

## Known limitations

- Inspector position/rotation are local to the parent group.
- Reference image alignment is screen-space (scale/offset sliders), not
  calibrated to world units; it does not track pan/zoom.
- No vertex delete. No UV unwrap editor: textures use world-space
  planar projection with a per-face offset/scale/rotation (above).
- Mask CSG recomputes on every change in Rendered panes (cached on the
  exact world geometry); a sphere mask takes tens of milliseconds, so
  dragging with several high-segment masks can feel steppy in Rendered
  panes. Coplanar/tangent mask surfaces can produce small artefacts.
  The cut result keeps the target's clipped edges but no rim outline
  where the mask surface meets the target.
- Camera positions are not persisted (only the layout is); panes frame
  the whole scene on load. Reference images are not persisted either.
