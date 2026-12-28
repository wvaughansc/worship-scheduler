// Round 17: fixed page text must not name real people, campuses, churches or
// teams. Real Planning Center data still shows at run time.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { POSITION_CATEGORIES } from '../engine/categories.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const PAGE_TEXT_FILES = [
  'index.html',
  'privacy.html',
  'terms.html',
  'js/app.js',
  'engine/rules-view.js',
  'engine/categories.js',
  'engine/schedule-view.js',
  'engine/action-overlay.js',
  'engine/campus.js',
  'engine/rules-format.js',
  'engine/ai-prompt.js',
  'assets/app.css',
];

const REAL_GREER_TERMS = [
  'Will Vaughan',
  'Max Borden',
  'Scott Lundin',
  'Todd Singletary',
  'Jo Pracht',
  'Brittany Saunders',
  'Fran Snoap',
  'Jenn Davis',
  'Chris Davis',
  'Tyler King',
  'Laura Lynn King',
  'Hannah Williams',
  'Garrett DuBose',
  'Greer',
  'Pelham',
  'Spartanburg',
  'Greenville',
  'Grace',
  'Adult Worship',
  'Cabin',
  'Forge',
];

test('fixed page text contains no real Greer names, campuses, churches or teams', () => {
  for (const rel of PAGE_TEXT_FILES) {
    const source = read(rel);
    for (const term of REAL_GREER_TERMS) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      assert.ok(!new RegExp(escaped, 'i').test(source), `${rel} must not contain ${term}`);
    }
  }
});

test('Rules tab replacement and example text uses neutral wording', () => {
  const app = read('js/app.js');
  assert.match(app, /For example: Leader B replaces Leader A in Position X, up to 5 services a month\./);
  assert.ok(!/replaces Will Vaughan|Max Borden/i.test(app), 'replacement example must not name a real person');
  assert.match(app, /Ask the app administrator to add your email to the allowlist and give you a folder\./);
  assert.match(app, /placeholder="e\.g\. Other Team"/);
  assert.match(app, /Other folders have their own separate rules\./);
  assert.match(app, /the build leaves AV positions out of the plan, conflicts and workload when the folder ignores AV\./);
  assert.match(app, /\(for example: Other Team\)/);

  const avHint = POSITION_CATEGORIES.find((c) => c.value === 'av').hint;
  assert.match(avHint, /Left out of the plan, conflicts and workload when the folder ignores AV\./);
  assert.ok(!/Greer/i.test(avHint));
});
