// Validate the files served publicly without installing backend dependencies.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, relative, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../dist/', import.meta.url));
const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
assert.equal(config.outputDirectory, 'dist');
const headers = config.headers.find(rule => rule.source === '/(.*)').headers;
const csp = headers.find(h => h.key === 'Content-Security-Policy').value;
assert.match(csp, /(?:^|; )connect-src 'self' blob:(?:;|$)/);
assert.match(csp, /(?:^|; )frame-ancestors 'none'(?:;|$)/);

const files = new Set();
function scan(dir) {
  for (const entry of readdirSync(dir, {withFileTypes:true})) {
    const file = resolve(dir,entry.name);
    assert(!entry.name.startsWith('.') && !entry.isSymbolicLink(),file);
    if (entry.isDirectory()) {
      assert(['assets','fonts','intelligence','vendor'].includes(entry.name), file);
      scan(file);
      continue;
    }
    // Plain .js is allowed only for unmodified vendored libraries, which are pinned by integrity hash.
    const vendored = relative(root, dir) === 'vendor' && /\.js$/.test(entry.name);
    assert(entry.isFile() && (vendored || /\.(html|mjs|css|webp|svg|woff2?)$|-LICENSE\.txt$/.test(file)), file);
    assert(statSync(file).size > 0, file);
    files.add(file);
  }
}
scan(root);
for (const page of ['index.html','studio.html','sketch-inspector.html']) {
  assert(files.has(resolve(root,page)), 'Missing ' + page);
}
for (const file of files) {
  const ext = extname(file);
  if (!['.html','.css','.mjs'].includes(ext)) continue;
  const source = readFileSync(file,'utf8');
  if (ext === '.mjs') execFileSync(process.execPath,['--check',file]);
  const refs = ext === '.html' ? /(?:src|href)="([^"]+)"/g :
    ext === '.css' ? /url\(['"]?([^'")]+)['"]?\)/g :
    /(?:from\s+|import\s*\(?|new URL\()['"](\.\.?\/[^'"]+)['"]/g;
  for (const [,value] of source.matchAll(refs)) {
    const path = value.split(/[?#]/)[0];
    if (!path || path.startsWith('data:')) continue;
    assert(files.has(resolve(dirname(file),path.endsWith('/') ? path + 'index.html' : path)),relative(root,file) + ' missing or external asset ' + value);
  }
}
console.log('Verified ' + files.size + ' public files and their static references.');
