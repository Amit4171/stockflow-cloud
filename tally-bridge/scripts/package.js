#!/usr/bin/env node
// Builds a self-contained bridge folder (dist/stockflow-tally-bridge) that can
// be zipped and copied to the customer's PC: the program, the shared Tally
// XML helpers, the installer scripts and an example config. Node.js 18+ must
// be installed on that PC (see installer/README.md).

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'dist', 'stockflow-tally-bridge');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'src', 'shared'), { recursive: true });

for (const f of fs.readdirSync(path.join(root, 'src'))) {
  if (f.endsWith('.js')) fs.copyFileSync(path.join(root, 'src', f), path.join(out, 'src', f));
}
fs.copyFileSync(path.join(root, '..', 'shared', 'utilities', 'tallyXml.js'), path.join(out, 'src', 'shared', 'tallyXml.js'));
fs.cpSync(path.join(root, 'installer'), path.join(out, 'installer'), { recursive: true });
fs.cpSync(path.join(root, 'config'), path.join(out, 'config'), { recursive: true });
fs.copyFileSync(path.join(root, 'scripts', 'fake-tally.js'), path.join(out, 'fake-tally.js'));
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
delete pkg.scripts.package;
delete pkg.scripts.test;
fs.writeFileSync(path.join(out, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
fs.copyFileSync(path.join(root, 'README.md'), path.join(out, 'README.md'));
// The packaged simulator script sits one level up from src/.
const sim = path.join(out, 'fake-tally.js');
fs.writeFileSync(sim, fs.readFileSync(sim, 'utf8').replace(/\.\.\/src\//g, './src/'));
console.log(`Bridge packaged in ${out}`);
