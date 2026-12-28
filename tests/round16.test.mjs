// Round 16: Access tab folders start collapsed, no Grace-specific wording in
// leader-visible text, and the Start with AI prompt fully covers every rule
// type with worked JSON examples that pass import validation.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildAiPrompt } from '../engine/ai-prompt.js';
import {
  describeRulesFormat,
  SCHEMA_VERSION,
  TOP_LEVEL_FIELDS,
  PERSON_FIELDS,
  FREQUENCIES,
  PAIR_RULES,
  POSITION_RULES,
  REPLACEMENT_WHEN,
  PREFERENCE_CHOICES,
} from '../engine/rules-format.js';
import { validateRules } from '../engine/rules.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const FOLDER_ID = '1000001';
const FOLDER_NAME = 'Campus 1 Service';
const POSITIONS = ['Position A', 'Position B', 'Position C', 'Position D', 'Position E', 'Position F'];
const ROSTER = [
  'Leader A',
  'Leader B',
  'Volunteer A',
  'Volunteer B',
  'Volunteer C',
  'Volunteer D',
  'Volunteer E',
  'Volunteer F',
  'Volunteer G',
  'Volunteer H',
  'Volunteer I',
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
];

// ---------- 1. Access tab folders start collapsed ----------

test('Access tab Planning Center folder tree starts collapsed at every level and keeps toggles working', () => {
  const app = read('js/app.js');
  const start = app.indexOf('async function loadAccess()');
  const end = app.indexOf('function allowNodeHtml(', start);
  const src = app.slice(start, end);
  assert.ok(src.length > 200);
  assert.match(src, /expanded: prevAccess && prevAccess\.expanded instanceof Set \? prevAccess\.expanded : new Set\(\)/);
  assert.match(src, /foldersExpanded: prevAccess && prevAccess\.foldersExpanded instanceof Set \? prevAccess\.foldersExpanded : new Set\(\)/);
  assert.ok(!/state\.access\.foldersExpanded\.add/.test(src), 'no folder node is auto-expanded on load');
  assert.ok(!/state\.access\.expanded\.add/.test(src), 'no allowlist tree node is auto-expanded for ticks or matches');
  assert.ok(!/folderNodeSelectionState\(flat\.node, row\.folders\)\s*!==\s*'none'/.test(app), 'ticks do not auto-expand');
  assert.ok(!/for \(const node of tree\) state\.access\.foldersExpanded\.add/.test(app), 'top-level folders do not auto-expand');

  // Toggling still updates aria-expanded and hidden children in both trees.
  assert.match(app, /if \(action === 'toggle-campus'\)[\s\S]*aria-expanded/);
  assert.match(app, /if \(action === 'toggle-folder-node'\)[\s\S]*applyFolderTreeVisibility\(\)/);
  assert.match(app, /aria-expanded="\$\{expanded \? 'true' : 'false'\}"/);
  assert.match(app, /campus-children\$\{expanded \? '' : ' hidden'\}/);
  assert.match(app, /class="folder-tree-body"/);
  assert.match(app, /el\.classList\.toggle\('hidden', !visible\)/);

  // Whole-folder ticks and campus grouping are unchanged.
  assert.match(app, /data-change="allow-node"/);
  assert.match(app, /data-change="allow-folder"/);
  assert.match(app, /indeterminate = st === 'some'/);
  assert.match(app, /campusTreeHtml\(row, folders\)/);
});

// ---------- 2. No Grace-specific language in leader-visible text ----------

test('leader-visible page text and AI prompt contain no Grace wording', () => {
  const visible = [
    'index.html',
    'js/app.js',
    'engine/ai-prompt.js',
    'engine/rules-format.js',
    'privacy.html',
    'terms.html',
    'engine/schedule-view.js',
    'engine/action-overlay.js',
    'assets/app.css',
    'favicon.svg',
    'assets/icon.svg',
  ];
  for (const rel of visible) {
    const text = read(rel);
    assert.ok(!/grace/i.test(text), `${rel} must not contain Grace`);
    assert.ok(!/gracechurchsc/i.test(text), `${rel} must not contain the church email domain`);
  }
  const html = read('index.html');
  assert.match(html, /<title>Worship Scheduler<\/title>/);
  assert.match(html, /class="brand-name">Worship Scheduler<\/div>/);
  const app = read('js/app.js');
  assert.match(app, /<h1>Worship Scheduler<\/h1>/);
  const prompt = buildAiPrompt({
    folder: { id: FOLDER_ID, name: FOLDER_NAME },
    rules: { schemaVersion: SCHEMA_VERSION },
    roster: ROSTER.map((name) => ({ name, positions: ['Position C'] })),
    pcoPeople: [],
    positions: POSITIONS,
  });
  assert.ok(!/grace/i.test(prompt), 'copied AI prompt must not mention Grace');
  assert.match(prompt, /worship scheduling app/);
});

test('real Planning Center data strings are not renamed anywhere', () => {
  // Real data such as folder and service type names from Planning Center stays
  // as it is; this round only changed wording and defaults.
  const app = read('js/app.js');
  assert.ok(!/Greer 9am & 11am Service/.test(app.replace(/\$\{esc\(folder\.name\)\}/g, '')), 'no hard-coded PCO folder name added');
  assert.match(read('engine/rules.js'), /Greer 9am & 11am Service/);
});

// ---------- 3. AI prompt covers every supported rule type ----------

test('the copied AI prompt explains every rule type, field, allowed value and how rules interact', () => {
  const format = describeRulesFormat();
  const prompt = buildAiPrompt({
    folder: { id: FOLDER_ID, name: FOLDER_NAME },
    rules: { schemaVersion: SCHEMA_VERSION },
    roster: ROSTER.map((name) => ({ name, positions: ['Position C'] })),
    pcoPeople: [],
    positions: POSITIONS,
  });

  for (const text of [format, prompt]) {
    for (const field of TOP_LEVEL_FIELDS) assert.ok(text.includes(`"${field}"`), `top-level field ${field}`);
    for (const field of PERSON_FIELDS) assert.ok(text.includes(`"${field}"`), `person field ${field}`);
    for (const f of FREQUENCIES) assert.ok(text.includes(`"${f.value}"`), `frequency ${f.value}`);
    for (const p of PAIR_RULES) assert.ok(text.includes(`"${p.value}"`), `pair rule ${p.value}`);
    for (const p of POSITION_RULES) assert.ok(text.includes(`"${p.value}"`), `position rule ${p.value}`);
    for (const p of REPLACEMENT_WHEN) assert.ok(text.includes(`"${p.value}"`), `replacement when ${p.value}`);
    for (const p of PREFERENCE_CHOICES) assert.ok(text.includes(`"${p.value}"`), `preference ${p.value}`);
    assert.match(text, /Action \(replacement\) rules/i);
    // Every replacement field and its matching / firing / priority rules.
    for (const field of ['for', 'by', 'position', 'when', 'maxPerMonth', 'note']) {
      assert.ok(new RegExp(`"${field}" \\((required|optional)`).test(text), `replacement field ${field} is documented`);
    }
    assert.match(text, /maxPerMonth.*whole number from 1 to 10/i);
    assert.match(text, /when it fires/i);
    assert.match(text, /priority.*does not skip or force a replacement/i);
    assert.match(text, /team in Planning Center/i);
    assert.match(text, /ignoreOtherAssignments/i);
    assert.match(text, /never_together/);
    assert.match(text, /last_resort/);
    assert.match(text, /never_same_sunday/);
    assert.match(text, /return ONE JSON object/i);
    assert.match(text, /12 top-level (keys|fields)/i);
  }

  // Neutral placeholder rules are shown as worked examples.
  assert.match(prompt, /Volunteer A replaces Leader A in Position A/i);
  assert.match(prompt, /"when": "when_available"/);
  assert.match(prompt, /"maxPerMonth": 5/);
  assert.match(prompt, /"ignoreOtherAssignments": \[\s*"Other Team"\s*\]/);
  assert.match(prompt, /"frequency": "twice_a_month"/);
  assert.match(prompt, /"defaultPosition": "Position A"/);
  assert.match(prompt, /"priority": true/);
  assert.match(prompt, /"exemptRest": true/);
  assert.match(prompt, /"rule": "last_resort"/);
  assert.match(prompt, /"rule": "never_together"/);
  assert.match(prompt, /"rule": "never_same_sunday"/);
  assert.match(prompt, /"preference": "avoid"/);
  assert.match(prompt, /"preference": "prefer"/);
});

test('the prompt text and worked examples contain no real Greer names, campuses or teams', () => {
  const format = describeRulesFormat();
  const prompt = buildAiPrompt({
    folder: { id: FOLDER_ID, name: FOLDER_NAME },
    rules: { schemaVersion: SCHEMA_VERSION },
    roster: ROSTER.map((name) => ({ name, positions: ['Position C'] })),
    pcoPeople: [],
    positions: POSITIONS,
  });
  for (const [label, text] of [['rules format', format], ['copied prompt', prompt]]) {
    for (const term of REAL_GREER_TERMS) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      assert.ok(!new RegExp(escaped, 'i').test(text), `${label} must not contain ${term}`);
    }
  }
  // The prompt files must not carry real names, campuses or teams either.
  for (const rel of ['engine/rules-format.js', 'engine/ai-prompt.js']) {
    const source = read(rel);
    for (const term of REAL_GREER_TERMS) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      assert.ok(!new RegExp(escaped, 'i').test(source), `${rel} must not contain ${term}`);
    }
  }
  // Real details are replaced by neutral placeholders.
  assert.match(format, /Campus 1 Service/);
  assert.match(format, /Leader A/);
  assert.match(format, /Volunteer A/);
  assert.match(format, /Position A/);
});

test('worked JSON examples in the prompt are complete rules files that pass import validation', () => {
  const format = describeRulesFormat();
  const blocks = [...format.matchAll(/```json\r?\n([\s\S]*?)```/g)].map((m) => m[1].trim());
  assert.equal(blocks.length, 3, 'three complete JSON examples');
  assert.ok(blocks.length >= 2 && blocks.length <= 3, '2 or 3 examples');

  const options = {
    rosterNames: ROSTER,
    extraNames: [],
    allowedPositions: POSITIONS,
    folderId: FOLDER_ID,
    folderName: FOLDER_NAME,
  };

  const topics = blocks.join('\n');
  assert.match(topics, /Volunteer A/);
  assert.match(topics, /Volunteer G/);
  assert.match(topics, /"defaultPosition": "Position A"/);
  assert.match(topics, /"frequency": "twice_a_month"/);
  assert.match(topics, /"ignoreOtherAssignments"/);
  assert.match(topics, /"replacements"/);
  assert.match(topics, /"pairs"/);
  assert.match(topics, /"positionRules"/);
  assert.match(topics, /"preferences"/);

  for (const raw of blocks) {
    const parsed = JSON.parse(raw);
    assert.equal(parsed.schemaVersion, SCHEMA_VERSION);
    for (const field of TOP_LEVEL_FIELDS) {
      assert.ok(Object.prototype.hasOwnProperty.call(parsed, field), `example has top-level field ${field}`);
    }
    const result = validateRules(raw, options);
    assert.equal(result.ok, true, `example must import cleanly: ${result.errors.join('; ')}`);
    // The normalized file validates again unchanged (round trip).
    const again = validateRules(JSON.stringify(result.rules), options);
    assert.equal(again.ok, true, `normalized example must re-validate: ${again.errors.join('; ')}`);
  }

  // The prompt says to return the same exact shape.
  const prompt = buildAiPrompt({
    folder: { id: FOLDER_ID, name: FOLDER_NAME },
    rules: { schemaVersion: SCHEMA_VERSION },
    roster: ROSTER.map((name) => ({ name, positions: ['Position C'] })),
    pcoPeople: [],
    positions: POSITIONS,
  });
  assert.match(prompt, /Exact JSON shape to return/);
  assert.match(prompt, /no "type", "id" or "version" keys/);
  assert.ok(prompt.includes('```json'), 'prompt includes the worked JSON examples');
});
