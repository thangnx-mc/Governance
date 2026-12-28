import fs from 'node:fs';
import path from 'node:path';

/** Validation profile `doc-link-check`: required docs exist and relative Markdown links resolve. */
const repoRoot = process.cwd();
const required = ['README.md', ...['PRODUCT', 'ARCHITECTURE', 'DECISIONS', 'ENGINEERING', 'TASKS', 'PROGRESS'].map((n) => `docs/${n}.md`)];

function walkMd(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return walkMd(full);
    return e.isFile() && e.name.endsWith('.md') ? [full] : [];
  });
}

const missing = required.filter((f) => !fs.existsSync(path.join(repoRoot, f)));
const files = [path.join(repoRoot, 'README.md'), ...walkMd(path.join(repoRoot, 'docs')), ...walkMd(path.join(repoRoot, 'reports'))]
  .filter((f) => fs.existsSync(f));
const linkRegex = /\[[^\]]+\]\(([^)#\s]+)(?:#[^)\s]*)?\)/g;
let links = 0;
const broken = [];
for (const file of files) {
  for (const [, target] of fs.readFileSync(file, 'utf8').matchAll(linkRegex)) {
    if (/^(https?|mailto):/i.test(target)) continue;
    links++;
    if (!fs.existsSync(path.resolve(path.dirname(file), target))) broken.push(`${path.relative(repoRoot, file)} -> ${target}`);
  }
}
console.log(`doc-link-check: files=${files.length} links=${links} broken=${broken.length} missing=${missing.length}`);
for (const b of broken) console.error(`BROKEN_LINK: ${b}`);
for (const m of missing) console.error(`MISSING_DOC: ${m}`);
if (broken.length || missing.length) process.exit(1);
