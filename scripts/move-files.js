#!/usr/bin/env node
// Moves backend source files and rewrites every relative require()/jest.mock()
// path that points at them, so a folder reorganisation can't leave a broken
// import behind. Used for the Stage 1 restructure; kept for future moves.
//
// Usage: node scripts/move-files.js moves.json
//   moves.json = { "backend/src/services/a.js": "backend/src/inventory/a.js", ... }
// Paths are relative to the repo root. Files are moved with `git mv`.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const moves = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const SCAN = ['backend/src', 'tests', 'scripts'];

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (full.endsWith('.js')) out.push(full);
  }
  return out;
}

const files = SCAN.flatMap((d) => walk(path.join(root, d)));
const fileSet = new Set(files);
const newPathOf = (abs) => {
  const rel = path.relative(root, abs).split(path.sep).join('/');
  return moves[rel] ? path.join(root, moves[rel]) : abs;
};

function resolveOld(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  for (const candidate of [base, `${base}.js`, path.join(base, 'index.js')]) {
    if (fileSet.has(candidate)) return candidate;
  }
  return null;
}

function rewrite(fromOld, fromNew, spec) {
  const target = resolveOld(fromOld, spec);
  if (!target) return spec; // not a project file (or a JSON file) - leave it alone
  const targetNew = newPathOf(target);
  let rel = path.relative(path.dirname(fromNew), targetNew).split(path.sep).join('/');
  if (spec.endsWith('/') || (!spec.endsWith('.js') && target.endsWith(`${path.sep}index.js`) && !spec.endsWith('index'))) {
    rel = rel.replace(/\/index\.js$/, '');
  }
  if (!spec.endsWith('.js')) rel = rel.replace(/\.js$/, '');
  if (!rel.startsWith('.')) rel = `./${rel}`;
  return rel;
}

const PATTERN = /((?:require|jest\.mock|jest\.requireActual)\(\s*)(['"])(\.{1,2}\/[^'"]+)\2/g;
let changed = 0;
for (const file of files) {
  const src = fs.readFileSync(file, 'utf8');
  const fileNew = newPathOf(file);
  const out = src.replace(PATTERN, (m, pre, q, spec) => `${pre}${q}${rewrite(file, fileNew, spec)}${q}`);
  if (out !== src) { fs.writeFileSync(file, out); changed += 1; }
}

for (const [from, to] of Object.entries(moves)) {
  fs.mkdirSync(path.join(root, path.dirname(to)), { recursive: true });
  execFileSync('git', ['mv', from, to], { cwd: root });
}
console.log(`moved ${Object.keys(moves).length} files, rewrote imports in ${changed}`);
