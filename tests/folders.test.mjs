// Planning Center folder tree: stored paths, rendered tree order, whole-folder
// tick incl. subfolders, partial state, fallback for old rows, nested 170 list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeFolderAssignments, hasFolderSync } from '../engine/folders.js';
import {
  buildFolderTree,
  flattenFolderTree,
  treeSelectGroups,
  findFolderNode,
  folderNodeSelectionState,
  toggleFolderNodeSelection,
  folderCampus,
  OTHER_FOLDER_NAME,
} from '../engine/campus.js';

// Fake Planning Center Services API resources.
function pcoFolder(id, name, { parent = '', campus = '', ancestors = [], serviceTypes = null } = {}) {
  const relationships = {
    parent: { data: parent ? { type: 'Folder', id: parent } : null },
    ancestors: { data: ancestors.map((a) => ({ type: 'Folder', id: a })) },
    campus: { data: campus ? { type: 'Campus', id: campus } : null },
  };
  if (serviceTypes) relationships.service_types = { data: serviceTypes.map((s) => ({ type: 'ServiceType', id: s })) };
  return { id, attributes: { name, container: 'Folder' }, relationships };
}

function pcoType(id, name, parent = '') {
  return {
    id,
    attributes: { name },
    relationships: { parent: { data: parent ? { type: 'Folder', id: parent } : null } },
  };
}

function fakePco() {
  const campuses = [
    { id: 'c1', attributes: { name: 'Greer' } },
    { id: 'c2', attributes: { name: 'Pelham' } },
  ];
  const folders = [
    pcoFolder('f-greer', 'Greer', { campus: 'c1' }),
    pcoFolder('f-adult', 'Adult Worship', { parent: 'f-greer', ancestors: ['f-greer'] }),
    pcoFolder('f-students', 'Students', { parent: 'f-greer', ancestors: ['f-greer'] }),
    pcoFolder('f-pelham', 'Pelham', { campus: 'c2' }),
    pcoFolder('f-pelham-students', 'Students', { parent: 'f-pelham', ancestors: ['f-pelham'] }),
    // Folder with no campus relationship at all.
    pcoFolder('f-nocampus', 'Special Events'),
  ];
  const serviceTypes = [
    pcoType('t-greer-9', 'Greer 9am & 11am Service', 'f-adult'),
    pcoType('t-greer-11', 'Greer 11am Service', 'f-adult'),
    pcoType('t-greer-students', 'Greer Students', 'f-students'),
    pcoType('t-greer-forge', 'Greer Forge', 'f-students'),
    pcoType('t-pelham-students', 'Pelham Students', 'f-pelham-students'),
    pcoType('t-events', 'Special Events Team', 'f-nocampus'),
    pcoType('t-orphan', 'Orphan Service', ''),
  ];
  return { campuses, folders, serviceTypes };
}

test('sync stores folder id, name, full path and campus per service type', () => {
  const { campuses, folders, serviceTypes } = fakePco();
  const assignments = computeFolderAssignments(serviceTypes, folders, campuses);
  const byId = Object.fromEntries(assignments.map((a) => [a.id, a]));
  assert.equal(byId['t-greer-9'].folder_id, 'f-adult');
  assert.equal(byId['t-greer-9'].folder_name, 'Adult Worship');
  assert.equal(byId['t-greer-9'].folder_path, 'Greer / Adult Worship');
  assert.equal(byId['t-greer-9'].pco_campus, 'Greer');
  assert.equal(byId['t-greer-students'].folder_path, 'Greer / Students');
  assert.equal(byId['t-greer-students'].pco_campus, 'Greer', 'campus comes from the parent campus folder');
  assert.equal(byId['t-pelham-students'].folder_path, 'Pelham / Students');
  assert.equal(byId['t-pelham-students'].pco_campus, 'Pelham');
  assert.equal(byId['t-events'].folder_path, 'Special Events');
  assert.equal(byId['t-events'].pco_campus, '', 'folder with no campus relationship');
  assert.equal(byId['t-orphan'].folder_id, '');
  assert.equal(byId['t-orphan'].folder_path, '');
  assert.equal(assignments.length, 7);
});

test('sync falls back to folder service_types lists when parent relationship is missing', () => {
  const campuses = [{ id: 'c1', attributes: { name: 'Greer' } }];
  const folders = [
    pcoFolder('f-greer', 'Greer', { campus: 'c1' }),
    pcoFolder('f-adult', 'Adult Worship', { parent: 'f-greer' }),
  ];
  const serviceTypes = [pcoType('t1', 'Greer 9am'), pcoType('t2', 'Greer 11am'), pcoType('t3', 'Nowhere')];
  const list = new Map([['f-adult', ['t1', 't2']]]);
  const byId = Object.fromEntries(computeFolderAssignments(serviceTypes, folders, campuses, list).map((a) => [a.id, a]));
  assert.equal(byId.t1.folder_path, 'Greer / Adult Worship');
  assert.equal(byId.t1.pco_campus, 'Greer');
  assert.equal(byId.t2.folder_path, 'Greer / Adult Worship');
  assert.equal(byId.t3.folder_path, '');
});

test('stored rows build the folder tree: campus at top, subfolders inside, leaves, orphan in Other', () => {
  const { campuses, folders, serviceTypes } = fakePco();
  const stored = computeFolderAssignments(serviceTypes, folders, campuses).map((a) => ({
    ...a,
    enabled: true,
    campus: '',
  }));
  const tree = buildFolderTree(stored);
  assert.deepEqual(tree.map((n) => n.name), ['Greer', 'Pelham', 'Special Events', OTHER_FOLDER_NAME]);

  const greer = tree[0];
  assert.equal(greer.kind, 'folder');
  assert.equal(greer.campus, 'Greer');
  assert.deepEqual(greer.children.map((c) => c.name), ['Adult Worship', 'Students']);
  assert.deepEqual(greer.ids, ['t-greer-11', 't-greer-9', 't-greer-forge', 't-greer-students']);
  assert.deepEqual(greer.children[0].path, 'Greer / Adult Worship');
  assert.deepEqual(greer.children[0].folders.map((f) => f.id), ['t-greer-11', 't-greer-9']);

  const pelham = tree[1];
  assert.deepEqual(pelham.children.map((c) => c.name), ['Students']);
  assert.deepEqual(pelham.children[0].folders.map((f) => f.id), ['t-pelham-students']);

  const other = tree[3];
  assert.equal(other.kind, 'other');
  assert.deepEqual(other.folders.map((f) => f.id), ['t-orphan']);

  const flat = flattenFolderTree(tree);
  assert.deepEqual(
    flat.map((n) => `${'  '.repeat(n.depth)}${n.path}`),
    [
      'Greer',
      '  Greer / Adult Worship',
      '  Greer / Students',
      'Pelham',
      '  Pelham / Students',
      'Special Events',
      'Other',
    ]
  );
});

test('whole-folder tick ticks every service type including subfolders, and partial state works', () => {
  const { campuses, folders, serviceTypes } = fakePco();
  const stored = computeFolderAssignments(serviceTypes, folders, campuses);
  const tree = buildFolderTree(stored);
  const greer = tree[0];
  assert.equal(greer.ids.length, 4);

  // Tick the campus folder: all 4 service types (direct and both subfolders).
  let selected = toggleFolderNodeSelection(['t-orphan'], greer, true);
  assert.deepEqual([...selected].sort(), ['t-greer-11', 't-greer-9', 't-greer-forge', 't-greer-students', 't-orphan']);
  assert.equal(folderNodeSelectionState(greer, selected), 'all');
  assert.equal(folderNodeSelectionState(tree[1], selected), 'none');

  // Only the Adult Worship subfolder ticked -> campus folder is partial.
  const adult = greer.children[0];
  selected = toggleFolderNodeSelection([], adult, true);
  assert.deepEqual([...selected].sort(), ['t-greer-11', 't-greer-9']);
  assert.equal(folderNodeSelectionState(adult, selected), 'all');
  assert.equal(folderNodeSelectionState(greer.children[1], selected), 'none');
  assert.equal(folderNodeSelectionState(greer, selected), 'some');

  // Tick the Students subfolder too -> campus folder becomes all.
  selected = toggleFolderNodeSelection(selected, greer.children[1], true);
  assert.equal(folderNodeSelectionState(greer, selected), 'all');

  // Clear the campus folder: clears subfolders and keeps other selections.
  selected = toggleFolderNodeSelection([...selected, 't-pelham-students'], greer, false);
  assert.deepEqual(selected, ['t-pelham-students']);
  assert.equal(folderNodeSelectionState(greer, selected), 'none');

  // Toggle via a node key lookup (same path as the page handler).
  const found = findFolderNode(tree, adult.key);
  assert.ok(found);
  assert.deepEqual(toggleFolderNodeSelection([], found, true).sort(), ['t-greer-11', 't-greer-9']);
});

test('missing folder data falls back to the name-prefix grouping; old rows still work', () => {
  const legacy = [
    { id: '1', name: 'Greer 9am & 11am Service' },
    { id: '2', name: 'Greer Students' },
    { id: '3', name: 'Pelham Worship' },
    { id: '4', name: '9am Service' },
  ];
  assert.equal(hasFolderSync(legacy[0]), false);
  assert.equal(folderCampus(legacy[0]), 'Greer');
  const tree = buildFolderTree(legacy);
  assert.deepEqual(tree.map((n) => n.name), ['9am Service', 'Greer', 'Pelham']);
  const greer = tree.find((n) => n.name === 'Greer');
  assert.deepEqual(greer.folders.map((f) => f.id), ['1', '2']);
  assert.deepEqual(greer.ids, ['1', '2']);
  assert.equal(flattenFolderTree(tree).every((n) => n.depth === 0), true, 'fallback has no subfolders');

  // Mixed data: old row with no folder fields falls back, synced row nests,
  // synced row with empty folder fields goes to Other.
  const mixed = [
    { id: 'old', name: 'Pelham Kids' },
    { id: 'synced', name: 'Greer Students', folder_id: 'f1', folder_path: 'Greer / Students', pco_campus: 'Greer', campus: '' },
    { id: 'orphan', name: 'Greer Misc', folder_id: '', folder_path: '', pco_campus: '', campus: '' },
  ];
  const mixedTree = buildFolderTree(mixed);
  assert.deepEqual(mixedTree.map((n) => n.name), ['Greer', 'Pelham', OTHER_FOLDER_NAME]);
  assert.deepEqual(mixedTree[0].children.map((c) => c.name), ['Students']);
  assert.deepEqual(mixedTree[1].folders.map((f) => f.id), ['old']);
  assert.deepEqual(mixedTree[2].folders.map((f) => f.id), ['orphan']);

  // Campus override is used as the fallback ordering and label when PCO has none.
  const override = buildFolderTree([
    { id: 'a', name: 'Special Events', folder_id: 'f1', folder_path: 'Special Events', pco_campus: '', campus: 'Pelham' },
    { id: 'b', name: 'Greer Students', folder_id: 'f2', folder_path: 'Greer / Students', pco_campus: 'Greer', campus: '' },
  ]);
  assert.deepEqual(override.map((n) => n.name), ['Greer', 'Special Events'], 'Pelham override sorts before Special Events fallback');
  assert.equal(override[1].campus, 'Pelham');
});

test('picker optgroups follow the tree with folder paths, not a flat campus list', () => {
  const { campuses, folders, serviceTypes } = fakePco();
  const stored = computeFolderAssignments(serviceTypes, folders, campuses);
  const tree = buildFolderTree(stored);
  const groups = treeSelectGroups(tree, { suffix: (f) => (f.enabled ? '' : ' (not enabled)') });
  assert.deepEqual(groups.map((g) => g.label), [
    'Greer / Adult Worship',
    'Greer / Students',
    'Pelham / Students',
    'Special Events',
    'Other',
  ]);
  assert.deepEqual(groups[0].options.map((o) => o.value), ['t-greer-11', 't-greer-9']);
  // Restricted to a leader's ticked folders, empty groups disappear.
  const limited = treeSelectGroups(tree, { filter: (id) => id === 't-greer-students' });
  assert.deepEqual(limited.map((g) => g.label), ['Greer / Students']);
  assert.deepEqual(limited[0].options.map((o) => o.value), ['t-greer-students']);
});

test('170 service types are nested under their Planning Center folders, not a flat list', () => {
  const campuses = [
    { id: 'c1', attributes: { name: 'Greer' } },
    { id: 'c2', attributes: { name: 'Pelham' } },
    { id: 'c3', attributes: { name: 'Greenville' } },
  ];
  const folders = [
    pcoFolder('f-greer', 'Greer', { campus: 'c1' }),
    pcoFolder('f-greer-adult', 'Adult Worship', { parent: 'f-greer' }),
    pcoFolder('f-greer-students', 'Students', { parent: 'f-greer' }),
    pcoFolder('f-greer-kids', 'Kids', { parent: 'f-greer' }),
    pcoFolder('f-greer-kids-preschool', 'Preschool', { parent: 'f-greer-kids' }),
    pcoFolder('f-pelham', 'Pelham', { campus: 'c2' }),
    pcoFolder('f-pelham-adult', 'Adult Worship', { parent: 'f-pelham' }),
    pcoFolder('f-pelham-students', 'Students', { parent: 'f-pelham' }),
    pcoFolder('f-greenville', 'Greenville', { campus: 'c3' }),
    pcoFolder('f-greenville-adult', 'Adult Worship', { parent: 'f-greenville' }),
  ];
  const leafFolders = [
    'f-greer-adult',
    'f-greer-students',
    'f-greer-kids-preschool',
    'f-pelham-adult',
    'f-pelham-students',
    'f-greenville-adult',
  ];
  const serviceTypes = [];
  for (let i = 0; i < 170; i++) {
    const parent = leafFolders[i % leafFolders.length];
    serviceTypes.push(pcoType(`t${i}`, `Service ${String(i + 1).padStart(3, '0')}`, parent));
  }
  const stored = computeFolderAssignments(serviceTypes, folders, campuses);
  assert.equal(stored.length, 170);
  assert.ok(stored.every((s) => s.folder_path.includes(' / ')), 'every service type has a folder path');

  const tree = buildFolderTree(stored);
  assert.deepEqual(tree.map((n) => n.name), ['Greenville', 'Greer', 'Pelham']);
  assert.equal(tree.length, 3, 'top level is campus folders, not 170 names');
  const greer = tree.find((n) => n.name === 'Greer');
  assert.ok(greer.children.some((c) => c.name === 'Kids' && c.children.some((k) => k.name === 'Preschool')));
  assert.ok(flattenFolderTree(tree).some((n) => n.depth >= 2), 'third level nest (Greer / Kids / Preschool)');
  assert.equal(flattenFolderTree(tree).filter((n) => n.kind === 'folder').length, 10, 'all folder nodes present');

  const groups = treeSelectGroups(tree);
  assert.ok(groups.length >= 6);
  assert.ok(groups.every((g) => g.label.includes(' / ')), 'all optgroups show their folder path');
  const optionCount = groups.reduce((n, g) => n + g.options.length, 0);
  assert.equal(optionCount, 170, 'all 170 service types appear once');
  assert.ok(new Set(groups.map((g) => g.label)).size >= 6, 'nested folder groups, not one flat group');
  // Ticking a campus folder covers every service type inside it, including nested subfolders.
  assert.equal(greer.ids.length, stored.filter((s) => s.pco_campus === 'Greer').length);
});
