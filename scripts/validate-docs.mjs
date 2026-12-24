import fs from 'node:fs';
import path from 'node:path';

/**
 * Phase 0 validation profile `doc-link-check`:
 * Verifies relative Markdown links and Phase 0-6 8-section structure.
 */

const repoRoot = process.cwd();

function walkMd(dirPath) {
  const out = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkMd(full));
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      out.push(full);
    }
  }
  return out;
}

const files = [
  path.join(repoRoot, 'README.md'),
  ...walkMd(path.join(repoRoot, 'docs')),
  ...walkMd(path.join(repoRoot, 'reports')),
].filter((f) => fs.existsSync(f));

const linkRegex = /\[[^\]]+\]\(([^)#\s]+)(?:#[^)\s]*)?\)/g;
let totalLinks = 0;
const broken = [];

for (const file of files) {
  const dir = path.dirname(file);
  const content = fs.readFileSync(file, 'utf8');
  for (const match of content.matchAll(linkRegex)) {
    const target = match[1];
    if (/^https?:\/\/|^mailto:/i.test(target)) continue;
    totalLinks++;
    const resolved = path.resolve(dir, target);
    if (!fs.existsSync(resolved)) {
      broken.push(`${path.relative(repoRoot, file)} -> ${target}`);
    }
  }
}

const requiredSections = [
  '## 1. Objective',
  '## 2. Scope',
  '## 3. Dependencies',
  '## 4. Deliverables',
  '## 5. Acceptance Criteria',
  '## 6. Security Gates',
  '## 7. Test Strategy',
  '## 8. Exit Criteria',
];

const phaseDir = path.join(repoRoot, 'docs', 'planning', 'phases');
const phaseFiles = fs.readdirSync(phaseDir).filter((n) => /^PHASE-\d+-SPEC\.md$/.test(n)).sort();
const missingSections = [];

for (const pf of phaseFiles) {
  const content = fs.readFileSync(path.join(phaseDir, pf), 'utf8');
  for (const sec of requiredSections) {
    if (!content.includes(sec)) {
      missingSections.push(`${pf} missing ${sec}`);
    }
  }
}

console.log(`doc-link-check: files=${files.length} links=${totalLinks} broken=${broken.length} phaseSpecs=${phaseFiles.length} missingSections=${missingSections.length}`);
if (broken.length > 0 || missingSections.length > 0) {
  for (const b of broken) console.error(`BROKEN_LINK: ${b}`);
  for (const m of missingSections) console.error(`MISSING_SECTION: ${m}`);
  process.exit(1);
}
