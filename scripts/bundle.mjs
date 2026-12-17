// Zero-dependency single-file bundler for the Try-It Space.
//
// The Space must run the *identical* code as the GitHub Pages build, so
// instead of maintaining a parallel implementation this script inlines
// index.html + css/style.css + every ES module reachable from
// src/main.js into dist/sed-single.html. The import map is kept as-is,
// so Three.js still loads from the pinned CDN.
//
// Approach: each module is wrapped in its own function scope behind a
// tiny require/exports shim (imports become __require calls, exports
// become the factory's return value). Wrapping — rather than plain
// concatenation — means duplicate top-level names across modules
// (clamp, cross, escapeHtml, styles, ...) cannot collide, and module
// evaluation order follows the import graph exactly like native ESM.
//
// Supported syntax (anything else fails loudly):
//   import './x.js';                       (side-effect)
//   import { a, b as c } from './x.js';    (named, may span lines)
//   import * as ns from './x.js';          (namespace)
//   import * as THREE from 'three';        (only external allowed)
//   export const/let/var/function/class NAME ...
//   export { a, b as c };
// Rejected: default imports/exports, re-exports (export ... from),
// export *, dynamic import(), import.meta, bare specifiers other than
// 'three', import cycles, and importing a name the target module does
// not export.
//
// Output is byte-deterministic for identical input: modules are emitted
// in depth-first post-order following import order, with no timestamps.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const EXTERNAL = 'three';

// import <clause> from '<spec>';  |  import '<spec>';
const IMPORT_RE =
  /^[ \t]*import[ \t]+(?:([^'";]+?)[ \t]+from[ \t]+)?(['"])([^'"]+)\2[ \t]*;?[ \t]*$/gm;
// export const NAME / export class NAME / export function NAME ...
const EXPORT_DECL_RE =
  /^[ \t]*export[ \t]+(const|let|var|function|class|async[ \t]+function)[ \t]+([A-Za-z_$][\w$]*)/gm;
// export { a, b as c };
const EXPORT_LIST_RE = /^[ \t]*export[ \t]*\{([^}]*)\}[ \t]*;?[ \t]*$/gm;

const fail = (message) => {
  throw new Error(`bundle: ${message}`);
};

const parseNameList = (text, context) => text
  .split(',')
  .map((part) => part.trim())
  .filter(Boolean)
  .map((part) => {
    const match = part.match(/^([A-Za-z_$][\w$]*)(?:[ \t]+as[ \t]+([A-Za-z_$][\w$]*))?$/);
    if (!match) fail(`unsupported name "${part}" in ${context}`);
    return { name: match[1], alias: match[2] ?? match[1] };
  });

// Parse one module: returns its imports, exported names, and the body
// with import/export syntax rewritten for the shim.
export const parseModule = (id, source) => {
  // (Anchored so prose like "a native import (winding...)" in comments
  // does not false-positive.)
  if (/(^|[=(:,;]|\bawait[ \t]+|\breturn[ \t]+)import[ \t]*\(/m.test(source)) {
    fail(`${id}: dynamic import() is not supported`);
  }
  if (/\bimport\.meta\b/.test(source)) {
    fail(`${id}: import.meta is not supported`);
  }
  if (/^[ \t]*export[ \t]+default\b/m.test(source)) {
    fail(`${id}: default exports are not supported`);
  }
  if (/^[ \t]*export[ \t]*\*/m.test(source)) {
    fail(`${id}: export * is not supported`);
  }
  if (/^[ \t]*export[ \t]*\{[^}]*\}[ \t]+from\b/m.test(source)) {
    fail(`${id}: re-exports (export ... from) are not supported`);
  }

  const imports = [];
  let body = source.replace(IMPORT_RE, (whole, clause, _quote, specifier) => {
    if (!clause) {
      imports.push({ specifier, kind: 'side-effect' });
      return `__require(${JSON.stringify(specifier)});`;
    }
    const trimmed = clause.trim();
    const namespace = trimmed.match(/^\*[ \t]+as[ \t]+([A-Za-z_$][\w$]*)$/);
    if (namespace) {
      imports.push({ specifier, kind: 'namespace', alias: namespace[1] });
      return `const ${namespace[1]} = __require(${JSON.stringify(specifier)});`;
    }
    const named = trimmed.match(/^\{([\s\S]*)\}$/);
    if (named) {
      const names = parseNameList(named[1], `${id} import from '${specifier}'`);
      imports.push({ specifier, kind: 'named', names });
      const pattern = names
        .map(({ name, alias }) => (name === alias ? name : `${name}: ${alias}`))
        .join(', ');
      return `const { ${pattern} } = __require(${JSON.stringify(specifier)});`;
    }
    fail(`${id}: unsupported import clause "${trimmed}" `
      + '(default and mixed imports are not supported)');
    return whole;
  });
  // Any import statement the regex could not handle must not slip
  // through into the bundle.
  if (/^[ \t]*import[ \t'"]/m.test(body)) {
    fail(`${id}: unparseable import statement`);
  }

  const exportsMap = new Map(); // exported name -> local name
  body = body.replace(EXPORT_DECL_RE, (_whole, kind, name) => {
    if (exportsMap.has(name)) fail(`${id}: duplicate export "${name}"`);
    exportsMap.set(name, name);
    return `${kind} ${name}`;
  });
  body = body.replace(EXPORT_LIST_RE, (_whole, list) => {
    for (const { name, alias } of parseNameList(list, `${id} export list`)) {
      if (exportsMap.has(alias)) fail(`${id}: duplicate export "${alias}"`);
      exportsMap.set(alias, name);
    }
    return '';
  });
  if (/^[ \t]*export[ \t{]/m.test(body)) {
    fail(`${id}: unparseable export statement`);
  }

  return { id, imports, exports: exportsMap, body };
};

// Resolve a relative specifier against the importing module id.
// Ids are POSIX-style paths relative to the project root.
const resolveSpecifier = (fromId, specifier) => {
  const parts = fromId.split('/').slice(0, -1);
  for (const part of specifier.split('/')) {
    if (part === '.' || part === '') continue;
    if (part === '..') {
      if (!parts.length) fail(`${fromId}: '${specifier}' escapes the project root`);
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join('/');
};

// Walk the module graph from the entry, returning modules in
// depth-first post-order (dependencies first). readModule(id) must
// return the module source text.
export const collectModules = (entryId, readModule) => {
  const modules = new Map();
  const state = new Map(); // id -> 'visiting' | 'done'
  const order = [];
  const stack = [];

  const visit = (id) => {
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'visiting') {
      const cycle = [...stack.slice(stack.indexOf(id)), id].join(' -> ');
      fail(`import cycle detected: ${cycle}`);
    }
    state.set(id, 'visiting');
    stack.push(id);

    let source;
    try {
      source = readModule(id);
    } catch {
      fail(`cannot read module "${id}"`);
    }
    const parsed = parseModule(id, source);
    modules.set(id, parsed);

    for (const imp of parsed.imports) {
      if (imp.specifier === EXTERNAL) {
        imp.resolved = EXTERNAL;
        continue;
      }
      if (!imp.specifier.startsWith('./') && !imp.specifier.startsWith('../')) {
        fail(`${id}: bare specifier '${imp.specifier}' is not supported `
          + `(only '${EXTERNAL}' may be external)`);
      }
      imp.resolved = resolveSpecifier(id, imp.specifier);
      visit(imp.resolved);
    }

    stack.pop();
    state.set(id, 'done');
    order.push(parsed);
  };

  visit(entryId);

  // Every imported name must actually be exported by its module, and
  // module bodies must reference resolved ids in their __require calls.
  for (const mod of order) {
    for (const imp of mod.imports) {
      if (imp.resolved === EXTERNAL) continue;
      if (imp.kind === 'named') {
        const target = modules.get(imp.resolved);
        for (const { name } of imp.names) {
          if (!target.exports.has(name)) {
            fail(`${mod.id}: '${imp.specifier}' does not export "${name}"`);
          }
        }
      }
      mod.body = mod.body.split(
        `__require(${JSON.stringify(imp.specifier)})`,
      ).join(`__require(${JSON.stringify(imp.resolved)})`);
    }
  }

  return order;
};

const escapeInline = (text, tag) => text.split(`</${tag}`).join(`<\\/${tag}`);

export const renderBundleScript = (modules, entryId) => {
  const chunks = [
    `import * as __THREE from '${EXTERNAL}';`,
    'const __factories = new Map();',
    'const __cache = new Map();',
    'const __define = (id, factory) => __factories.set(id, factory);',
    'const __require = (id) => {',
    `  if (id === '${EXTERNAL}') return __THREE;`,
    '  if (__cache.has(id)) return __cache.get(id);',
    '  const exports = __factories.get(id)(__require);',
    '  __cache.set(id, exports);',
    '  return exports;',
    '};',
  ];
  for (const mod of modules) {
    const returns = [...mod.exports.entries()]
      .map(([exported, local]) => (exported === local
        ? exported
        : `${exported}: ${local}`))
      .join(', ');
    chunks.push(
      `__define(${JSON.stringify(mod.id)}, (__require) => {`,
      escapeInline(mod.body.replace(/\s+$/, ''), 'script'),
      `return { ${returns} };`,
      '});',
    );
  }
  chunks.push(`__require(${JSON.stringify(entryId)});`);
  return chunks.join('\n');
};

// Build the single-file HTML. rootDir is the project root containing
// index.html, css/style.css and src/main.js.
export const buildBundle = ({ rootDir }) => {
  const read = (relPath) => readFileSync(join(rootDir, ...relPath.split('/')), 'utf8');
  const indexHtml = read('index.html');
  const css = read('css/style.css');
  const versionMatch = read('src/version.js')
    .match(/export[ \t]+const[ \t]+VERSION[ \t]*=[ \t]*'([^']+)'/);
  if (!versionMatch) fail('could not read VERSION from src/version.js');
  const version = versionMatch[1];

  const entryId = 'src/main.js';
  const modules = collectModules(entryId, read);
  const script = renderBundleScript(modules, entryId);

  let html = indexHtml.replace(
    /[ \t]*<link[ \t]+rel="stylesheet"[ \t]+href="css\/style\.css">[ \t]*\n/,
    () => `  <style>\n${escapeInline(css.replace(/\s+$/, ''), 'style')}\n  </style>\n`,
  );
  if (html === indexHtml) fail('index.html: stylesheet link not found');
  const withScript = html.replace(
    /[ \t]*<script[ \t]+type="module"[ \t]+src="src\/main\.js"><\/script>[ \t]*\n/,
    () => `  <script type="module">\n${script}\n  </script>\n`,
  );
  if (withScript === html) fail('index.html: module script tag not found');
  html = withScript;

  const banner = `<!-- Generated by scripts/bundle.mjs from the SED source `
    + `(v${version}) — do not edit. Identical code to the GitHub Pages `
    + 'build; Three.js loads from the pinned CDN via the import map. -->\n';
  return { html: banner + html, version, moduleCount: modules.length };
};

const main = () => {
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const { html, version, moduleCount } = buildBundle({ rootDir });
  const outPath = join(rootDir, 'dist', 'sed-single.html');
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, html);
  const rel = relative(rootDir, outPath).split(sep).join('/');
  console.log(`bundled ${moduleCount} modules (v${version}) -> ${rel} `
    + `(${Buffer.byteLength(html)} bytes)`);
};

if (process.argv[1]
  && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
