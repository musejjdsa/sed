// <inspector-panel> — numeric fields for whatever is selected.
// A selected element set (vertex/edge/face, marquee or shift-click)
// gets world-space Position (combined centroid), Scale factor and
// Rotation delta fields, all applied to the set as a unit; several
// selected nodes get centroid Position + Scale + Rotation delta; a single
// object/group/reference plane gets local Position/Rotation (local
// to the parent group, world at the root), Scale factor fields
// (object/group only), mask assignment + Bake Mask/Bake All Masks
// (objects/groups) and reference-plane settings. Scale factors are
// relative and reset to 1 after applying; rotation deltas reset to 0.

import {
  cropReferenceImage, loadReferenceImageFile,
} from '../app/reference-image.js';
import { normalizeCrop, referenceHeight } from '../model/reference.js';
import {
  FIGURE_DEFAULT_HEIGHTS, figureVariant, figureWidth,
} from '../model/figure.js';
import {
  booleanAssignmentFor, descendantsOf, elementsCentroidWorld,
  elementKindPlural,
  isParametricPrimitiveIntact, normalizePrimitiveParams,
} from '../model/scene-model.js';
import { selectionMaterialIds } from '../model/materials.js';
import {
  formatGroupCountBreakdown, groupCounts,
} from '../model/group-counts.js';
import { escapeHtml } from './escape-html.js';
import {
  formatArea, formatLength, parseLengthToMetres, unitSystemShortLabel,
} from '../model/units.js';
import { selectionArea } from '../model/selection-area.js';
import {
  VISIBILITY_LABELS, effectiveVisibility, nodeVisibility,
} from '../model/visibility.js';
import {
  normalizeCollapsedInspectorSections, toggleInspectorSection,
} from './inspector-sections-model.js';

const ALIGN_VIEWS = [
  ['front', 'Front'], ['right', 'Right'], ['rear', 'Rear'],
  ['left', 'Left'], ['top', 'Top'],
];

const AXES = ['X', 'Y', 'Z'];
const round = (v) => Math.round(v * 1000) / 1000;

export class InspectorPanel extends HTMLElement {
  set store(store) {
    this._store = store;
    store.addEventListener('change', ({ detail }) => {
      if (!['scene', 'selection', 'pivot', 'units', 'materials'].includes(detail.kind)) return;
      // Don't clobber a value the user is typing or a slider being
      // dragged (opacity streams transient scene changes). The focused
      // element is the control host (its field lives in shadow DOM).
      if (this._cropDragging) return; // preview drag updates itself
      if (this.contains(document.activeElement)
        && ['SED-INPUT', 'SED-SLIDER'].includes(document.activeElement?.tagName)) return;
      this.render();
    });
    this.render();
  }

  // Collapsed section ids (layout state, set by modeler-app).
  // Toggling a header flips the id, re-renders, and emits
  // 'inspector-section-change' so the app persists it.
  set collapsedSectionIds(ids) {
    this._collapsedSectionIds =
      normalizeCollapsedInspectorSections(ids);
    this.render();
  }

  get collapsedSectionIds() {
    return normalizeCollapsedInspectorSections(this._collapsedSectionIds);
  }

  render() {
    const store = this._store;
    if (!store) return;
    // Rebuilding innerHTML drops keyboard focus; restore it to the
    // control with the same data-focus-key so toggling a checkbox or
    // pressing an align button doesn't strand keyboard users.
    const focusKey = this.contains(document.activeElement)
      ? document.activeElement.dataset?.focusKey : null;
    const restoreFocus = () => {
      if (focusKey) this.querySelector(`[data-focus-key="${CSS.escape(focusKey)}"]`)?.focus();
    };
    const { selection, scene } = store;
    // Collapsible section wrapper: header toggle + body. The
    // body stays in the DOM while collapsed (hidden), so field
    // bindings and focus restoration work unchanged either way.
    // Empty bodies render nothing (no orphan headers).
    const collapsedSections = this.collapsedSectionIds;
    const section = (id, label, body) => {
      if (!body || !body.trim()) return '';
      const collapsed = collapsedSections.includes(id);
      return `
      <div class="inspector-section" data-inspector-section="${id}">
        <sed-button variant="row" class="inspector-section-toggle"
          data-inspector-section-toggle="${id}"
          data-focus-key="section-${id}"
          aria-expanded="${!collapsed}"
          title="${collapsed ? 'Expand' : 'Collapse'} ${label}">
          <span class="inspector-section-triangle" aria-hidden="true">${collapsed ? '▸' : '▾'}</span>${label}
        </sed-button>
        <div class="inspector-section-body" ${collapsed ? 'hidden' : ''}>
          ${body}
        </div>
      </div>`;
    };
    const bindSections = () => {
      this.querySelectorAll('[data-inspector-section-toggle]')
        .forEach((toggle) => {
          toggle.addEventListener('click', () => {
            this._collapsedSectionIds = toggleInspectorSection(
              this._collapsedSectionIds,
              toggle.dataset.inspectorSectionToggle,
            );
            this.dispatchEvent(new CustomEvent(
              'inspector-section-change',
              {
                bubbles: true,
                detail: {
                  collapsedSectionIds: [...this._collapsedSectionIds],
                },
              },
            ));
            this.render();
          });
        });
    };
    const unitSystem = store.unitSystem;
    const unitLabel = unitSystemShortLabel(unitSystem);
    const fmtLen = (value) => formatLength(value, unitSystem);
    const parseLen = (text) => parseLengthToMetres(text, unitSystem);
    const vectorFields = (label, values, step, dataAttr, min = '') => `
      <fieldset>
        <legend>${label}</legend>
        <div class="vector-fields">
          ${values.map((value, axis) => `
            <label><span>${AXES[axis]}</span>
              <sed-input type="number" step="${step}" ${min} ${dataAttr}="${axis}"
                aria-label="${label} ${AXES[axis]}"
                value="${round(value)}"></sed-input>
            </label>`).join('')}
        </div>
      </fieldset>`;
    const scaleFields = () => vectorFields(
      'Scale (factor)', [1, 1, 1], 0.1, 'data-scale-axis', 'min="0.01"',
    );
    // Length fields are text so units parse (23.75ft, 23'9", 6in,
    // 250cm); plain numbers are the current system's base unit
    // (metres, or feet in Imperial) and display follows it.
    const lengthFields = (label, values, dataAttr) => `
      <fieldset>
        <legend>${label}</legend>
        <div class="vector-fields">
          ${values.map((value, axis) => `
            <label><span>${AXES[axis]}</span>
              <sed-input type="text" unit="m" unit-system="${unitSystem}" ${dataAttr}="${axis}"
                aria-label="${label} ${AXES[axis]}"
                value="${escapeHtml(fmtLen(value))}"></sed-input>
            </label>`).join('')}
        </div>
      </fieldset>`;
    // Explicit Width/Height/Depth: world bbox size per axis, edit
    // scales about the bbox centre. Zero-size axes (flat face
    // normal, single vertex) show 0 and refuse on edit.
    const DIM_LABELS = ['Width', 'Height', 'Depth'];
    const dimensionFields = () => {
      const dims = store.selectionDimensionsWorld();
      if (!dims) return '';
      return `
      <fieldset>
        <legend>Dimensions (${unitLabel})</legend>
        <div class="vector-fields dimension-fields">
          ${dims.size.map((value, axis) => `
            <label><span>${DIM_LABELS[axis]}</span>
              <sed-input type="text" unit="m" unit-system="${unitSystem}" data-dimension-axis="${axis}"
                aria-label="${DIM_LABELS[axis]} (${AXES[axis]}, ${unitLabel})"
                title="${DIM_LABELS[axis]} — ${unitSystem === 'imperial' ? 'ft/in (plain number = feet), or 2.5m / 250cm' : 'metres, or 23.75ft / 23\'9&quot; / 6in / 250cm'}"
                value="${escapeHtml(fmtLen(value))}"></sed-input>
            </label>`).join('')}
        </div>
      </fieldset>`;
    };
    const bindDimensions = () => {
      this.querySelectorAll('[data-dimension-axis]').forEach((input) => {
        input.addEventListener('change', () => {
          const axis = Number(input.dataset.dimensionAxis);
          // Store validates + reports. Success shows the converted
          // metres; refusal reverts to the current size. In place,
          // so keyboard focus stays in the field either way.
          if (store.setSelectionDimensionAxis(axis, input.value)) {
            input.value = fmtLen(
              store.selectionDimensionsWorld()?.size[axis],
            );
          } else {
            input.value = fmtLen(
              store.selectionDimensionsWorld()?.size[axis] ?? 0,
            );
          }
        });
      });
    };
    // Area readout (selection-area.js): horizontal coverage
    // (footprint union of up-facing surfaces — overlaps count
    // once) and total surface area. When Mask/Intersection
    // modifiers apply, the boolean-applied numbers headline (what
    // Rendered panes draw — mats clipped inside a Room Space) and
    // the raw modelled numbers sit beside them.
    const areaField = () => {
      const area = selectionArea(scene, selection, {
        isolatedIds: store.isolation ? store.isolatedNodeIdSet() : null,
      });
      if (!area) return '';
      const fmt = (value) => formatArea(value, unitSystem);
      const row = (label, value, headline = false) => `
          <div class="area-row${headline ? ' area-headline' : ''}">
            <span>${label}</span><strong>${fmt(value)}</strong>
          </div>`;
      const surfaceLabel = area.faceCount ? 'Face area' : 'Surface area';
      const overlap = Math.max(
        area.applied.coverageSum - area.applied.coverage,
        area.raw.coverageSum - area.raw.coverage,
      ) > 1e-9;
      const notes = [
        area.faceCount
          ? 'Coverage is the selected faces’ horizontal footprint.'
          : 'Coverage is the footprint union of up-facing surfaces'
            + `${overlap ? ' — overlaps counted once' : ''}.`,
        area.hasModifiers
          ? `Clipped/cut by ${area.modifierNames.join(', ')}`
            + ' (Mask/Intersection, as Rendered panes draw it).'
          : '',
        area.excludedModifierCount
          ? `${area.excludedModifierCount} modifier volume`
            + `${area.excludedModifierCount === 1 ? '' : 's'} excluded.`
          : '',
      ].filter(Boolean);
      return `
      <div class="area-readout">
        ${area.hasModifiers ? `
        ${row('Coverage (clipped)', area.applied.coverage, true)}
        ${row('Coverage (raw)', area.raw.coverage)}
        ${row(`${surfaceLabel} (clipped)`, area.applied.surface)}
        ${row(`${surfaceLabel} (raw)`, area.raw.surface)}` : `
        ${row('Coverage', area.applied.coverage, true)}
        ${row(surfaceLabel, area.applied.surface)}`}
        ${notes.map((note) => `<p class="hint">${escapeHtml(note)}</p>`).join('')}
      </div>`;
    };
    const moveButtons = `
      <div class="button-grid">
        <sed-button data-move-y="1" title="Move up one grid cell (PageUp)">
          Move Up<kbd>PgUp</kbd></sed-button>
        <sed-button data-move-y="-1" title="Move down one grid cell (PageDown)">
          Move Down<kbd>PgDn</kbd></sed-button>
      </div>`;
    const bindMoveButtons = () => {
      this.querySelectorAll('[data-move-y]').forEach((button) => {
        button.addEventListener('click', () => {
          const step = store.grid.snap ? store.grid.cell : 0.25;
          store.moveSelectedWorld([0, step * Number(button.dataset.moveY), 0]);
        });
      });
    };
    // Boolean Union (Object mode, object/group selection): solids
    // become one, internal faces removed. A single joined object
    // with intersecting shells self-cleans; refusals explain
    // themselves in the status bar.
    const unionButton = store.canUnionSelected() ? `
      <div class="button-grid">
        <sed-button data-boolean-union
          title="Union the selected solids into one — internal faces removed, intersection edges added">Boolean Union</sed-button>
      </div>` : '';
    const bindUnion = () => {
      this.querySelector('[data-boolean-union]')
        ?.addEventListener('click', () => store.unionSelected());
    };
    // Cleanup (Object mode, object/group selection):
    // shape-preserving topology cleanup; parametric grids skip.
    const cleanupButton = store.canCleanupSelected() ? `
      <div class="button-grid">
        <sed-button data-cleanup
          title="Remove collinear/duplicate/unused vertices and dissolve coplanar seams — shape unchanged">Cleanup</sed-button>
      </div>` : '';
    const bindCleanup = () => {
      this.querySelector('[data-cleanup]')
        ?.addEventListener('click', () => store.cleanupSelected());
    };
    // Wall In (single object/group): opens the generator dialog
    // (modeler-app owns it) for walls/ceiling/floor around the
    // selection's world bounds.
    const wallInButton = store.canWallInSelected() ? `
      <div class="button-grid">
        <sed-button data-wall-in
          title="Generate wall, ceiling and floor boxes around this selection">Wall In…</sed-button>
      </div>` : '';
    const bindWallIn = () => {
      this.querySelector('[data-wall-in]')
        ?.addEventListener('click', () => {
          this.dispatchEvent(new CustomEvent('wall-in-open', {
            bubbles: true,
          }));
        });
    };
    // Scale factors are relative: apply once, then reset the field
    // to 1 (the store emit doesn't re-render while the field keeps
    // focus, so reset it here). Invalid factors just reset.
    const bindScale = () => {
      this.querySelectorAll('[data-scale-axis]').forEach((input) => {
        input.addEventListener('change', () => {
          const factor = Number.parseFloat(input.value);
          const axis = Number(input.dataset.scaleAxis);
          if (Number.isFinite(factor) && factor > 0 && factor !== 1) {
            store.scaleSelectedAxis(axis, factor);
          }
          input.value = '1';
        });
      });
    };

    const rotationFields = () => vectorFields(
      'Rotation Δ (degrees)', [0, 0, 0], 5, 'data-rotation-delta-axis',
    );
    // Rotation deltas are relative: apply once about the set
    // centroid, then reset the field to 0.
    const bindRotation = () => {
      this.querySelectorAll('[data-rotation-delta-axis]').forEach((input) => {
        input.addEventListener('change', () => {
          const degrees = Number.parseFloat(input.value);
          const axis = Number(input.dataset.rotationDeltaAxis);
          if (Number.isFinite(degrees) && degrees) {
            store.rotateSelectedAxis(axis, degrees);
          }
          input.value = '0';
        });
      });
    };
    // Material dropdown: shows the selection's effective material
    // (Mixed when faces/objects disagree, Default color when none)
    // and applies the chosen material immediately — objects/groups
    // set the default + clear overrides, faces/edges/vertices
    // assign face overrides (store.applyMaterial). Library
    // instances are transform-only, so a selection containing one
    // gets a disabled dropdown.
    const materialField = () => {
      const ids = selectionMaterialIds(scene, selection);
      if (!ids.length) return '';
      const mixed = ids.length > 1;
      const current = mixed ? '__mixed' : (ids[0] ?? '');
      const libraryLocked = store.selectionLibraryInstanceIds().length > 0;
      const options = [
        ...(mixed
          ? ['<sed-option value="__mixed" disabled>Mixed</sed-option>']
          : []),
        '<sed-option value="">Default color</sed-option>',
        ...Object.values(scene.materials ?? {}).map((material) => (
          `<sed-option value="${escapeHtml(material.id)}">`
          + `${escapeHtml(material.name)}</sed-option>`
        )),
      ].join('');
      return `
      <label class="field">
        <span>Material</span>
        <sed-select data-material-select data-focus-key="material-select"
          aria-label="Material" value="${escapeHtml(current)}"
          ${libraryLocked ? 'disabled' : ''}
          title="Choosing a material applies it to the selection">
          ${options}
        </sed-select>
      </label>
      ${libraryLocked
        ? '<p class="hint">Library items are transform-only — '
          + 'open the item JSON to change its material.</p>'
        : '<p class="hint">Applies to the selection immediately. '
          + 'Edit materials in the Materials section below.</p>'}`;
    };
    const bindMaterial = () => {
      this.querySelector('[data-material-select]')
        ?.addEventListener('change', (event) => {
          store.applyMaterial(event.target.value || null);
          event.target.blur();
          this.render();
        });
    };
    // Per-face texture transform (textures.js): offset/scale/
    // rotation for the selected faces (edge/vertex via adjacent
    // faces). The material carries image + default size; this
    // transform is the face's own. Mixed transforms show blank
    // fields; editing one applies it to every selected face.
    const textureField = () => {
      const transforms = store.selectedFaceTextures();
      if (!transforms.length) return '';
      const libraryLocked = store.selectionLibraryInstanceIds().length > 0;
      const common = (pick) => {
        const values = transforms.map(pick);
        return values.every((value) => value === values[0])
          ? values[0] : '';
      };
      const at = (transform, group, axis) => (
        transform?.[group]?.[axis] ?? (group === 'scale' ? 1 : 0)
      );
      const numField = (label, attr, value, step) => `
        <label><span>${label}</span>
          <sed-input type="number" step="${step}" data-texture-${attr}
            data-focus-key="texture-${attr}"
            aria-label="Texture ${label}"
            value="${escapeHtml(String(value))}"
            ${libraryLocked ? 'disabled' : ''}></sed-input>
        </label>`;
      return `
      <div class="vector-fields">
        ${numField('Offset U', 'offset-u',
          common((t) => at(t, 'offset', 0)), '0.05')}
        ${numField('Offset V', 'offset-v',
          common((t) => at(t, 'offset', 1)), '0.05')}
      </div>
      <div class="vector-fields">
        ${numField('Scale U', 'scale-u',
          common((t) => at(t, 'scale', 0)), '0.1')}
        ${numField('Scale V', 'scale-v',
          common((t) => at(t, 'scale', 1)), '0.1')}
      </div>
      <label class="field">
        <span>Rotation (degrees)</span>
        <sed-input type="number" step="5" data-texture-rotation
          data-focus-key="texture-rotation"
          aria-label="Texture rotation (degrees)"
          value="${escapeHtml(String(common((t) => t?.rotation ?? 0)))}"
          ${libraryLocked ? 'disabled' : ''}></sed-input>
      </label>
      <div class="button-grid">
        <sed-button data-texture-copy
          title="Copy material + texture transform (Ctrl+Shift+C)">Copy Texture</sed-button>
        <sed-button data-texture-paste ${store.canPasteTexture() && !libraryLocked ? '' : 'disabled'}
          title="Paste material + texture transform (Ctrl+Shift+V)">Paste Texture</sed-button>
        <sed-button data-texture-reset ${libraryLocked ? 'disabled' : ''}
          title="Back to offset 0, scale 1, rotation 0">Reset Transform</sed-button>
      </div>
      <p class="hint">${transforms.length > 1
        ? 'Mixed transforms — editing a field applies it to all selected faces. '
        : ''}World-space planar UVs: neighbours stay aligned.</p>`;
    };
    const bindTexture = () => {
      const read = (attr, fallback) => {
        const value = Number.parseFloat(
          this.querySelector(`[data-texture-${attr}]`)?.value,
        );
        return Number.isFinite(value) ? value : fallback;
      };
      const apply = () => {
        const [first] = store.selectedFaceTextures();
        store.setFaceTexture({
          offset: [
            read('offset-u', first?.offset?.[0] ?? 0),
            read('offset-v', first?.offset?.[1] ?? 0),
          ],
          scale: [
            read('scale-u', first?.scale?.[0] ?? 1),
            read('scale-v', first?.scale?.[1] ?? 1),
          ],
          rotation: read('rotation', first?.rotation ?? 0),
        });
        this.render();
      };
      for (const attr of [
        'offset-u', 'offset-v', 'scale-u', 'scale-v', 'rotation',
      ]) {
        this.querySelector(`[data-texture-${attr}]`)
          ?.addEventListener('change', apply);
      }
      this.querySelector('[data-texture-copy]')
        ?.addEventListener('click', () => {
          store.copyTexture();
          this.render();
        });
      this.querySelector('[data-texture-paste]')
        ?.addEventListener('click', () => {
          store.pasteTexture();
          this.render();
        });
      this.querySelector('[data-texture-reset]')
        ?.addEventListener('click', () => {
          store.setFaceTexture(null);
          this.render();
        });
    };
    // Custom pivot: rotate/scale centre override. XYZ are world
    // lengths in the current unit system; editing enables it.
    // Buttons mirror the Model > Pivot submenu.
    const pivotFields = () => `
      <fieldset>
        <legend>Pivot (${unitLabel}, world)</legend>
        <sed-checkbox data-pivot-enabled data-focus-key="pivot-enabled"
          ${store.pivot.enabled ? 'checked' : ''}>Custom pivot</sed-checkbox>
        <div class="vector-fields">
          ${store.pivot.point.map((value, axis) => `
            <label><span>${AXES[axis]}</span>
              <sed-input type="text" unit="m" unit-system="${unitSystem}" data-pivot-axis="${axis}"
                aria-label="Pivot ${AXES[axis]} (${unitLabel})"
                value="${escapeHtml(fmtLen(value))}"></sed-input>
            </label>`).join('')}
        </div>
        <div class="button-grid">
          <sed-button data-pivot-centroid
            title="Place the pivot at the selection centroid and enable it">Set to Centroid</sed-button>
          <sed-button data-pivot-reset
            title="Back to rotating about the selection centroid">Reset Pivot</sed-button>
          <sed-button data-set-origin-pivot
            title="Move the selected origin(s) onto the pivot, appearance unchanged">Set Origin to Pivot</sed-button>
        </div>
      </fieldset>`;
    const bindPivot = () => {
      this.querySelector('[data-pivot-enabled]')
        ?.addEventListener('change', () => store.togglePivot());
      this.querySelectorAll('[data-pivot-axis]').forEach((input) => {
        input.addEventListener('change', () => {
          const value = parseLen(input.value);
          const axis = Number(input.dataset.pivotAxis);
          if (value === null || !store.setPivotAxis(axis, value)) {
            input.value = fmtLen(store.pivot.point[axis]);
          } else {
            input.value = fmtLen(store.pivot.point[axis]);
          }
        });
      });
      this.querySelector('[data-pivot-centroid]')
        ?.addEventListener('click', () => store.setPivotToSelectionCentroid());
      this.querySelector('[data-pivot-reset]')
        ?.addEventListener('click', () => store.resetPivot());
      this.querySelector('[data-set-origin-pivot]')
        ?.addEventListener('click', () => store.setOriginToPivotSelected());
    };
    const bindCentroidPosition = () => {
      this.querySelectorAll('[data-element-position-axis]').forEach((input) => {
        input.addEventListener('change', () => {
          const value = parseLen(input.value);
          const axis = Number(input.dataset.elementPositionAxis);
          if (value === null
            || !store.setSelectionPositionAxis(axis, value)) {
            this.render();
          }
        });
      });
    };

    // Element selection: fields target the element set itself.
    const elements = store.selectedElements();
    const centroid = elements.length
      ? elementsCentroidWorld(scene, elements) : null;
    if (elements.length && centroid) {
      let title;
      let kindLabel;
      if (elements.length === 1) {
        const [element] = elements;
        const nodeName = escapeHtml(scene.nodes[element.nodeId]?.name ?? '');
        const label = element.kind === 'vertex'
          ? `Vertex #${element.index}`
          : element.kind === 'edge'
            ? `Edge ${element.a}–${element.b}`
            : `Face #${element.index}`;
        title = `${label} of ${nodeName}`;
        kindLabel = element.kind;
      } else {
        const kinds = [...new Set(elements.map((el) => el.kind))];
        title = kinds.length === 1
          ? `${elements.length} ${elementKindPlural(kinds[0])}`
          : `${elements.length} elements`;
        kindLabel = kinds.length === 1 ? kinds[0] : 'mixed';
      }
      this.innerHTML = `
        <h2>Inspector</h2>
        <p class="inspector-name">${title}
          <span class="kind">${escapeHtml(kindLabel)}</span></p>
        ${section('transform', 'Transform', `
          ${lengthFields(`Position (${unitLabel}, world)`, centroid, 'data-element-position-axis')}
          ${scaleFields()}
          ${rotationFields()}
          ${moveButtons}`)}
        ${section('dimensions', 'Dimensions', dimensionFields())}
        ${section('area', 'Area', areaField())}
        ${section('material', 'Material', materialField())}
        ${section('texture', 'Texture', textureField())}
        ${section('pivot', 'Pivot', pivotFields())}`;
      bindCentroidPosition();
      bindDimensions();
      bindScale();
      bindRotation();
      bindPivot();
      bindMoveButtons();
      bindMaterial();
      bindTexture();
    bindSections();
      restoreFocus();
      return;
    }

    if (selection.nodes.length !== 1) {
      // Several nodes (marquee/shift-click in Object mode): centroid
      // Position + Scale manipulate them together; a lone reference
      // plane in the mix keeps its own fields when selected alone.
      const multiCentroid = selection.nodes.length > 1
        ? store.selectionCentroidWorld() : null;
      const hasMesh = selection.nodes.some(
        (id) => !['reference', 'figure'].includes(scene.nodes[id]?.kind),
      );
      this.innerHTML = `
        <h2>Inspector</h2>
        ${multiCentroid ? `
        <p class="inspector-name">${selection.nodes.length} items
          <span class="kind">selection</span></p>
        ${section('transform', 'Transform', `
          ${lengthFields(`Position (${unitLabel}, world)`, multiCentroid, 'data-element-position-axis')}
          ${hasMesh ? scaleFields() : ''}
          ${rotationFields()}
          ${moveButtons}`)}
        ${section('dimensions', 'Dimensions',
          hasMesh ? dimensionFields() : '')}
        ${section('area', 'Area', hasMesh ? areaField() : '')}
        ${section('material', 'Material', materialField())}
        ${section('actions', 'Actions', unionButton + cleanupButton)}
        ${section('pivot', 'Pivot', pivotFields())}` : `
        <p class="hint">Nothing selected.</p>
        ${section('pivot', 'Pivot', pivotFields())}`}`;
      bindPivot();
      bindUnion();
      bindCleanup();
      if (multiCentroid) {
        bindCentroidPosition();
        bindDimensions();
        bindScale();
        bindRotation();
        bindMoveButtons();
      }
      bindMaterial();
    bindSections();
      restoreFocus();
      return;
    }
    const node = scene.nodes[selection.nodes[0]];
    // Mask / Intersection assignment (objects and groups): a mask
    // cuts its target in Rendered panes; an Intersection volume
    // keeps only the part of its target inside it. A group
    // modifier's volume is its descendant objects. Targets may be
    // objects or groups (never the node's own descendant);
    // setting one clears the other.
    const ownDescendants = new Set(descendantsOf(scene, node.id));
    const targetOptions = Object.values(scene.nodes)
      .filter((n) => n.id !== node.id && n.kind !== 'reference'
        && n.kind !== 'figure'
        && !ownDescendants.has(n.id))
      .map((n) => `<sed-option value="${escapeHtml(n.id)}">`
        + `${escapeHtml(n.name)} (${escapeHtml(n.kind)})</sed-option>`).join('');
    const maskField = node.kind !== 'reference' && node.kind !== 'figure'
      && !node.library ? `
      <label class="field">
        <span>Mask for (cut in Rendered panes)</span>
        <sed-select data-mask-for aria-label="Mask for"
          value="${escapeHtml(node.maskFor ?? '')}">
          <sed-option value="">None — not a mask</sed-option>
          ${targetOptions}
        </sed-select>
      </label>
      <label class="field">
        <span>Intersection for (only inside shows)</span>
        <sed-select data-intersect-for aria-label="Intersection for"
          value="${escapeHtml(node.intersectFor ?? '')}">
          <sed-option value="">None — not an Intersection</sed-option>
          ${targetOptions}
        </sed-select>
      </label>`
      : '';
    // Parametric Plane/Circle segment counts: shown only while
    // the mesh is still the untouched generated grid/disc (an
    // element edit clears the params and these fields with them).
    // Editing regenerates at the current size, one undo step.
    const primitiveParams = node.kind === 'object'
      && isParametricPrimitiveIntact(node)
      ? normalizePrimitiveParams(node.primitive) : null;
    const segmentField = (label, field, value, min, max) => `
          <label><span>${label}</span>
            <sed-input type="number" step="1" min="${min}" max="${max}"
              data-primitive-segments="${field}"
              aria-label="${label} segments (${min}–${max})"
              value="${value}"></sed-input>
          </label>`;
    const primitiveField = primitiveParams ? `
      <fieldset>
        <legend>${primitiveParams.type === 'plane' ? 'Plane' : 'Circle'} segments</legend>
        <div class="vector-fields">
          ${primitiveParams.type === 'plane'
            ? segmentField('Width', 'widthSegments',
              primitiveParams.widthSegments, 1, 64)
              + segmentField('Depth', 'depthSegments',
                primitiveParams.depthSegments, 1, 64)
            : segmentField('Segments', 'segments',
              primitiveParams.segments, 3, 64)}
        </div>
      </fieldset>` : '';
    const governing = booleanAssignmentFor(scene, node.id);
    const inheritedAssignment = governing
      && governing.modifierId !== node.id ? governing : null;
    const maskedBy = Object.values(scene.nodes)
      .filter((n) => n.kind !== 'reference' && n.kind !== 'figure'
        && n.maskFor === node.id)
      .map((n) => n.name);
    const intersectedBy = Object.values(scene.nodes)
      .filter((n) => n.kind !== 'reference' && n.kind !== 'figure'
        && n.intersectFor === node.id)
      .map((n) => n.name);
    // Baking makes a mask permanent: target mesh replaced by the
    // cut result, mask removed (one undo step). Offered on the mask
    // itself, and as bake-all on a masked object/group.
    const bakeButtons = (node.kind !== 'reference' && node.kind !== 'figure'
      && ((node.maskFor && scene.nodes[node.maskFor])
        || (node.intersectFor && scene.nodes[node.intersectFor])))
      || maskedBy.length || intersectedBy.length ? `
      <div class="button-grid">
        ${node.kind !== 'reference' && node.kind !== 'figure' && node.maskFor && scene.nodes[node.maskFor]
          ? '<sed-button data-bake-mask title="Apply this mask to its target permanently and remove the mask">Bake Mask</sed-button>'
          : ''}
        ${maskedBy.length
          ? '<sed-button data-bake-all-masks title="Apply every mask on this target permanently and remove the masks">Bake All Masks</sed-button>'
          : ''}
        ${node.kind !== 'reference' && node.kind !== 'figure' && node.intersectFor
          && scene.nodes[node.intersectFor]
          ? '<sed-button data-bake-intersection title="Apply this Intersection to its target permanently and remove the volume">Bake Intersection</sed-button>'
          : ''}
        ${intersectedBy.length
          ? '<sed-button data-bake-all-intersections title="Apply every Intersection on this target permanently and remove the volumes">Bake All Intersections</sed-button>'
          : ''}
      </div>` : '';
    // Reference plane settings. Height is derived (width / aspect).
    const checkbox = (attr, label, checked) => `
      <sed-checkbox data-ref-${attr} data-focus-key="ref-${attr}"
        ${checked ? 'checked' : ''}>${label}</sed-checkbox>`;
    const crop = node.kind === 'reference' ? normalizeCrop(node.crop) : null;
    const cropRect = crop ?? { left: 0, top: 0, right: 1, bottom: 1 };
    const pct = (v) => Math.round(v * 1000) / 10;
    const cropField = node.kind === 'reference' && node.image ? `
        <div class="crop-preview" data-crop-preview
          style="aspect-ratio: ${node.aspect}"
          title="Drag the rectangle or its corners to crop">
          <img alt="" draggable="false" src="${escapeHtml(node.image)}"
            style="transform: scale(${node.flipH ? -1 : 1}, ${node.flipV ? -1 : 1})">
          <div class="crop-rect" data-crop-rect style="
            left:${cropRect.left * 100}%; top:${cropRect.top * 100}%;
            width:${(cropRect.right - cropRect.left) * 100}%;
            height:${(cropRect.bottom - cropRect.top) * 100}%">
            ${['nw', 'ne', 'sw', 'se'].map((corner) => `
              <span class="crop-handle crop-${corner}" data-crop-handle="${corner}"></span>`).join('')}
          </div>
        </div>
        <div class="vector-fields crop-fields">
          ${['left', 'top', 'right', 'bottom'].map((edge) => `
            <label><span>${edge[0].toUpperCase()} %</span>
              <sed-input type="number" step="1" min="0" max="100"
                data-crop-edge="${edge}" aria-label="Crop ${edge} percent"
                value="${pct(cropRect[edge])}"></sed-input>
            </label>`).join('')}
        </div>
        <div class="button-grid">
          <sed-button data-crop-apply ${crop ? '' : 'disabled'}
            title="Bake the crop: drop pixels outside the rectangle">Apply Crop</sed-button>
          <sed-button data-crop-reset ${crop ? '' : 'disabled'}
            title="Discard the pending crop">Reset Crop</sed-button>
        </div>`
      : '';
    const referenceField = node.kind === 'reference' ? `
      <fieldset>
        <legend>Reference image</legend>
        <sed-file-button data-ref-replace accept="image/png,image/jpeg">
          Replace image…</sed-file-button>
        <label class="field">
          <span>Width (${unitLabel}) <span>height ${fmtLen(referenceHeight(node))}${unitSystem === 'imperial' ? '' : ' m'}</span></span>
          <sed-input type="text" unit="m" unit-system="${unitSystem}" data-ref-width
            aria-label="Reference width (${unitLabel})" value="${escapeHtml(fmtLen(node.width))}"></sed-input>
        </label>
        ${cropField}
        <label class="field">
          <span>Opacity <span data-ref-opacity-out>${Math.round(node.opacity * 100)}%</span></span>
          <sed-slider min="0" max="1" step="0.01" data-ref-opacity
            aria-label="Reference opacity" value="${node.opacity}"></sed-slider>
        </label>
        <label class="field">
          <span>Depth</span>
          <sed-select data-ref-depth data-focus-key="ref-depth"
            aria-label="Reference depth" value="${escapeHtml(node.depth)}">
            <sed-option value="behind">Behind model</sed-option>
            <sed-option value="normal">Normal (3D occlusion)</sed-option>
            <sed-option value="front">In front (tracing)</sed-option>
          </sed-select>
        </label>
        <label class="field">
          <span>Side</span>
          <sed-select data-ref-side data-focus-key="ref-side"
            aria-label="Reference side" value="${escapeHtml(node.side)}">
            <sed-option value="front">Front only</sed-option>
            <sed-option value="both">Both sides</sed-option>
          </sed-select>
        </label>
        <div class="checkbox-stack">
          ${checkbox('perspective', 'Show in Perspective', node.showInPerspective)}
          ${checkbox('flip-h', 'Flip Horizontal', node.flipH)}
          ${checkbox('flip-v', 'Flip Vertical', node.flipV)}
        </div>
        <p class="hint">Align to view (keeps position):</p>
        <div class="button-grid">
          ${ALIGN_VIEWS.map(([view, label]) => `
            <sed-button data-ref-align="${view}" data-focus-key="align-${view}">${label}</sed-button>`).join('')}
        </div>
      </fieldset>`
      : '';
    // Human scale figure: height is the size field (width
    // follows the variant proportions); the sprite always faces
    // the viewer, so there is no rotation/material/mask to edit.
    const figureField = node.kind === 'figure' ? `
      <fieldset>
        <legend>${figureVariant(node) === 'child' ? 'Child' : 'Adult'} figure</legend>
        <label class="field">
          <span>Height (${unitLabel}) <span>width ${fmtLen(figureWidth(node))}${unitSystem === 'imperial' ? '' : ' m'}</span></span>
          <sed-input type="text" unit="m" unit-system="${unitSystem}" data-figure-height
            data-focus-key="figure-height"
            aria-label="Figure height (${unitLabel})" value="${escapeHtml(fmtLen(node.height))}"></sed-input>
        </label>
        <div class="button-grid">
          <sed-button data-figure-height-reset data-focus-key="figure-height-reset"
            ${Math.abs(node.height - FIGURE_DEFAULT_HEIGHTS[figureVariant(node)]) <= 1e-12 ? 'disabled' : ''}
            title="Back to the default height for this figure">Reset Height</sed-button>
        </div>
        <p class="hint">Billboard scale reference — always faces the viewer, does not collide in Walkthrough, excluded from GLB export.</p>
      </fieldset>`
      : '';
    // Library instance: variant dropdown + metadata readout.
    // Transform-only — no material/mask/geometry fields; edit by
    // opening the item JSON directly.
    const libraryField = node.library ? `
      <fieldset>
        <legend>${escapeHtml(node.library.metadata?.name ?? 'Library item')}</legend>
        <label class="field">
          <span>Variant</span>
          <sed-select data-library-variant data-focus-key="library-variant"
            aria-label="Library variant"
            value="${escapeHtml(node.library.variantId)}">
            ${node.library.variants.map((variant) => `
            <sed-option value="${escapeHtml(variant.id)}">${escapeHtml(variant.name)}</sed-option>`).join('')}
          </sed-select>
        </label>
        ${node.library.metadata?.category
          ? `<p class="hint">Category: ${escapeHtml(node.library.metadata.category)}</p>` : ''}
        ${node.library.metadata?.description
          ? `<p class="hint">${escapeHtml(node.library.metadata.description)}</p>` : ''}
        <p class="hint">Transform-only — move/rotate/scale or
          switch variant; open the item JSON to edit it.</p>
      </fieldset>`
      : '';
    const visibilityField = `
      <sed-checkbox data-node-locked data-focus-key="node-locked"
        ${node.locked ? 'checked' : ''}>Locked (cannot be selected; clicks pass through)</sed-checkbox>
      <label class="field">
        <span>Visibility${effectiveVisibility(scene, node.id) !== nodeVisibility(node)
          ? ` <span>effective ${VISIBILITY_LABELS[effectiveVisibility(scene, node.id)]} via group</span>`
          : ''}</span>
        <sed-select data-visibility data-focus-key="visibility"
          aria-label="Visibility" value="${nodeVisibility(node)}">
          <sed-option value="on">On</sed-option>
          <sed-option value="ghost">Ghost (faint, clicks pass through)</sed-option>
          <sed-option value="off">Off (hidden)</sed-option>
        </sed-select>
      </label>`;
    this.innerHTML = `
      <h2>Inspector</h2>
      <label class="field">
        <span>Name <span class="kind">${escapeHtml(node.kind)}</span></span>
        <sed-input type="text" data-node-name data-focus-key="node-name"
          aria-label="Name" value="${escapeHtml(node.name)}"></sed-input>
      </label>
      ${node.kind === 'group'
        ? `<p class="hint group-count">Contains ${escapeHtml(formatGroupCountBreakdown(groupCounts(scene, node.id)))}</p>`
        : ''}
      ${section('transform', 'Transform', `
        ${lengthFields(`Position (${unitLabel})`, node.position, 'data-position-axis')}
        ${node.kind === 'figure' ? '' : vectorFields('Rotation (degrees)', node.rotationDeg, 5, 'data-rotation-axis')}
        ${node.kind === 'figure' ? '' : rotationFields()}
        ${node.kind === 'reference' || node.kind === 'figure' ? '' : scaleFields()}
        ${moveButtons}`)}
      ${section('dimensions', 'Dimensions',
        node.kind === 'reference' || node.kind === 'figure' ? '' : dimensionFields())}
      ${section('area', 'Area',
        node.kind === 'reference' || node.kind === 'figure' ? '' : areaField())}
      ${section('material', 'Material',
        node.kind === 'reference' || node.kind === 'figure'
          || node.library ? '' : materialField())}
      ${section('visibility', 'Visibility', visibilityField)}
      ${section('segments', 'Segments', primitiveField)}
      ${section('reference', 'Reference', referenceField)}
      ${section('figure', 'Figure', figureField)}
      ${section('library', 'Library Item', libraryField)}
      ${section('mask', 'Mask / Intersection', maskField
        + (inheritedAssignment
          ? `<p class="hint">Part of ${inheritedAssignment.kind === 'mask'
            ? 'mask' : 'Intersection'} group `
            + `${escapeHtml(scene.nodes[inheritedAssignment.modifierId].name)}`
            + ` → ${escapeHtml(scene.nodes[inheritedAssignment.targetId].name)}</p>`
          : '')
        + (maskedBy.length
          ? `<p class="hint">Masked by: ${maskedBy.map(escapeHtml).join(', ')}</p>` : '')
        + (intersectedBy.length
          ? `<p class="hint">Intersection by: ${intersectedBy.map(escapeHtml).join(', ')}</p>` : ''))}
      ${section('actions', 'Actions',
        wallInButton + bakeButtons + unionButton + cleanupButton)}
      ${section('pivot', 'Pivot', pivotFields())}`;
    const bindVector = (selector, apply) => {
      this.querySelectorAll(selector).forEach((input) => {
        input.addEventListener('change', () => {
          const value = Number.parseFloat(input.value);
          if (!Number.isFinite(value)) {
            this.render();
            return;
          }
          const axis = Number(input.dataset.rotationAxis);
          apply(axis, value);
        });
      });
    };
    this.querySelectorAll('[data-position-axis]').forEach((input) => {
      input.addEventListener('change', () => {
        const value = parseLen(input.value);
        if (value === null) { this.render(); return; }
        const position = [...node.position];
        position[Number(input.dataset.positionAxis)] = value;
        store.setNodeTransform(node.id, { position });
      });
    });
    bindVector('[data-rotation-axis]', (axis, value) => {
      const rotationDeg = [...node.rotationDeg];
      rotationDeg[axis] = value;
      store.setNodeTransform(node.id, { rotationDeg });
    });
    this.querySelector('[data-library-variant]')
      ?.addEventListener('change', (event) => {
        store.setLibraryVariant(node.id, event.target.value);
        event.target.blur();
      });
    this.querySelector('[data-mask-for]')?.addEventListener('change', (event) => {
      store.setMaskFor(node.id, event.target.value || null);
      event.target.blur();
    });
    this.querySelector('[data-bake-mask]')?.addEventListener('click', () => {
      store.bakeMask(node.id);
    });
    this.querySelector('[data-bake-all-masks]')?.addEventListener('click', () => {
      store.bakeAllMasks(node.id);
    });
    this.querySelector('[data-intersect-for]')?.addEventListener('change', (event) => {
      store.setIntersectFor(node.id, event.target.value || null);
      event.target.blur();
    });
    this.querySelector('[data-bake-intersection]')?.addEventListener('click', () => {
      store.bakeIntersection(node.id);
    });
    this.querySelector('[data-bake-all-intersections]')?.addEventListener('click', () => {
      store.bakeAllIntersections(node.id);
    });
    bindUnion();
    bindCleanup();
    bindWallIn();
    this.querySelector('[data-node-name]')?.addEventListener('change', (event) => {
      // Store trims/refuses empty; show the resulting name either
      // way (success may have trimmed, refusal reverts).
      store.renameNode(node.id, event.target.value);
      event.target.value = store.scene.nodes[node.id]?.name ?? '';
    });
    this.querySelector('[data-visibility]')?.addEventListener('change', (event) => {
      store.setVisibility(node.id, event.target.value);
      event.target.blur();
    });
    // Locking deselects the node (locked = unselectable), so the
    // inspector empties; unlock from the Scene list padlock.
    this.querySelector('[data-node-locked]')
      ?.addEventListener('change', (event) => {
        store.setLocked(node.id, event.target.checked);
      });
    this.querySelectorAll('[data-primitive-segments]').forEach((input) => {
      input.addEventListener('change', () => {
        const field = input.dataset.primitiveSegments;
        store.setPrimitiveSegments(
          node.id, { [field]: Number.parseFloat(input.value) },
        );
        // Show the applied (clamped) count, or revert on refusal.
        const applied = normalizePrimitiveParams(
          store.scene.nodes[node.id]?.primitive,
        );
        if (applied) input.value = String(applied[field]);
      });
    });
    bindDimensions();
    bindScale();
    bindRotation();
    bindPivot();
    bindMoveButtons();
    bindMaterial();
    bindSections();
    this.querySelector('[data-figure-height]')
      ?.addEventListener('change', (event) => {
        const value = parseLen(event.target.value);
        if (value !== null && store.setFigureHeight(node.id, value)) {
          event.target.value = fmtLen(store.scene.nodes[node.id].height);
        } else {
          event.target.value = fmtLen(store.scene.nodes[node.id]?.height ?? node.height);
        }
      });
    this.querySelector('[data-figure-height-reset]')
      ?.addEventListener('click', () => store.resetFigureHeight(node.id));
    if (node.kind === 'reference') this.wireReference(node);
    restoreFocus();
  }

  wireReference(node) {
    const store = this._store;
    this.querySelector('[data-ref-replace]').addEventListener('change', async (event) => {
      const [file] = event.detail.files;
      if (!file) {
        store.recordDiagnostic('Reference image', 'success',
          'replace cancelled');
        return;
      }
      store.setStatus(
        `Reference image: selected ${file.name}, reading…`);
      store.recordDiagnostic('Reference image', 'success',
        `replace selected ${file.name} (${file.size} bytes), reading`);
      try {
        const { image, aspect } = await loadReferenceImageFile(file);
        store.recordDiagnostic('Reference image', 'success',
          `loaded ${file.name}, applying to ${node.name}`);
        store.updateReference(node.id, { image, aspect, crop: null });
        store.setStatus(`Replaced image on ${node.name} (width kept, height refit)`);
        store.recordDiagnostic('Reference image', 'success',
          `replaced image on ${node.name} with ${file.name}`);
      } catch (error) {
        store.setStatus(`Reference image failed: ${error.message}`);
        store.recordDiagnostic('Reference image', 'failed',
          `${file.name} ${error.message}`);
      }
    });
    this.querySelector('[data-ref-width]').addEventListener('change', (event) => {
      const value = parseLengthToMetres(event.target.value, store.unitSystem);
      if (value !== null && value > 0) {
        store.updateReference(node.id, { width: value });
        event.target.value = formatLength(value, store.unitSystem);
      } else event.target.value = formatLength(node.width, store.unitSystem);
    });
    // Opacity streams transiently during the drag; history is begun
    // once, on the first input, so the whole drag is one undo step.
    let opacityHistoryBegun = false;
    const opacitySlider = this.querySelector('[data-ref-opacity]');
    opacitySlider.addEventListener('input', () => {
      if (!opacityHistoryBegun) {
        store.beginHistory();
        opacityHistoryBegun = true;
      }
      const value = Number.parseFloat(opacitySlider.value);
      this.querySelector('[data-ref-opacity-out]').textContent =
        `${Math.round(value * 100)}%`;
      store.updateReference(node.id, { opacity: value }, { transient: true });
    });
    opacitySlider.addEventListener('change', () => { opacityHistoryBegun = false; });
    const select = (selector, field, label) => {
      this.querySelector(selector).addEventListener('change', (event) => {
        store.updateReference(node.id, { [field]: event.target.value });
        store.setStatus(`${node.name}: ${label} ${event.target.value}`);
      });
    };
    select('[data-ref-depth]', 'depth', 'depth');
    select('[data-ref-side]', 'side', 'side');
    const toggle = (selector, field, label) => {
      this.querySelector(selector).addEventListener('change', (event) => {
        store.updateReference(node.id, { [field]: event.target.checked });
        store.setStatus(`${node.name}: ${label} ${event.target.checked ? 'on' : 'off'}`);
      });
    };
    toggle('[data-ref-perspective]', 'showInPerspective', 'show in Perspective');
    toggle('[data-ref-flip-h]', 'flipH', 'flip horizontal');
    toggle('[data-ref-flip-v]', 'flipV', 'flip vertical');
    this.wireCrop(node);
    this.querySelectorAll('[data-ref-align]').forEach((button) => {
      button.addEventListener('click', () => {
        store.alignReference(node.id, button.dataset.refAlign);
      });
    });
  }

  // Crop preview: drag the rectangle to move it, corners to resize.
  // Streams transient updates (plane follows live), history begun
  // once at drag start so the whole drag is one undo step. Numeric
  // % fields commit on change. Apply bakes pixels via canvas.
  wireCrop(node) {
    const store = this._store;
    const preview = this.querySelector('[data-crop-preview]');
    if (!preview) return;
    const rectEl = preview.querySelector('[data-crop-rect]');
    const current = () => normalizeCrop(store.scene.nodes[node.id]?.crop)
      ?? { left: 0, top: 0, right: 1, bottom: 1 };
    const paint = (crop) => {
      rectEl.style.left = `${crop.left * 100}%`;
      rectEl.style.top = `${crop.top * 100}%`;
      rectEl.style.width = `${(crop.right - crop.left) * 100}%`;
      rectEl.style.height = `${(crop.bottom - crop.top) * 100}%`;
      this.querySelectorAll('[data-crop-edge]').forEach((input) => {
        input.value = String(Math.round(crop[input.dataset.cropEdge] * 1000) / 10);
      });
    };
    preview.addEventListener('pointerdown', (event) => {
      const handle = event.target.dataset?.cropHandle ?? null;
      if (!handle && event.target !== rectEl) return;
      event.preventDefault();
      const box = preview.getBoundingClientRect();
      const start = current();
      const startX = (event.clientX - box.left) / box.width;
      const startY = (event.clientY - box.top) / box.height;
      let historyBegun = false;
      this._cropDragging = true;
      preview.setPointerCapture(event.pointerId);
      const move = (moveEvent) => {
        const dx = (moveEvent.clientX - box.left) / box.width - startX;
        const dy = (moveEvent.clientY - box.top) / box.height - startY;
        const next = { ...start };
        if (!handle) {
          const w = start.right - start.left;
          const h = start.bottom - start.top;
          next.left = Math.min(Math.max(start.left + dx, 0), 1 - w);
          next.top = Math.min(Math.max(start.top + dy, 0), 1 - h);
          next.right = next.left + w;
          next.bottom = next.top + h;
        } else {
          if (handle.includes('w')) next.left = start.left + dx;
          if (handle.includes('e')) next.right = start.right + dx;
          if (handle.includes('n')) next.top = start.top + dy;
          if (handle.includes('s')) next.bottom = start.bottom + dy;
        }
        const crop = normalizeCrop(next);
        if (!historyBegun) { store.beginHistory(); historyBegun = true; }
        store.setReferenceCrop(node.id, crop, { transient: true });
        paint(crop ?? { left: 0, top: 0, right: 1, bottom: 1 });
      };
      const up = () => {
        preview.removeEventListener('pointermove', move);
        preview.removeEventListener('pointerup', up);
        preview.removeEventListener('pointercancel', up);
        this._cropDragging = false;
        this.render(); // refresh Apply/Reset enabled state
      };
      preview.addEventListener('pointermove', move);
      preview.addEventListener('pointerup', up);
      preview.addEventListener('pointercancel', up);
    });
    this.querySelectorAll('[data-crop-edge]').forEach((input) => {
      input.addEventListener('change', () => {
        const value = Number.parseFloat(input.value);
        if (!Number.isFinite(value)) { this.render(); return; }
        const next = { ...current(), [input.dataset.cropEdge]: value / 100 };
        store.setReferenceCrop(node.id, next);
      });
    });
    this.querySelector('[data-crop-reset]')?.addEventListener('click', () => {
      store.resetReferenceCrop(node.id);
    });
    this.querySelector('[data-crop-apply]')?.addEventListener('click', async () => {
      const live = store.scene.nodes[node.id];
      if (!live || !normalizeCrop(live.crop)) return;
      try {
        const baked = await cropReferenceImage(live);
        store.applyReferenceCrop(node.id, baked);
      } catch (error) {
        store.setStatus(`Apply crop failed: ${error.message}`);
      }
    });
  }
}
