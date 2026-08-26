#!/usr/bin/env node
/**
 * Builds the standalone, single-file dist/calendar-event-extractor.html
 * by inlining pdf.js + SheetJS (base64-encoded, so no HTML-escaping
 * headaches) and the app's own CSS/JS into src/template.html.
 *
 * The result has zero external dependencies: it can be opened directly
 * from disk (file://) with no server, no network access, and no build
 * step required by the end user — only by you, the developer.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

function resolveDir(pkgJson) {
  return path.dirname(require.resolve(pkgJson));
}

const PDFJS_DIR = resolveDir('pdfjs-dist/package.json');
const XLSX_DIR = resolveDir('xlsx/package.json');

// pdf.js ships both a modern ESM build and a "legacy" classic-script (UMD)
// build. We deliberately use the legacy classic build: it can be inlined
// as a plain <script> tag and its worker as a plain (non-module) Worker,
// which is far more compatible with being opened as a local file:// page
// than ES module workers are.
const PDFJS_PATH = path.join(PDFJS_DIR, 'legacy/build/pdf.min.js');
const PDFWORKER_PATH = path.join(PDFJS_DIR, 'legacy/build/pdf.worker.min.js');
const XLSX_PATH = path.join(XLSX_DIR, 'dist/xlsx.full.min.js');

const templatePath = path.join(ROOT, 'src/template.html');
const appJsPath = path.join(ROOT, 'src/app.js');
const outDir = path.join(ROOT, 'dist');
const outPath = path.join(outDir, 'calendar-event-extractor.html');

function b64(filePath) {
  return fs.readFileSync(filePath).toString('base64');
}

for (const p of [PDFJS_PATH, PDFWORKER_PATH, XLSX_PATH]) {
  if (!fs.existsSync(p)) {
    console.error('Missing expected library file:', p);
    console.error('Did you run `npm install`?');
    process.exit(1);
  }
}

let html = fs.readFileSync(templatePath, 'utf8');
const appJs = fs.readFileSync(appJsPath, 'utf8');

// Use a function replacer so nothing in the base64/JS payloads is ever
// interpreted as a $-substitution pattern by String.prototype.replace.
html = html.replace('__PDFJS_B64__', () => b64(PDFJS_PATH));
html = html.replace('__PDFWORKER_B64__', () => b64(PDFWORKER_PATH));
html = html.replace('__XLSX_B64__', () => b64(XLSX_PATH));
html = html.replace('__APP_JS__', () => appJs);

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(outPath, html);
console.log('Built', path.relative(ROOT, outPath), '(' + (fs.statSync(outPath).size / 1024 / 1024).toFixed(2) + ' MB)');
