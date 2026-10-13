// No name used that was never declared or imported.
//
// The Svelte compiler accepts `{#if canEdit}` when no `canEdit` exists — it
// reads it as a global, and the page throws (or quietly misbehaves) at run
// time. This compiles every component and every module under src/, walks the
// output, and fails on any free identifier that isn't a real browser global.
//
//   node scripts/undeclared.test.mjs
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile, compileModule } from 'svelte/compiler';
import * as acorn from 'acorn';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));

const GLOBALS = new Set(`
window self globalThis document navigator location history screen console performance crypto
localStorage sessionStorage indexedDB IDBKeyRange caches
setTimeout clearTimeout setInterval clearInterval requestAnimationFrame cancelAnimationFrame requestIdleCallback cancelIdleCallback queueMicrotask structuredClone
fetch Request Response Headers URL URLSearchParams Blob File FileReader FormData AbortController AbortSignal WebSocket Worker BroadcastChannel EventSource
Event CustomEvent KeyboardEvent MouseEvent PointerEvent TouchEvent FocusEvent InputEvent ErrorEvent PromiseRejectionEvent StorageEvent MessageEvent
Node Element HTMLElement HTMLInputElement HTMLTextAreaElement HTMLSelectElement HTMLButtonElement HTMLCanvasElement HTMLImageElement HTMLAnchorElement HTMLFormElement SVGElement DocumentFragment Text
getComputedStyle matchMedia getSelection scrollTo scrollBy innerWidth innerHeight outerWidth devicePixelRatio visualViewport alert confirm prompt open close print focus blur
Image Audio createImageBitmap ImageBitmap OffscreenCanvas DOMParser XMLSerializer DOMRect DOMException
ResizeObserver IntersectionObserver MutationObserver PerformanceObserver
Notification PushManager ServiceWorker ServiceWorkerRegistration speechSynthesis SpeechSynthesisUtterance SpeechRecognition webkitSpeechRecognition
TextEncoder TextDecoder atob btoa encodeURIComponent decodeURIComponent encodeURI decodeURI escape unescape isNaN isFinite parseInt parseFloat
Math Date JSON Number String Boolean Array Object Symbol BigInt RegExp Promise Proxy Reflect Function Intl
Map Set WeakMap WeakSet WeakRef FinalizationRegistry ArrayBuffer SharedArrayBuffer DataView Atomics
Uint8Array Uint8ClampedArray Int8Array Uint16Array Int16Array Uint32Array Int32Array Float32Array Float64Array BigInt64Array BigUint64Array
Error TypeError RangeError SyntaxError ReferenceError EvalError URIError AggregateError
undefined NaN Infinity eval arguments import
`.trim().split(/\s+/));

// ── A small scope walker over ESTree ──────────────────────────────────────
function declarePattern(p, scope) {
  if (!p) return;
  switch (p.type) {
    case 'Identifier': scope.add(p.name); break;
    case 'ObjectPattern': for (const prop of p.properties) declarePattern(prop.type === 'RestElement' ? prop.argument : prop.value, scope); break;
    case 'ArrayPattern': for (const el of p.elements) declarePattern(el, scope); break;
    case 'RestElement': declarePattern(p.argument, scope); break;
    case 'AssignmentPattern': declarePattern(p.left, scope); break;
  }
}
// Hoist declarations of a block/program body into its scope first (functions, var, let/const, classes, imports).
function hoist(body, scope) {
  for (const st of body) {
    if (!st) continue;
    const s = st.type === 'ExportNamedDeclaration' || st.type === 'ExportDefaultDeclaration' ? st.declaration : st;
    if (!s) continue;
    if (s.type === 'FunctionDeclaration' && s.id) scope.add(s.id.name);
    else if (s.type === 'ClassDeclaration' && s.id) scope.add(s.id.name);
    else if (s.type === 'VariableDeclaration') for (const d of s.declarations) declarePattern(d.id, scope);
    else if (s.type === 'ImportDeclaration') for (const sp of s.specifiers) scope.add(sp.local.name);
  }
}

function freeNames(ast) {
  const free = new Map();   // name → first position
  const stack = [new Set()];
  const declared = (n) => stack.some((s) => s.has(n));
  const visit = (node, parent, key) => {
    if (!node || typeof node.type !== 'string') return;
    switch (node.type) {
      case 'Program': hoist(node.body, stack[stack.length - 1]); for (const st of node.body) visit(st, node, 'body'); return;
      case 'BlockStatement': case 'StaticBlock': {
        stack.push(new Set()); hoist(node.body, stack[stack.length - 1]);
        for (const st of node.body) visit(st, node, 'body'); stack.pop(); return;
      }
      case 'FunctionDeclaration': case 'FunctionExpression': case 'ArrowFunctionExpression': {
        const sc = new Set();
        if (node.type === 'FunctionExpression' && node.id) sc.add(node.id.name);
        for (const p of node.params) declarePattern(p, sc);
        stack.push(sc);
        for (const p of node.params) visitPattern(p);
        if (node.body.type === 'BlockStatement') { hoist(node.body.body, sc); for (const st of node.body.body) visit(st, node.body, 'body'); }
        else visit(node.body, node, 'body');
        stack.pop(); return;
      }
      case 'ClassDeclaration': case 'ClassExpression': {
        const sc = new Set(); if (node.id) sc.add(node.id.name); stack.push(sc);
        if (node.superClass) visit(node.superClass, node, 'superClass');
        for (const m of node.body.body) { if (m.computed) visit(m.key, m, 'key'); if (m.value) visit(m.value, m, 'value'); }
        stack.pop(); return;
      }
      case 'CatchClause': { const sc = new Set(); declarePattern(node.param, sc); stack.push(sc); visit(node.body, node, 'body'); stack.pop(); return; }
      case 'ForStatement': case 'ForInStatement': case 'ForOfStatement': {
        const sc = new Set(); stack.push(sc);
        const init = node.init || node.left;
        if (init && init.type === 'VariableDeclaration') for (const d of init.declarations) declarePattern(d.id, sc);
        for (const k of ['init', 'left', 'test', 'update', 'right', 'body']) if (node[k]) visit(node[k], node, k);
        stack.pop(); return;
      }
      case 'VariableDeclarator': visitPattern(node.id); if (node.init) visit(node.init, node, 'init'); return;
      case 'ImportDeclaration': return;
      case 'MemberExpression': visit(node.object, node, 'object'); if (node.computed) visit(node.property, node, 'property'); return;
      case 'Property': if (node.computed) visit(node.key, node, 'key'); if (!(parent && parent.type === 'ObjectPattern')) visit(node.value, node, 'value'); return;
      case 'MethodDefinition': case 'PropertyDefinition': if (node.computed) visit(node.key, node, 'key'); if (node.value) visit(node.value, node, 'value'); return;
      case 'LabeledStatement': visit(node.body, node, 'body'); return;
      case 'BreakStatement': case 'ContinueStatement': return;
      case 'ExportSpecifier': return;
      case 'MetaProperty': return;
      case 'Identifier': {
        if (!declared(node.name) && !GLOBALS.has(node.name) && !free.has(node.name)) free.set(node.name, node.start);
        return;
      }
    }
    for (const k of Object.keys(node)) {
      if (k === 'type' || k === 'start' || k === 'end' || k === 'loc' || k === 'range') continue;
      const v = node[k];
      if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') visit(c, node, k); }
      else if (v && typeof v.type === 'string') visit(v, node, k);
    }
  };
  // Patterns: only default values and computed keys are references.
  const visitPattern = (p) => {
    if (!p) return;
    if (p.type === 'AssignmentPattern') { visitPattern(p.left); visit(p.right, p, 'right'); }
    else if (p.type === 'ObjectPattern') for (const prop of p.properties) { if (prop.type === 'RestElement') visitPattern(prop.argument); else { if (prop.computed) visit(prop.key, prop, 'key'); visitPattern(prop.value); } }
    else if (p.type === 'ArrayPattern') for (const el of p.elements) visitPattern(el);
    else if (p.type === 'RestElement') visitPattern(p.argument);
    else if (p.type === 'MemberExpression') visit(p, null, '');
  };
  visit(ast, null, '');
  return free;
}

function walkDir(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walkDir(p, out);
    else if (/\.(svelte|svelte\.js)$/.test(f)) out.push(p);
  }
  return out;
}

let pass = 0;
const failures = [];
for (const file of walkDir(SRC)) {
  const rel = relative(SRC, file).replace(/\\/g, '/');
  const src = readFileSync(file, 'utf8');
  let js;
  try {
    js = file.endsWith('.svelte') ? compile(src, { filename: rel, generate: 'client', dev: false }).js.code : compileModule(src, { filename: rel, generate: 'client' }).js.code;
  } catch (e) { failures.push(`${rel}: does not compile — ${String(e.message).split('\n')[0]}`); continue; }
  const ast = acorn.parse(js, { ecmaVersion: 'latest', sourceType: 'module' });
  const free = [...freeNames(ast).keys()].filter((n) => !n.startsWith('$$'));
  if (free.length) failures.push(`${rel}: never declared — ${free.join(', ')}`);
  else pass++;
}

console.log(`undeclared: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
