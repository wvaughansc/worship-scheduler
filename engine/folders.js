// Planning Center folder tree -> stored folder info for each service type.
//
// Planning Center groups service types into folders. Campus folders sit at the
// top with subfolders inside. Each service type points to its parent folder.
// This module is pure so the sync can use it and the tests can feed a fake tree.

function collapse(text) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
}

function relData(row, name) {
  const rel = row && row.relationships && row.relationships[name];
  return rel && rel.data ? rel.data : null;
}

function relId(row, name) {
  const data = relData(row, name);
  if (!data) return '';
  return Array.isArray(data) ? '' : String(data.id || '');
}

function relIds(row, name) {
  const data = relData(row, name);
  if (!data) return null;
  const list = Array.isArray(data) ? data : [data];
  return list.map((d) => String(d && d.id ? d.id : '')).filter(Boolean);
}

function folderName(row) {
  return collapse(row && row.attributes && row.attributes.name);
}

// Folder path from the root folder down to this folder, joined with " / ".
function folderPath(folderId, byId, seen = new Set()) {
  const id = String(folderId || '');
  if (!id || seen.has(id)) return [];
  seen.add(id);
  const row = byId.get(id);
  if (!row) return [];
  const name = folderName(row);
  if (!name) return [];
  const parentId = relId(row, 'parent');
  if (parentId && byId.has(parentId)) {
    const parentPath = folderPath(parentId, byId, seen);
    if (parentPath.length) return [...parentPath, name];
  }
  const ancestors = relIds(row, 'ancestors');
  if (ancestors && ancestors.length) {
    const names = ancestors
      .map((aid) => byId.get(aid))
      .filter(Boolean)
      .map(folderName)
      .filter(Boolean);
    if (names.length) return [...names, name];
  }
  return [name];
}

// Name of the campus for a folder: its own campus relationship, or the nearest
// parent folder that has one.
function folderCampusName(folderId, byId, campusNames, seen = new Set()) {
  const id = String(folderId || '');
  if (!id || seen.has(id)) return '';
  seen.add(id);
  const row = byId.get(id);
  if (!row) return '';
  const campusId = relId(row, 'campus');
  if (campusId) {
    const fromList = campusNames.get(campusId);
    if (fromList) return fromList;
    const rel = relData(row, 'campus');
    const inline = rel && rel.attributes ? collapse(rel.attributes.name) : '';
    if (inline) return inline;
  }
  const attrCampus = collapse(row.attributes && (row.attributes.campus_name || row.attributes.campus));
  if (attrCampus) return attrCampus;
  const parentId = relId(row, 'parent');
  if (parentId) return folderCampusName(parentId, byId, campusNames, seen);
  return '';
}

// Returns one record per service type:
//   { id, name, folder_id, folder_name, folder_path, pco_campus }
// folderServiceTypeIds is an optional Map of folderId -> [serviceTypeId] for the
// GET /folders/{id}/service_types fallback.
export function computeFolderAssignments(serviceTypes, folders, campuses, folderServiceTypeIds) {
  const byId = new Map();
  for (const folder of folders || []) {
    if (folder && folder.id != null) byId.set(String(folder.id), folder);
  }
  const campusNames = new Map();
  for (const campus of campuses || []) {
    if (campus && campus.id != null) campusNames.set(String(campus.id), collapse(campus.attributes && campus.attributes.name));
  }

  // Map service type id -> folder id from folder relationships and the folder list endpoint.
  const typeToFolder = new Map();
  const take = (folderId, ids) => {
    for (const id of ids || []) {
      const key = String(id || '');
      if (key && !typeToFolder.has(key)) typeToFolder.set(key, String(folderId));
    }
  };
  for (const folder of folders || []) {
    take(folder.id, relIds(folder, 'service_types'));
  }
  if (folderServiceTypeIds && typeof folderServiceTypeIds.get === 'function') {
    for (const [folderId, ids] of folderServiceTypeIds) take(folderId, ids);
  }

  const out = [];
  for (const st of serviceTypes || []) {
    if (!st || st.id == null) continue;
    const id = String(st.id);
    const name = collapse(st.attributes && st.attributes.name) || collapse(st.name);
    const parentId = relId(st, 'parent') || relId(st, 'folder') || typeToFolder.get(id) || '';
    const pathParts = parentId ? folderPath(parentId, byId) : [];
    const folderPathText = pathParts.join(' / ');
    const pcoCampus = parentId ? folderCampusName(parentId, byId, campusNames) : '';
    out.push({
      id,
      name,
      folder_id: parentId ? String(parentId) : '',
      folder_name: pathParts.length ? pathParts[pathParts.length - 1] : '',
      folder_path: folderPathText,
      pco_campus: pcoCampus,
    });
  }
  return out;
}

// True when a service type has folder fields from a sync (even if empty means
// "no folder"), false for old rows that were stored before folder sync existed.
export function hasFolderSync(row) {
  return !!row && (row.folder_id != null || row.folder_path != null || row.pco_campus != null || row.folder_name != null);
}
