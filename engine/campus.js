// Campus grouping helpers for folder trees (Access tab, allowlist and folder picker).
//
// A folder is a Planning Center service type. Its campus comes from the admin
// campus field on the service type when that field is set. When it is empty, the
// campus is the service type name prefix (the text before the first space,
// ignoring case). When the name gives no sensible campus prefix, the folder is
// grouped under the full service type name.

function collapse(text) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
}

// A sensible campus prefix starts with a letter and is at least two characters.
// "9am" and "A" are not sensible campus names.
function sensiblePrefix(token) {
  return /^[a-z][a-z.'-]+$/i.test(token);
}

export function folderCampus(folder) {
  const override = collapse(folder && folder.campus);
  if (override) return override;
  const name = collapse(folder && folder.name);
  if (!name) return 'Other folders';
  const firstSpace = name.indexOf(' ');
  if (firstSpace === -1) return name;
  const prefix = name.slice(0, firstSpace);
  return sensiblePrefix(prefix) ? prefix : name;
}

// Group folders into campus groups: [{ key, campus, folders: [...] }].
// Groups and folders are sorted by name. Grouping ignores case.
export function buildCampusTree(folders) {
  const groups = new Map();
  for (const folder of folders || []) {
    const campus = folderCampus(folder);
    const key = campus.toLowerCase();
    if (!groups.has(key)) groups.set(key, { key, campus, folders: [] });
    groups.get(key).folders.push(folder);
  }
  const tree = [...groups.values()];
  for (const group of tree) {
    group.folders.sort((a, b) => String((a && a.name) || '').localeCompare(String((b && b.name) || '')));
  }
  tree.sort((a, b) => a.campus.localeCompare(b.campus));
  return tree;
}

// 'all' when every folder in the campus is ticked, 'some' when only some are,
// 'none' when none are ticked.
export function campusSelectionState(campusFolderIds, selectedIds) {
  const ids = (campusFolderIds || []).map(String);
  const selected = new Set((selectedIds || []).map(String));
  const count = ids.filter((id) => selected.has(id)).length;
  if (!ids.length || count === 0) return 'none';
  return count === ids.length ? 'all' : 'some';
}

// Tick or clear every folder in one campus at once.
export function toggleCampusSelection(selectedIds, campusFolderIds, checked) {
  const selected = new Set((selectedIds || []).map(String));
  for (const id of (campusFolderIds || []).map(String)) {
    if (checked) selected.add(id);
    else selected.delete(id);
  }
  return [...selected];
}

// ---------- Planning Center folder tree ----------
//
// A service type row stored from the sync has folder_path (for example
// "Greer / Adult Worship"), pco_campus, folder_id and folder_name. The tree is
// built from those rows only, so the page makes no extra network calls.
//
// Rules:
// - Rows with folder_path nest under each path segment. The top segment is a
//   campus folder at the top level.
// - Rows synced with no folder (empty folder_path, folder fields present) go
//   under "Other".
// - Old rows with no folder fields at all fall back to the name-prefix campus
//   grouping (folderCampus), so existing data keeps working.
// - The campus override column is a fallback for ordering and for folders that
//   have no Planning Center campus.

export const OTHER_FOLDER_NAME = 'Other';

export function folderPathParts(path) {
  return String(path == null ? '' : path)
    .split('/')
    .map((s) => collapse(s))
    .filter(Boolean);
}

function hasFolderFields(row) {
  return !!row && (row.folder_id != null || row.folder_path != null || row.pco_campus != null || row.folder_name != null);
}

export function buildFolderTree(folders) {
  const tops = new Map();
  let other = null;
  const newTop = (label, sortCampus, kind) => ({
    key: `folder:${label.toLowerCase()}`,
    name: label,
    kind,
    campus: sortCampus || label,
    pcoCampus: '',
    parentKey: '',
    path: label,
    children: [],
    folders: [],
    ids: [],
  });
  const ensureTop = (label, sortCampus, kind, pcoCampus) => {
    const key = `folder:${label.toLowerCase()}`;
    if (!tops.has(key)) tops.set(key, newTop(label, sortCampus, kind));
    const node = tops.get(key);
    if (sortCampus && (!node.campus || node.campus === label)) node.campus = sortCampus;
    if (pcoCampus && !node.pcoCampus) node.pcoCampus = pcoCampus;
    return node;
  };
  const ensureOther = () => {
    if (!other) other = newTop(OTHER_FOLDER_NAME, OTHER_FOLDER_NAME, 'other');
    other.key = 'other';
    other.path = OTHER_FOLDER_NAME;
    return other;
  };

  for (const row of folders || []) {
    if (!row) continue;
    const parts = folderPathParts(row.folder_path);
    if (parts.length) {
      const override = collapse(row.campus);
      const topCampus = collapse(row.pco_campus) || override || parts[0];
      const top = ensureTop(parts[0], topCampus, 'folder', collapse(row.pco_campus));
      let parent = top;
      for (let i = 1; i < parts.length; i++) {
        const segPath = parts.slice(0, i + 1).join(' / ');
        const key = `path:${segPath.toLowerCase()}`;
        let child = parent.children.find((c) => c.key === key);
        if (!child) {
          child = {
            key,
            name: parts[i],
            kind: 'folder',
            campus: top.campus,
            pcoCampus: top.pcoCampus,
            parentKey: parent.key,
            path: segPath,
            children: [],
            folders: [],
            ids: [],
          };
          parent.children.push(child);
        }
        parent = child;
      }
      parent.folders.push(row);
    } else if (hasFolderFields(row)) {
      ensureOther().folders.push(row);
    } else {
      // Fallback for old rows with no folder data: current name-prefix grouping.
      const label = folderCampus(row);
      const top = ensureTop(label, collapse(row.campus) || label, 'campus');
      top.folders.push(row);
    }
  }

  const finalize = (node) => {
    node.folders.sort((a, b) => String((a && a.name) || '').localeCompare(String((b && b.name) || '')));
    node.children.sort((a, b) => a.name.localeCompare(b.name));
    const ids = [];
    for (const f of node.folders) ids.push(String(f.id));
    for (const child of node.children) ids.push(...finalize(child));
    node.ids = ids;
    return ids;
  };
  const list = [...tops.values()];
  for (const node of list) finalize(node);
  if (other) {
    finalize(other);
    list.push(other);
  }
  list.sort((a, b) => {
    if (a.kind === 'other' && b.kind !== 'other') return 1;
    if (b.kind === 'other' && a.kind !== 'other') return -1;
    return String(a.campus).localeCompare(String(b.campus)) || a.name.localeCompare(b.name);
  });
  return list;
}

// Flatten the tree in display order (pre-order): one entry per folder node.
export function flattenFolderTree(tree) {
  const out = [];
  const walk = (nodes, depth, parentKey) => {
    for (const node of nodes || []) {
      out.push({
        key: node.key,
        name: node.name,
        kind: node.kind,
        campus: node.campus,
        path: node.path,
        depth,
        parentKey: parentKey || '',
        ids: node.ids,
        folderIds: node.folders.map((f) => String(f.id)),
        folders: node.folders,
        node,
      });
      walk(node.children, depth + 1, node.key);
    }
  };
  walk(tree, 0, '');
  return out;
}

// Optgroups for a native select: one group per folder node that has direct
// service types, in tree order, labelled with the folder path.
// options.filter(id) keeps a subset (for example a leader's ticked folders).
export function treeSelectGroups(tree, options = {}) {
  const keep = typeof options.filter === 'function' ? options.filter : () => true;
  const suffix = typeof options.suffix === 'function' ? options.suffix : () => '';
  const groups = [];
  const walk = (nodes) => {
    for (const node of nodes || []) {
      const items = (node.folders || [])
        .filter((f) => keep(String(f.id)))
        .map((f) => ({ value: String(f.id), label: `${f.name}${suffix(f)}` }));
      if (items.length) {
        groups.push({ key: node.key, label: node.path, campus: node.campus, depth: 0, options: items });
      }
      walk(node.children || []);
    }
  };
  walk(tree);
  return groups;
}

// Find a node anywhere in the tree by key.
export function findFolderNode(tree, key) {
  const want = String(key || '');
  let found = null;
  const walk = (nodes) => {
    for (const node of nodes || []) {
      if (node.key === want) found = node;
      else walk(node.children);
    }
  };
  walk(tree);
  return found;
}

// Selection state of any tree node (all its service types, including subfolders).
export function folderNodeSelectionState(node, selectedIds) {
  return campusSelectionState(node ? node.ids : [], selectedIds);
}

// Tick or clear a whole tree node (its service types and all subfolders).
export function toggleFolderNodeSelection(selectedIds, node, checked) {
  return toggleCampusSelection(selectedIds, node ? node.ids : [], checked);
}
