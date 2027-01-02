# SED — Basic-minimum feature to-do list

Surveyed with Sampson 2026-12-24. Ordered roughly by priority. Nothing here is
approved to build until Sampson explicitly asks for that item.

## Copy / Paste Transforms — done in v1.84.0
- ~~Outliner right-click **Copy Transforms** / **Paste
  Transforms**: copy one item's local position/rotation/scale,
  paste onto the selection (object/group/reference/figure/
  library instance) as one undo. Paste disabled with an empty
  clipboard; locked rows can be copied from but not pasted
  onto. Scale pastes only onto library instances (ordinary
  scale is baked; skipped scale is reported). Status +
  diagnostics on both.~~

## Zoom range — done in v1.83.1
- ~~Ortho frustum 0.02m–5000m, perspective radius 0.05m–5000m (was
  0.5–200m / 1.5–120m); smooth wheel zoom to cursor with deltaMode
  normalization; adaptive near/far planes; frame minimums match.~~

## Linked groups — done in v1.83.0
- ~~Duplicate Linked on a group creates a linked group instance:
  copies share linkedGroupId + per-node linkKeys, so structural
  edits (add/remove/rename/reparent/reorder inside one copy)
  propagate to all copies, on top of mesh/material sharing.
  Root name/transform/visibility per-copy; internal names kept
  on duplicate. Make Single User unlinks a copy; deleting one
  of two copies unlinks the survivor; plain Duplicate stays
  independent. Outliner ⛓ ×N badge. Sync on every store
  mutation via subtree signatures (scene-model.js
  syncLinkedGroups); tests in tests/linked-groups.test.js.~~

## Serializer mesh dedupe — done in v1.82.0
- ~~Shared meshes written once in a top-level `meshes` table keyed
  by meshId; object nodes carry only the reference (all-null
  per-face arrays omitted too). Import reconstructs shared
  references; pre-1.82 inline-mesh files still import. Fuji rack
  scene 748,505 → 373,533 bytes.~~

## Multi-scene library (IndexedDB) — done in v1.81.0
- ~~Named scenes in IndexedDB (localStorage fallback), File >
  Scenes… dialog (open/new/duplicate/rename/delete/export,
  name/updated/size, storage usage), current scene name in the
  header, autosave per scene (debounced), switch/new/import save
  the current scene first, Import creates a new named scene.
  Legacy single localStorage autosave migrates on first run to
  “Restored scene”, read-back verified before the old key is
  removed; corrupt/failed migration keeps the old autosave.
  Corrupt-hierarchy repair preserved on open. Pure
  app/scene-library.js (injected adapter); tests in
  tests/scene-library.test.js.~~

## 1. Image textures (JED/JKEdit style) — done in v1.76.0
- ~~Material carries an image texture + default tile size (embedded in
  scene JSON as a data URL, capped 2048px like reference planes); no
  material-level offset/scale/rotation.~~
- ~~Per-face texture transform (`mesh.faceTextures`): offset, scale,
  rotation, edited in Inspector > Texture.~~
- ~~UVs by world-space planar projection; coplanar/neighbouring faces
  stay aligned (brick/panel lines continue).~~
- ~~Copy/paste texture (Edit menu, Ctrl+Shift+C/V), mode-aware: Object
  mode whole object, Face mode selected face, Edge/Vertex adjacent
  faces, across objects.~~
- ~~Solids/Rendered textured, Wireframe outline; GLB embeds image +
  TEXCOORD_0; library items carry textures; instances propagate;
  import accepts data:image only.~~
- No full UV unwrap editor planned; face-transform model like JED/JKEdit.

## Built-in Standard Door (ADA) — done in v1.80.0
- ~~Door is a default library item out of the box: generated in
  code (src/model/builtin-library.js, ~7 KB) rather than
  embedding its ~780 KB JSON; always in Insert from Library,
  marked Built-in, cannot be deleted, not stored locally.
  Export Pack covers user items only; a local item with the
  built-in id is shadowed in the picker.~~

## Library subtree hidden by default — done in v1.79.0
- ~~Placed library instance is one outliner row (shadow-DOM-like):
  no chevron/internal rows, search matches instance only.
  Right-click Show/Hide Subtree per instance (explicit
  showLibrarySubtree in scene JSON); All Preferences >
  General > Outliner Auto-expand Library Subtrees (default
  off) applies where no explicit flag.~~

## Bump / relief presets — done in v1.77.0
- ~~Optional material bump: preset dropdown (None, Orange Peel, Fine
  Grain, Coarse Grain, Brushed, Canvas / Woven, Leather, Concrete,
  Diamond Plate; Custom present but disabled), strength + scale
  sliders. Procedural tileable heightfields, no stored image.~~
- ~~Rendered panes shade it over the world-space planar UVs (works
  untextured; per-face transform applies); Solids/Wireframe
  unchanged. GLB converts to a normal map (KHR_texture_transform
  for scale); library items carry it.~~
- Custom bump image still open (option disabled until then).

## Persistent file inputs — done in v1.78.2
- ~~Library import still silent live in v1.78.1: menu-bar
  render() rebuilt the file inputs via innerHTML on store
  changes, detaching the input awaiting the picker's change
  event. Nav + scene/reference/library inputs are now created
  once (ensureChrome); render() rewrites only the nav,
  listeners attach once, activate() clicks the persistent
  input and logs 'picker opened' before 'selected'.~~

## Library import fix + file diagnostics — done in v1.78.1
- ~~Import Library Item(s) silently did nothing: its file-input
  change listener was nested in the Add Reference branch of
  menu-bar activate(), so the clicked input had no listener.
  Listener now wired in wire() like scene import/reference.~~
- ~~Every file input (library import, scene import, reference
  add/replace, material texture) reports selected / reading /
  read-or-loaded / parsed / placed-or-applied / failed /
  cancelled to status + diagnostics, so no stage fails
  silently.~~

## Add primitives in current view — done in v1.78.0
- ~~Add Box/Sphere/Cylinder/Plane/Circle land within the active
  pane's current view: first add centred, successive adds step
  sideways along the view's right (alternating, step shrunk to
  keep the whole 2m primitive in frame when narrow) instead of
  stacking. Grounded (solids centre y = 1, Plane/Circle y = 0)
  when the ground is in frame, lifted just enough to fit whole
  near the frame edge; a view away from the ground centres the
  primitive on the view. Ortho depth preserved from the view
  centre, Top view grounds at centre x/z, Perspective at the
  orbit target's x/z (frustum-checked, centred fallback).
  Pure model/add-placement.js; tests in
  tests/add-placement.test.js.~~

## 2. Apply Transforms — done in v1.33.0
- ~~Apply Rotation: bake node rotation into vertices, reset rotation to 0.~~
- ~~Apply All: rotation + position (scale already baked by inspector/gizmo).~~
- ~~Apply Position separate (bakes position, origin to parent origin).~~
- ~~Groups/descendants + reference planes, world appearance identical,
  one undo, diagnostics, no-op adds no history.~~

## 3. Normals tooling — done in v1.33.0
- ~~Flip Faces (selected faces/objects, Shift+N), Recalculate Outside
  (N; consistent winding per component, signed-volume orientation,
  open components best-effort + reported), per-face flip.~~
- Normals visualization already exists (View > Normals).

## Instances — done in v1.35.0
- ~~Duplicate Linked (Edit menu + outliner context menu, Alt+D): clones
  sharing mesh + face materials + default material + segment params;
  transform/name/visibility per instance; edits propagate to all.~~
- ~~Make Single User breaks the link (deep copy). Outliner badge
  (⧉ ×N) + tooltip count. Export/import/autosave/undo preserve
  sharing identity (meshId); legacy scenes migrate to unique meshes.~~
- ~~Divergent operations make the affected node single-user first,
  reported in status/diagnostics: object cleave, Merge & Weld and
  Boolean Union kept object, mask-bake target, Apply Transforms.
  Face cleave/extrude/
  inset/flip/segments propagate like any other edit.~~

## 4. Export / import interchange
- ~~Export glTF so models can leave SED.~~ GLB (binary glTF 2.0)
  export done in v1.47.0: File > Export GLB, hierarchy/names/
  transforms preserved, instances share one mesh, per-face
  materials as primitives with PBR factors, ear-clipped
  triangulation with flat normals, Y-up metres. Visible (On)
  raw objects only — Ghost/Off and reference planes excluded,
  masks export uncut (Bake Mask first for a cut result).
- Export OBJ (universal fallback) still open.
- Consider OBJ/glTF import.

## 5. Cleanup — done in v1.40.0
- ~~Cleanup (Edit/Model menu + inspector, Object mode): selected
  objects/groups (groups expand, Ghost/Off included, references
  skipped; instances clean once per shared mesh and propagate)
  dissolve collinear degree-2 and interior planar vertices,
  dissolve coplanar same-material seams, and remove
  duplicate/unused vertices — shape/volume/watertight preserved
  (validated, else refused unchanged), one undo, status counts +
  diagnostics, no-op adds no history. Parametric Plane/Circle
  grids are skipped (segment vertices are deliberate).~~
- ~~Vertex Delete dissolves when safe (collinear, planar-interior,
  duplicate, unused, T-junction via its coplanar seam) and
  refuses real corners whose removal would change the shape.~~

## 6. Everyday editing basics
- ~~Rename objects/groups in the outliner.~~ Done in v1.32.0 (double-click / F2 / right-click context menu, inspector Name field).
- Measure tool (distance between points/vertices, unit-aware readout).
- Mirror and Array.
- Bridge between two edge loops.
- Bevel.
- ~~Pivot/origin editing.~~ Done in v1.36.0 (custom pivot: drag marker
  with grid/vertex/Shift-alignment snap, numeric XYZ, set-to-centroid /
  reset; Rotate + Scale gizmos and inspector Rotation Δ act about it,
  Move unchanged; Set Origin to Pivot re-origins appearance-identical,
  instances made single-user first; pivot persists with the layout,
  not in scene JSON).

## Known limitations to revisit
- Phone-width layout overflow.
- Try-It Space Three.js loader deviation (classic r186 vs pinned 0.170.0);
  inlining pinned Three.js offered, pending Sampson's word.
- Light theme menu item present but disabled per Sampson.

## Reference crop + number scrub — done in v1.37.0
- ~~Reference image crop: inspector preview rectangle (drag move /
  corner resize + L/T/R/B % fields), plane renders the cropped
  region in place; Reset Crop only while a crop is pending; Apply
  Crop bakes via canvas (outside pixels dropped), width/aspect/
  offset adjusted so world appearance is unchanged, crop cleared
  (uncropped), one undo, diagnostics. Flips honoured; pending crop
  persists in export/autosave.~~
- ~~Number inputs: hover wheel (page scroll prevented, burst commits
  once), click-drag scrub (Escape cancels, release commits once),
  ArrowUp/Down step — metre fields 1m, Shift 10m; other fields
  step / Shift 10x.~~

## Outliner collapse — done in v1.37.1
- ~~Collapse/expand groups in the Scene list: disclosure triangle on
  group rows, Left/Right tree keys on the focused row, context-menu
  Collapse/Expand Group + Collapse/Expand All Groups, aria-expanded.
  Children hide in the list only (scene/selection/inspector
  untouched; rename inside a collapsed group expands ancestors);
  state persists with the layout by node id, not in scene JSON.~~

## Cleave Alt edge-intersection snap — done in v1.38.0
- ~~Hold Alt during face two-point cleave hover/placement and object
  cleave endpoint drag (ortho panes) to snap to the nearest projected
  intersection of two visible edges within 16px, overriding
  vertex/midpoint/Shift-alignment/grid while held; magenta marker,
  `Snap edge intersection` status. Occlusion-consistent (Solids/
  Rendered both edges directly visible at the crossing, Wireframe
  through); shared-vertex meetings excluded (vertex snap); parallel/
  collinear never snap; Alt press/release re-snaps live; Alt+left
  cleaves instead of panning while armed.~~

## Boolean Union — done in v1.39.0
- ~~Union selected objects/groups (Edit/Model menu + inspector
  button, Object mode) into the first object via sequential BSP
  CSG: internal faces removed, intersection edges added, disjoint
  solids stay as separate shells, contained solids absorbed,
  face materials preserved per source face, instances made
  single-user first, masks retarget/clear like Merge & Weld, one
  undo, volume before/after in status/diagnostics.~~
- ~~Single joined object with intersecting shells (Merge & Weld
  of overlapping objects) self-cleans by unioning its shells;
  open / non-manifold / self-intersecting-single-shell sources
  refused with the reason, scene untouched.~~

## Bake Mask joined-shell fix — done in v1.39.1
- ~~Baking a mask into a target joined from overlapping shells
  (Merge & Weld) misread the cut as no-intersection — signed
  volume double-counts shell overlaps and the CSG result measured
  larger. Bake now splits target/mask back into closed shells
  (components through manifold edges; four-face shared edges do
  not connect) and self-unions them before subtracting, measuring
  against the cleaned volume; untouched targets keep their exact
  mesh. Regression fixture in tests/fixtures/.~~

## Outliner drag into/out of groups — done in v1.41.0
- ~~Drag an outliner row into a group (drop on its middle),
  between siblings (row top/bottom edge: reorder or reparent),
  or out to the root (drop zone under the list / between root
  rows); multi-selection drags together, insertion indicator
  valid/no-op/invalid, own-descendant drops refused, world
  transforms preserved, Escape cancels, touch pointer events.
  Context-menu Move to Group submenu + Move to Root as the
  keyboard alternative. One undo, diagnostics.~~

## Align / Center in View — done in v1.42.0
- ~~Edit/Model > Align: active (last-selected) node moves to the
  other selected nodes'/group's combined world bbox in the active
  ortho view — Center in View plus screen-edge Left/Center/Right
  and Bottom/Center/Top per view axis; depth untouched,
  references never move, parent-adjusted, one undo, diagnostics,
  perspective/<2/element/locked refusals with reasons. Selection
  now tracks the active (last-touched) node explicitly.~~

## Perspective Camera in Ortho Views — done in v1.43.0
- ~~Optional setting (View menu checkbox + All Preferences >
  General, persisted with the layout, off by default): ortho
  panes draw every Perspective pane's camera — oriented position
  marker, `Perspective · Pane N` label, frustum cone (near +
  target-plane rectangles, faint fill) to the orbit target,
  centre view direction with cone + target diamond, depth-test
  off, distinct blue-family colour per pane. Orbit/pan/zoom/
  frame/resize update the ortho overlays live; never drawn in a
  Perspective pane itself.~~

## Duplicate naming — done in v1.43.1
- ~~Duplicate and Duplicate Linked append the first free numbered
  suffix — `Box (1)`, `Box (2)`, … — instead of ` copy` /
  ` instance`; duplicating `Box (1)` continues the series, group
  descendants number against all scene names as they are copied,
  and material duplicates follow the same rule. Manual rename
  collisions remain allowed.~~

## Distribute — done in v1.44.0
- ~~Edit/Model > Align > Distribute Horizontally / Vertically:
  3+ selected items in the active ortho view, bbox centres
  evenly spaced along the screen axis (centre-to-centre, not
  equal gaps), outermost items unmoved, other axis + depth
  untouched, groups/reference planes included, parent-adjusted,
  one undo, diagnostics, perspective/<3/element/ancestor/locked
  refusals with reasons.~~

## Edge align semantics — done in v1.44.1
- ~~Align Left/Right/Bottom/Top move almost every selected item
  to the extreme item's screen edge in the active ortho view;
  the extreme item(s) stay. Center in View / Center
  Horizontally / Vertically keep the active-moves-to-references
  semantics. 2+ items, groups/reference planes, parent-adjusted,
  one undo, diagnostics, perspective/<2/element/ancestor/locked
  refusals with reasons.~~

## Nest instances in outliner — done in v1.45.0
- ~~Optional setting (View menu + All Preferences > General, on by
  default, persisted with the layout): instances nest beneath the
  earliest-created node sharing their meshId in the Scene list,
  collapsible like groups (disclosure, Left/Right, context-menu
  Collapse/Expand Instances + All; collapse state persists).
  Display only — actual hierarchy unchanged, so drag reparent,
  reorder, eye, selection, rename and context actions keep
  operating on real group membership; instances in different
  groups gather under the parent, and a parent inside a collapsed
  group hides the whole display subtree.~~

## Isolate Selection — done in v1.46.0
- ~~View > Isolate Selection (`Alt+I`, checkbox) hides everything
  except the selected object(s) / group descendants / element
  owners in every pane's rendering and viewport picking, frames
  the selection in the active pane (other panes keep cameras),
  and shows a banner with Exit Isolation. Exit (`Alt+I`, banner,
  or Escape after drag/tool cancels) restores every pane camera
  and the layout exactly from the pre-isolation snapshot.~~
- ~~Set fixed at entry; View > Re-isolate Selection replaces it
  keeping the original snapshot. Editing works while isolated;
  nodes created then join the set. Isolated items display On
  regardless of stored Ghost/Off (never mutated); external masks
  do not cut an isolated target. Editor state only — never scene
  JSON/autosave/layout; New/Import end it.~~

## GLB export — done in v1.47.0
- ~~File > Export GLB writes binary glTF 2.0 (`sed-scene.glb`)
  from a pure exporter (`src/model/gltf-export.js`, no DOM/Three):
  hierarchy/groups/names/local transforms (quaternion rotation),
  instances share one mesh, per-face materials as primitives,
  PBR colour (sRGB hex -> linear)/roughness/metalness/opacity
  (alphaMode BLEND under 1)/emissive, ear-clipped triangulation,
  computed flat normals, Y-up metres with no axis conversion.~~
- ~~Visible raw objects only: Ghost/Off (incl. under Ghost/Off
  groups) excluded with emptied groups pruned, reference planes
  always excluded, masks and targets export uncut. Status +
  diagnostics report counts and exclusions.~~

## UX queue — approved 2026-12-26, one at a time

Sampson approved all eight UI/UX suggestions, one at a time with
regression tests as needed. Order: command palette first, then
the rest in the order proposed.

- ~~1. Command palette (`Ctrl+K` / `Cmd+K`, View menu): search
  every menu command (substring + fuzzy over label/menu
  path/shortcut), Up/Down/Enter/Escape, disabled commands
  greyed with the reason they need, recent commands first on an
  empty query (persisted with the layout).~~ Done in v1.48.0.
- ~~2. Contextual tool options bar (settings for the active
  tool/mode under the top menu).~~ Done in v1.49.0: slim bar
  under the header — armed cleave/inset state, gizmo snap hint +
  pivot toggle, per-mode actions (Face extrude/inset distances
  moved from the sidebar), selection summary, grid
  show/snap/cell/settings moved from the top toolbar. Pure model
  in tool-options-model.js, regression tests in
  tests/tool-options.test.js.
- ~~3. Radial/pie menu for mode + gizmo switching.~~ Done in
  v1.50.0: Alt+Q at the cursor (View menu centred), modes top
  half / gizmos bottom half, flick + release Alt or click,
  Esc/outside cancels. Pure model in pie-menu-model.js,
  regression tests in tests/pie-menu.test.js.
- ~~4. Inspector grouping with collapsible sections.~~ Done in
  v1.51.0: Transform/Dimensions/Material/Visibility/Segments/
  Reference/Mask/Actions/Pivot sections (only those the
  selection has), Mask + Pivot collapsed by default, fold state
  persisted with the layout. Pure model in
  inspector-sections-model.js, regression tests in
  tests/inspector-sections.test.js.
- ~~5. Hover pre-highlight + cursor affordances in every mode.~~
  Done in v1.52.0: object/reference hover redraws edges/border
  pale (brightened when selected) like element hover; pure
  cursor model in cursor.js (crosshair cleave/marquee, ew-resize
  inset, grab hover/pivot/arrow/gizmo/Space, nwse-resize Scale
  handles, grabbing drags), tests in tests/cursor.test.js.
- ~~6. Status-bar contextual tool hints.~~ Done in v1.53.0:
  persistent one-line hint at the right of the status bar
  (current tool + main modifier; armed cleave/inset > gizmo >
  mode, isolation appends Alt+I exit), transient messages keep
  the left. Pure model in status-hint-model.js, tests in
  tests/status-hint.test.js.
- ~~7. Outliner filter/search box.~~ Done in v1.54.0: type-to-
  filter by name substring (case-insensitive) under the Scene
  heading; matches + display ancestors + descendants of matches
  stay (context rows dim), match count + clear (×) while
  filtering, Escape clears, collapse overridden for display
  only (persisted state untouched, disclosures disabled).
  Pure model in outliner-state.js, tests in
  tests/outliner-filter.test.js.
- ~~8. Empty-scene starter prompt in the perspective pane.~~
  Done in v1.55.0: faint centred prompt (Add Box (B) / Import /
  Reference Image, dispatching the existing menu commands) in
  Perspective panes while the scene has no objects/reference
  planes (empty groups don't count); disappears with the first
  content, ortho panes never prompt. Pure model in
  empty-state-model.js, tests in tests/empty-state.test.js.
  UX queue complete (8/8).

## Walkthrough mode — done in v1.56.0
- ~~Play button (top bar) / View > Walkthrough (`Alt+W`; `W`
  alone is the Move gizmo): the Perspective pane goes
  full-overlay, pointer-lock mouse look (drag-look fallback),
  eye height 1.7m, WASD/arrows move, Space jump, Shift sprint,
  `F` fly toggle (Space/C up/down, ignores gravity/collision),
  HUD crosshair + hint + Exit. Spawn at the perspective
  camera's target on its support, facing its look direction,
  moved clear of geometry. Esc / Alt+W / Exit / pointer-lock
  loss restores every pane camera and the layout exactly
  (shared snapshot with isolation).~~
- ~~Pure physics in `src/model/walkthrough.js`: capsule
  (r = 0.35m, h = 1.8m) vs triangulated world faces of
  effectively-On objects (isolation-aware; Ghost/Off,
  reference planes and mask objects excluded, mask targets
  raw), horizontal push-out, 0.45m step-up, support snap/land,
  ceiling clamp, y = 0 ground plane solid. Tests in
  `tests/walkthrough.test.js` (gravity/land, wall block/slide,
  step vs block, jump/ceiling, sprint/diagonal, fly, spawn,
  collect rules, menu/wiring).~~

## Edge-line alignment + gizmo visibility + modifier scheme — done in v1.57.0
- ~~Shift during any move drag (Move gizmo axis/plane/centre,
  object drag, element drag) alignment-snaps: vertex-coordinate
  alignment and NEW edge-line alignment (dragged edge's line in
  the pane projection clicks collinear with a visible edge's
  line — near-parallel within 6°, segments overlapping along
  the line, 18px threshold, correction constrained to the drag
  subspace; Wireframe through, Solids/Rendered visible-only)
  compete on screen correction, nearer wins, ties to vertex.
  Cyan guides (both segments for a line snap), status names
  the source, Shift press/release mid-drag re-snaps live.
  Pure solver in drag-snap.js, candidates in scene-model.js,
  tests in tests/edge-alignment.test.js.~~
- ~~Gizmo visible in a pane exactly when the selected object
  is: hidden for Ghost/Off/isolated-out selections and when no
  part of the selection is in view; centroid off-screen/behind
  with part visible clamps the drawn centre into the pane
  (drag math keeps the true centroid); a handle behind the
  camera drops alone; depth-test off + frustumCulled off.~~
- ~~Modifier scheme standardized + documented (README
  "Snap modifiers"): no modifier = grid, Shift = alignment
  (fine where alignment has no meaning: Rotate 1°, Scale
  0.01, face arrow hundredth-cell), Alt = cleave
  edge-intersection only (elsewhere Alt+left is navigation).
  Status hints teach it.~~

## Walkthrough player scale — done in v1.58.0
- ~~All Preferences > Walkthrough (dedicated section): player
  scale presets (1/100, 1/20, 1/10, 1/4, 1/2, 1x, 2x, 5x, 10x)
  plus numeric scale, readout (eye/height/step/speed).
  Persisted with the layout; junk defaults to 1, clamped
  0.001–100. HUD readout (`Player 1/10 (eye 0.17m)`) with −/+
  and `[` / `]` preset stepping while walking; rescaling
  mid-walk keeps feet planted. Eye height, capsule, step-up,
  speeds, gravity and jump all scale proportionally in the
  pure model (`walkDimensions`), spawn fits the scaled
  capsule, camera near plane scales. Tests in
  `tests/walkthrough.test.js`.~~

## Gizmo tips fitted in pane — done in v1.59.0
- ~~The centre clamp (56px) let axis arrow tips (~88px out,
  green Y especially) spill off-pane when zoomed in near an
  edge. Pure `fitGizmoToViewport` (gizmo.js) shifts the drawn
  centre the minimum amount that keeps every handle point —
  tips included, padding covers the cone — inside the pane,
  and shrinks the gizmo only when a pane is too small for its
  full screen-constant size. Screen-space, so ortho and
  perspective/zoom behave alike; drag math keeps the true
  centroid, picking follows the drawn handles. Tests in
  tests/gizmo.test.js.~~

## Imperial units — done in v1.60.0
- ~~All Preferences > General > Units: Metric / Imperial,
  persisted with the layout, switchable while designing.
  Facade only — scene JSON/autosave/GLB stay metres, switching
  never changes the model. Metric: bare metres, plain number =
  metres. Imperial: ft/in display with fractions to 1/32"
  (`5' 9 1/2"`), plain number = feet. Explicit suffixes
  (m/cm/mm/ft/in, ft+in combos) parse identically in both.~~
- ~~Applied across inspector position/dimensions/pivot,
  reference width/height, grid cell (options bar + settings
  form/popover), tool-options extrude/inset, status readouts
  (drag deltas/positions, extrude/inset/face-arrow, union
  volume ft³), Walkthrough HUD + preferences eye/height/step/
  speed. Length-field arrow/wheel/scrub increments follow the
  system (1m/1ft, 0.1m/1in, 0.01m/1/16in). Pure model in
  units.js; tests in tests/units.test.js (round-trip within
  1/64", fractions, plain-number interpretation).~~

## Walkthrough custom player height — done in v1.61.0
- ~~All Preferences > Walkthrough gains a Player height length
  field (unit-system aware: metres, or ft/in in Imperial, plain
  numbers per the system, suffixes win) plus Reset to Default.
  Height and scale are one player: custom height sets the
  effective scale (height ÷ 1.8m), presets/numeric scale update
  the height readout, reset returns to the standard 1.8m
  player (eye 1.7m, scale 1). Persists with the layout via the
  scale; HUD label names the height (`Player 1/10 · height
  0.18m (eye 0.17m)`). Pure conversion in walkthrough.js
  (`walkScaleForHeight`/`walkHeightForScale`); tests in
  tests/walkthrough.test.js + tests/units.test.js.~~

## Intersection volumes (anti-mask) — done in v1.62.0
- ~~**Intersection for** in the inspector (Mask / Intersection
  section): Rendered panes draw only the part of the target inside
  the volume (boolean intersection via the existing BSP CSG);
  volume hidden in Rendered, mint ghost in Solids/Wireframe.
  Multiple volumes narrow (∩ A ∩ B); masks compose after
  ((target ∩ I…) − M…). Mask/Intersection mutually exclusive.
  Group targets, undo/JSON/autosave, outliner label, Bake
  Intersection / Bake All Intersections (inspector + Model menu).
  Walkthrough/GLB follow mask conventions (raw unless baked).
  Cleave clears the assignment; merge/union retarget/preserve
  unanimous assignments like masks.~~

## Ctrl+Click group drill — done in v1.63.0
- ~~`Ctrl+Click` (`Cmd+Click` macOS) ignores groups: selects the
  first item beneath the pointer per mode (Object = object/reference
  itself, Face/Edge/Vertex = that element), even nested groups;
  Vertex mode drills past the active-object restriction too.
  `Ctrl+Shift+Click` adds the drilled item (replacing a selected
  ancestor group when normalization requires), `Ctrl+drag` moves
  the item without its group, `Ctrl+marquee` sweeps items not
  groups. Plain hover outlines the top-level group; Ctrl held
  previews the drilled item, updating live on press/release under
  a stationary cursor. Pivot/face-arrow/gizmo handles don't
  intercept a drill press/hover. Status hints name `Ctrl drill`
  in every mode. Outliner unaffected. Pure model in picking.js
  (`isGroupDrillModifier`/`pickTargetNodeId`/`hoverHitForPick`);
  tests in tests/picking.test.js + tests/status-hint.test.js.~~

## Group Mask / Intersection volumes — done in v1.64.0
- ~~Mask/Intersection apply to groups in both directions: a group
  can be assigned as the modifier (inspector Mask for /
  Intersection for on a selected group; its volume is the union
  of descendant objects, nested groups included, live as children
  are added/removed/moved; a descendant with its own assignment
  is a separate modifier) and a group target is modified per
  descendant object. Mask group subtracts every descendant volume;
  Intersection group keeps the inside of ANY descendant (union
  set in booleanMeshes), separate Intersection modifiers still
  narrow. Ghost rendering/picking, Bake (removes the whole
  group), Bake All, undo/JSON/autosave, outliner labels,
  walkthrough exclusion. A modifier cannot target its own
  descendant. Ungroup: mask transfers to direct children,
  Intersection only to a single child. Duplicate retargets to a
  copied target. Tests in tests/group-modifier.test.js.~~

## Wall In generator — done in v1.65.0
- ~~**Wall In…** (Model menu + inspector Actions, single
  object/group): dialog with unit-aware thickness, side
  checkboxes (West/East/North/South Wall, Ceiling, Floor),
  Walls / Walls + Ceiling / All presets, and Inside (default,
  thickness eats into the reference bounds) / Outside (boxes
  wrap the bounds) placement. Geometry planned pure in
  wall-in.js from the reference's world axis-aligned bbox
  (rotated references wall in their world bbox); North/South
  full width, East/West fit between them, slabs full footprint
  with walls between them — no overlaps. Generated as a
  "<reference> Walls" group beside the reference inheriting its
  default material; one undo, selection lands on the group;
  oversized inside thickness refuses in the dialog. Tests in
  tests/wall-in.test.js.~~

## Group object counts — done in v1.66.0
- ~~Group rows in the Scene list show a muted "N objects" badge
  (descendant objects at any depth, subgroups/references not
  counted as objects); row hover breaks down subgroups,
  reference planes and direct children, and the inspector group
  header repeats the breakdown. Pure model in group-counts.js
  (cycle-safe); tests in tests/group-counts.test.js.~~

## Walkthrough main pane + player box — done in v1.67.0
- ~~Walkthrough always opens in the large (main) pane,
  regardless of the active pane or where Perspective sits;
  that pane switches to Perspective for the walk if needed,
  keeps its render mode, and the pre-walk snapshot restores
  every pane camera/layout/view on exit. No longer
  full-overlay: the HUD scopes into the large pane and the
  stacked panes stay visible (view-only while walking —
  pointer/wheel input there is swallowed). Spawn derives from
  the large pane's current view (orbit target, or ortho centre
  looking into the screen). Pure pane choice in layout.js
  (`walkthroughPaneId`).~~
- ~~Player box in the other panes while walking: pink
  translucent box (capsule diameter × player height, feet at
  the player position, yaw-turned) with full-opacity edges,
  eye marker and a nose cone at eye height pointing the
  facing way (pitch does not tilt it), depth-test off so it
  reads through walls, updated every frame for move/turn/
  scale/fly. Overlay only — never pickable, saved or
  exported; cleared on exit. Pure geometry in walkthrough.js
  (`walkPlayerBox`), drawing in three-view.js
  (`setWalkthroughPlayer`); tests in
  tests/walkthrough.test.js.~~

## Join Faces — done in v1.68.0
- ~~**Join Faces** (`J`, Edit/Model menu, Face-mode tool options
  bar): select 2+ adjacent coplanar faces of one object and
  merge them into one n-gon — scoped Cleanup seam dissolving.
  Shared edges dissolve including T-junction partial edges
  (selected edges subdivided at selected vertices on them),
  collinear outline vertices removed only where no unselected
  face still uses them, join-orphaned interior vertices pruned
  (pre-existing unused vertices elsewhere untouched). Differing
  materials keep the first selected face's effective material,
  reported in status/diagnostics. Refusals with reasons:
  <2 faces, different objects, non-adjacent (vertex-touch does
  not count), non-coplanar/opposite-facing, overlapping,
  hole-enclosing/pinched outline, shared edge also used by an
  unselected face. Pure `joinFaces` in operations.js reusing
  Cleanup plane/ring/incidence gates; one undo, selection lands
  on the joined face, instances propagate, parametric params
  cleared. Tests in tests/join-faces.test.js (U-shape, chain,
  T-junction, collinear-kept, material, refusals, hole).~~

## Selection locks — done in v1.69.0
- ~~**Locks on items/groups** preventing selection: padlock
  toggle on every Scene-list row (locked badge + dimmed row),
  inspector Locked checkbox (Visibility section; reference
  planes' older lock flag unified), right-click Lock/Unlock
  (locked rows get a row-local menu: Rename/Unlock/collapse/
  reorder, since they cannot be selected), Edit > Lock
  Selection / Unlock All. Group lock is effective over the
  subtree, own flags preserved underneath; unlocking an
  inherited row clears the locked ancestors. Locked nodes are
  skipped by viewport picking in every mode (object/element/
  marquee/Ctrl-drill), never hover-highlighted, and clicks pass
  through to items behind (kept out of the pick/occlusion set
  like Ghost); locking deselects. Store selection routes all
  filter locked as a second gate. Undoable, persisted in scene
  JSON/autosave, legacy scenes default unlocked. Pure
  model/locking.js; tests in tests/locking.test.js.~~

## Outliner lock TDZ fix — done in v1.69.1
- ~~Row title template read `locked`/`lockedVia` before their
  const declarations, throwing on outliner render; declarations
  moved above the title, source-order regression test in
  tests/locking.test.js.~~

## Duplicate lands in current view — done in v1.70.0
- ~~Plain + linked duplicate (object/group/reference plane,
  multi-selection included) keeps the usual small offset only
  when the copy's combined bounds centre stays inside the
  active pane; otherwise the copies shift to the centre of the
  current view (ortho depth / Top-view height / perspective
  depth preserved, behind-camera lands on the orbit target),
  status notes "placed in current view", selection lands on
  the copies. One shared offset preserves relative layout.
  Pure model/duplicate-placement.js; activePaneInfo now carries
  view width/aspect plus ortho screen axes or the perspective
  camera basis. Tests in tests/duplicate-placement.test.js.~~

## Human scale figures — done in v1.71.0
- ~~Model > Add Adult Figure (5'11" / 1.8034m default) / Add Child
  Figure (4'8" / 1.4224m, child proportions): billboard silhouette
  sprite standing arms-at-side, always facing the viewer
  (cylindrical yaw-only billboard per pane, re-aimed every render),
  lands on y = 0 in the current view, successive figures step
  sideways. Inspector Height field unit-aware + Reset Height,
  width proportional. Wireframe outline only; Solids/Rendered
  solid fill + distinct bright border (accent selected); Top view
  footprint ellipse. Select/move/duplicate/group/lock/visibility
  like other items, persisted JSON/autosave/undo. No Walkthrough
  collision, excluded from GLB, never boolean modifier/target.
  Pure model/figure.js; tests in tests/figure.test.js.~~

## Selection area / square footage — done in v1.72.0
- ~~Inspector **Area** section for object/group/multi/face
  selections: **Coverage** (horizontal footprint union of
  up-facing surfaces — overlaps/stacking counted once, exact
  scanline polygon union) + total **Surface area**, unit-aware
  m²/ft². Mask/Intersection modifiers measured both ways:
  boolean-applied **Coverage (clipped)** headlines (what Rendered
  panes draw) beside raw modelled numbers, modifier names noted;
  modifier volumes excluded from mixed selections, measured
  alone; isolation scope honoured. Face selections show face
  area + footprint, clipped likewise. Pure
  model/selection-area.js; tests in tests/selection-area.test.js.~~

## Library items with variants — done in v1.73.0
- ~~Schema-versioned item JSON (`sed-library-item`, schemaVersion 1;
  newer refused clearly) with metadata (id/name/category/tags/
  description, editor-stamped createdAt/updatedAt), embedded
  materials (exact-reuse / numbered-collision merge) and named
  variants as full subtrees; pack file (`sed-library-pack`) imports
  en masse. File > Export Library Item… (metadata prompt) /
  Add Library Variant… / Import Library Item(s)… / Insert from
  Library… (browser-local library, search/category, delete, pack
  export). Placed instances embed the item, are transform-only
  (insides unselectable incl. Ctrl-drill, Unlock All does not clear;
  destructive ops refuse), inspector Variant dropdown swaps subtree
  under the existing transform/scale, one undo. Opening item JSON
  directly edits a variant; re-export preserves id/createdAt/other
  variants. Pure model/library-item.js + app/library-storage.js;
  tests in tests/library-item.test.js.~~

## Figure plan view — done in v1.74.0
- ~~Adult/child figures from directly above/below (Top view or
  overhead/underneath Perspective) draw a plan representation
  instead of the old footprint ellipse: shoulders ellipse, centred
  head circle, two symmetric feet marks peeking past the shoulder
  depth; child proportions carry over (bigger head, shorter feet).
  Wireframe outline only, Solids/Rendered solid with distinct
  border, accent when selected, ghost honoured; rings read from
  below too, hover outlines all parts, shown representation picks.
  Pure figurePlanParts in model/figure.js; tests in
  tests/figure.test.js.~~

## Inspector Material dropdown — done in v1.75.0
- ~~Inspector Material section is a working dropdown showing the
  effective material (Mixed / Default color); choosing applies
  immediately (object/group default + clear overrides, face/edge/
  vertex face overrides, Default color clears), one undo, no-op
  adds no history, library instances disabled/refused. Duplicate
  Apply to Selection button removed from the sidebar Materials
  library (editing stays there).~~
