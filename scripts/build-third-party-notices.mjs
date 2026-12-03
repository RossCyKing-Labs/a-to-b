/**
 * Regenerates public/third-party-notices.txt: the licence text of every
 * third-party package whose code ships to the browser (bundled JS + wasm).
 *
 * Apache-2.0 (pdf.js, jSquash, qpdf) and MIT/BSD/zlib components require the
 * licence and copyright notices to accompany redistributed copies; minified
 * bundles strip most of them, so we serve them at /third-party-notices.txt.
 *
 * Run after changing browser-side dependencies:  node scripts/build-third-party-notices.mjs
 */
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
// Resolve a package's root directory (some packages don't export ./package.json,
// so resolve the entry point and walk up to the matching package.json).
const pkgDir = (name, from) => {
  const opts = from ? { paths: [pkgDir(from)] } : undefined;
  let dir = path.dirname(realpathSync(require.resolve(name, opts)));
  while (dir !== path.dirname(dir)) {
    const pj = path.join(dir, 'package.json');
    if (existsSync(pj) && JSON.parse(readFileSync(pj, 'utf8')).name === name) return dir;
    dir = path.dirname(dir);
  }
  throw new Error(`could not locate ${name}`);
};

// [package, resolve-from (for transitive deps), extra licence files]
const SHIPPED = [
  ['react'],
  ['react-dom'],
  ['scheduler', 'react-dom'],
  ['pdf-lib'],
  ['@pdf-lib/standard-fonts', 'pdf-lib'],
  ['@pdf-lib/upng', 'pdf-lib'],
  ['pako', 'pdf-lib'],
  ['tslib', 'pdf-lib'],
  ['pdfjs-dist'],
  ['@jsquash/jpeg', null, ['codec/LICENSE.codec.md']],
  ['@neslinesli93/qpdf-wasm'],
];

// Components compiled into a wasm binary whose npm package ships no licence file.
const QPDF_NOTE = `The qpdf.wasm binary is a WebAssembly build of qpdf (https://qpdf.sourceforge.io/,
copyright Jay Berkenbilt and the qpdf contributors), licensed under the
Apache License, Version 2.0 (full text reproduced above under pdfjs-dist).
qpdf links zlib (copyright Jean-loup Gailly and Mark Adler,
zlib licence) and libjpeg: this software is based in part on the work of
the Independent JPEG Group.`;

const out = [
  'Third-party software notices for a → b (https://fromatob.app)',
  '',
  'a → b runs these open-source components in your browser. Their licences',
  'and copyright notices follow. a → b itself is licensed under Apache-2.0:',
  'https://github.com/RossCyKing-Labs/a-to-b/blob/main/LICENSE',
  '',
];

for (const [name, from, extra = []] of SHIPPED) {
  const dir = pkgDir(name, from);
  const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const files = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'license', ...extra]
    .map((f) => path.join(dir, f))
    .filter((f) => existsSync(f));
  out.push(
    '='.repeat(78),
    `${pkg.name}@${pkg.version}  (${pkg.license ?? 'see below'})`,
    '='.repeat(78),
  );
  if (name === '@neslinesli93/qpdf-wasm') {
    out.push(
      `npm wrapper licence: ${pkg.license}. ${pkg.author ? `Author: ${typeof pkg.author === 'string' ? pkg.author : pkg.author.name}.` : ''}`,
      '',
      QPDF_NOTE,
    );
  }
  for (const f of [...new Set(files)]) out.push('', readFileSync(f, 'utf8').trim());
  out.push('');
}

writeFileSync(new URL('../public/third-party-notices.txt', import.meta.url), out.join('\n') + '\n');
console.log(`wrote public/third-party-notices.txt (${SHIPPED.length} packages)`);
