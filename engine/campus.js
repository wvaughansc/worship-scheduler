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
