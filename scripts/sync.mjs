// Sync Planning Center (read-only) into Supabase for the worship scheduler.
//
//   node scripts/sync.mjs [--month YYYY-MM] [--folder <service type id or name>] [--dry-run] [--build]
//
// - Lists service types -> service_types (folders). New rows start disabled unless
//   they match the Greer adult service.
// - Snapshots all Planning Center people -> pco_people (for the rules search box).
// - For each target folder: team roster, rules (seeds Greer rules or empty rules if
//   none), plans + blockouts + other assignments, and saves the month's plans to
//   schedule_plans. Never writes to Planning Center.
// - A normal run does NOT build proposals. It builds and upserts the month's
//   proposal into schedules only when asked: --build or BUILD=true (the Run
//   button dispatches the workflow with build: true).
import fs from 'fs';
import path from 'path';
import { PcoClient } from './pco.mjs';
import { syncBuildMode } from './sync-mode.mjs';
import { buildProposal } from '../engine/engine.js';
import {
  buildPlanRecord,
  plansForMonthRecords,
  statusWord,
  isDeclinedStatus,
  collapse,
} from '../supabase/functions/_shared/plan-mapping.js';
import { computeFolderAssignments } from '../engine/folders.js';
import { buildFolderTree } from '../engine/campus.js';
import { avIgnoreSeed } from '../engine/av.js';
import {
  effectivePositionCategories,
  normalizeCategoryMap,
  positionsFromPlans,
} from '../engine/categories.js';
import { greerRulesForFolder, emptyRules, migrateRules, isGreerAdultFolder } from '../engine/rules.js';
import {
  defaultPlanMonth,
  parseMonth,
  prevMonth,
  nextMonth,
  monthRange,
  addDays,
  localDate,
  pad2,
} from '../engine/dates.js';

function argValue(flag, fallback = '') {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function uniq(list) {
  const out = [];
  for (const x of list) if (x && !out.includes(x)) out.push(x);
  return out;
}

// ---------- Supabase (service role, server side only) ----------

class SupabaseAdmin {
  constructor(url, key) {
    this.url = String(url || '').replace(/\/+$/, '');
    this.key = String(key || '');
    if (!this.url || !this.key) throw new Error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY');
  }

  headers(extra = {}) {
    return {
      apikey: this.key,
      Authorization: `Bearer ${this.key}`,
      'Content-Type': 'application/json',
      ...extra,
    };
  }

  async get(pathAndQuery) {
    const res = await fetch(`${this.url}/rest/v1/${pathAndQuery}`, { headers: this.headers() });
    if (!res.ok) throw new Error(`Supabase GET ${pathAndQuery} -> ${res.status} ${await res.text()}`);
    return res.json();
  }

  async upsert(table, rows, onConflict, options = {}) {
    const list = Array.isArray(rows) ? rows : [rows];
    if (!list.length) return;
    const q = onConflict ? `?on_conflict=${encodeURIComponent(onConflict)}` : '';
    const prefer = `resolution=merge-duplicates,return=${options.returning ? 'representation' : 'minimal'}`;
    const res = await fetch(`${this.url}/rest/v1/${table}${q}`, {
      method: 'POST',
      headers: this.headers({ Prefer: prefer }),
      body: JSON.stringify(list),
    });
    if (!res.ok) throw new Error(`Supabase upsert ${table} -> ${res.status} ${await res.text()}`);
    if (options.returning) return res.json();
  }

  async insert(table, rows) {
    const list = Array.isArray(rows) ? rows : [rows];
    const res = await fetch(`${this.url}/rest/v1/${table}`, {
      method: 'POST',
      headers: this.headers({ Prefer: 'return=minimal' }),
      body: JSON.stringify(list),
    });
    if (!res.ok) throw new Error(`Supabase insert ${table} -> ${res.status} ${await res.text()}`);
  }
}

async function upsertBatched(db, table, rows, onConflict, batchSize = 400) {
  for (let i = 0; i < rows.length; i += batchSize) {
    await db.upsert(table, rows.slice(i, i + batchSize), onConflict);
  }
}

// ---------- Main ----------

async function main() {
  const monthArg = (argValue('--month') || process.env.MONTH || '').trim();
  const month = monthArg || defaultPlanMonth();
  parseMonth(month);
  const folderArg = (argValue('--folder') || process.env.FOLDER || '').trim();
  // AV input from a Run (true/false). Blank uses the folder's ignore_av setting.
  const ignoreAvInput = (argValue('--ignore-av') || process.env.IGNORE_AV || '').trim().toLowerCase();
  const ignoreAvFlag = ignoreAvInput === 'true' || ignoreAvInput === '1'
    ? true
    : ignoreAvInput === 'false' || ignoreAvInput === '0'
      ? false
      : null;
  const dryRun = process.argv.includes('--dry-run');
  const build = syncBuildMode(process.argv.slice(2), process.env);
  const outDir = argValue('--out', 'out');

  const pco = new PcoClient({
    id: process.env.PCO_CLIENT_ID,
    secret: process.env.PCO_CLIENT_SECRET,
    base: (process.env.PCO_API_BASE || 'https://api.planningcenteronline.com/services/v2').replace(/\/+$/, ''),
  });
  const db = dryRun ? null : new SupabaseAdmin(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

  const prev = prevMonth(month);
  const next = nextMonth(month);
  const prevRange = monthRange(prev);
  const targetRange = monthRange(month);
  const nextBoundary = `${next}-10`;
  const windowStart = prevRange.start;

  console.log(`Planning month: ${month} (${dryRun ? 'dry run' : 'writing to Supabase'}); ${build ? 'building proposals' : 'refresh only, no proposals'}`);

  // 1. Service types (folders) and their Planning Center folder tree.
  const [rawTypes, rawFolders, rawCampuses] = await Promise.all([
    pco.rawServiceTypes(),
    pco.folders().catch(() => []),
    pco.campuses().catch(() => []),
  ]);
  // Parents usually come with /service_types. If some are missing, use
  // GET /folders/{id}/service_types as the fallback.
  const folderTypeIds = new Map();
  let assignments = computeFolderAssignments(rawTypes, rawFolders, rawCampuses, folderTypeIds);
  if (assignments.some((a) => !a.folder_id) && rawFolders.length) {
    for (const f of rawFolders) {
      if (folderTypeIds.has(String(f.id))) continue;
      try {
        folderTypeIds.set(String(f.id), await pco.folderServiceTypeIds(f.id));
      } catch (err) {
        // folder without service types (or no access) is skipped
      }
    }
    assignments = computeFolderAssignments(rawTypes, rawFolders, rawCampuses, folderTypeIds);
  }
  const assignById = new Map(assignments.map((a) => [String(a.id), a]));
  const pcoTypes = rawTypes.map((r) => {
    const id = String(r.id);
    const a = assignById.get(id) || {
      folder_id: '', folder_name: '', folder_path: '', pco_campus: '',
    };
    return {
      id,
      name: collapse(r.attributes && r.attributes.name),
      folder_id: a.folder_id || '',
      folder_name: a.folder_name || '',
      folder_path: a.folder_path || '',
      pco_campus: a.pco_campus || '',
    };
  });
  const folderTree = buildFolderTree(pcoTypes);
  console.log(`Planning Center service types: ${pcoTypes.length}; folders: ${rawFolders.length}; with a folder path: ${pcoTypes.filter((t) => t.folder_path).length}`);
  for (const node of folderTree) {
    const sub = node.children.length ? `, ${node.children.length} subfolder${node.children.length === 1 ? '' : 's'}` : '';
    console.log(`  ${node.name}${node.campus && node.campus !== node.name ? ` [${node.campus}]` : ''}: ${node.ids.length} service type${node.ids.length === 1 ? '' : 's'}${sub}`);
  }
  let folders;
  let ignoreAvColumn = true;
  let positionTeamsColumn = true;
  if (db) {
    // The ignore_av column is added by sql/schema.sql. If it is not there yet,
    // skip that field instead of failing the whole run.
    try {
      await db.get('service_types?select=ignore_av&limit=1');
    } catch (err) {
      ignoreAvColumn = false;
      console.warn('service_types.ignore_av column is missing. Run sql/schema.sql to add it. AV filtering uses the run input only.');
    }
    // The position_teams column stores Planning Center team names per position.
    try {
      await db.get('service_types?select=position_teams&limit=1');
    } catch (err) {
      positionTeamsColumn = false;
      console.warn('service_types.position_teams column is missing. Run sql/schema.sql to add it. Position categories use name matching only.');
    }
    const existing = await db.get('service_types?select=id,name,enabled&order=name.asc');
    const existingIds = new Set(existing.map((r) => r.id));
    const fresh = pcoTypes.filter((t) => !existingIds.has(t.id));
    if (fresh.length) {
      await db.upsert(
        'service_types',
        fresh.map((t) => ({
          id: t.id,
          name: t.name,
          enabled: isGreerAdultFolder(t.name),
          sort: 0,
          folder_id: t.folder_id,
          folder_name: t.folder_name,
          folder_path: t.folder_path,
          pco_campus: t.pco_campus,
          ...(ignoreAvColumn ? { ignore_av: avIgnoreSeed(t.name) } : {}),
        })),
        'id'
      );
    }
    if (pcoTypes.length) {
      await db.upsert(
        'service_types',
        pcoTypes.map((t) => ({
          id: t.id,
          name: t.name,
          folder_id: t.folder_id,
          folder_name: t.folder_name,
          folder_path: t.folder_path,
          pco_campus: t.pco_campus,
        })),
        'id'
      );
    }
    folders = await db.get('service_types?select=*&order=name.asc');
  } else {
    folders = pcoTypes.map((t) => ({ ...t, enabled: isGreerAdultFolder(t.name), ignore_av: avIgnoreSeed(t.name), roster: [], positions: [] }));
  }

  const targets = folders.filter((f) => {
    if (!folderArg) return f.enabled;
    const a = folderArg.toLowerCase();
    return f.id === folderArg || String(f.name || '').toLowerCase().includes(a);
  });
  if (!targets.length) {
    console.log('No folders to build. Enable folders in the app (Access tab) or pass --folder.');
    return;
  }
  console.log(`Folders to refresh: ${targets.map((f) => `${f.name} (${f.id})`).join(', ')}`);

  // 2. All Planning Center people (for the rules search box and name resolution)
  const allPeople = await pco.allPeople();
  console.log(`Planning Center people: ${allPeople.length}`);
  const personNameById = new Map(allPeople.map((p) => [p.id, p.fullName]));
  const personIdByName = new Map();
  for (const p of allPeople) {
    const key = p.fullName.toLowerCase();
    if (!personIdByName.has(key)) personIdByName.set(key, p.id);
  }
  if (db) {
    const now = new Date().toISOString();
    await upsertBatched(
      db,
      'pco_people',
      allPeople.map((p) => ({ id: p.id, full_name: p.fullName, updated_at: now })),
      'id'
    );
  }

  const results = [];

  for (const folder of targets) {
    console.log(`\n== ${folder.name} (${folder.id}) ==`);
    const serviceTypeId = String(folder.id);

    // 3. Plans for previous month through the start of next month.
    const plans = await pco.plansWindow(serviceTypeId, `${windowStart}T00:00:00Z`, nextBoundary);
    console.log(`Plans in window ${windowStart}..${nextBoundary}: ${plans.length}`);
    const planTimesCache = new Map();
    const getPlanTimes = async (stId, planId) => {
      const key = `${stId}:${planId}`;
      if (!planTimesCache.has(key)) planTimesCache.set(key, await pco.planTimes(stId, planId));
      return planTimesCache.get(key);
    };

    const planRecords = [];
    const positionsByPersonHistory = new Map(); // personId -> [positions]
    for (const plan of plans) {
      const times = await getPlanTimes(serviceTypeId, plan.id);
      let rows = [];
      try {
        rows = await pco.teamMembers(serviceTypeId, plan.id);
      } catch (err) {
        console.warn(`  team members failed for plan ${plan.id}: ${err.message}`);
      }
      // Same mapping as the month-plans Edge Function (shared module).
      const built = buildPlanRecord({
        id: plan.id,
        date: plan.date,
        title: plan.title,
        times,
        memberRows: rows,
        personNameById,
      });
      for (const [personId, positions] of built.positionsByPerson) {
        if (!positionsByPersonHistory.has(personId)) positionsByPersonHistory.set(personId, []);
        for (const pos of positions) positionsByPersonHistory.get(personId).push(pos);
      }
      planRecords.push(built.record);
    }

    // 4. Roster = everyone on the folder's teams in Planning Center only.
    // The rules list and the engine's workload/rest counts use this team roster,
    // never the full pco_people search snapshot.
    let teamRoster = [];
    try {
      teamRoster = await pco.roster(serviceTypeId);
    } catch (err) {
      console.warn(`  team roster failed: ${err.message}`);
    }
    const rosterByPerson = new Map();
    for (const r of teamRoster) {
      if (!r.name) continue;
      rosterByPerson.set(r.personId, { name: r.name, personId: r.personId, positions: uniq(r.positions) });
    }
    // Plan history adds positions for team members when the token cannot read
    // position assignments. It never adds people who are not on the team.
    for (const [personId, positions] of positionsByPersonHistory) {
      const rec = rosterByPerson.get(personId);
      if (!rec) continue;
      for (const pos of positions) {
        if (!rec.positions.includes(pos)) rec.positions.push(pos);
      }
    }
    const roster = [...rosterByPerson.values()].map((r) => ({
      name: r.name,
      personId: r.personId,
      positions: uniq(r.positions),
    }));
    roster.sort((a, b) => a.name.localeCompare(b.name));
    const positionsFound = uniq([
      ...roster.flatMap((r) => r.positions),
      ...planRecords.flatMap((p) => p.members.map((m) => m.position).filter((x) => x && !/shadow/i.test(x))),
    ]).sort((a, b) => a.localeCompare(b));
    console.log(`Roster: ${roster.length}; positions: ${positionsFound.join(', ') || '(none)'}`);

    // Planning Center team names per position (for example Band, Vocals,
    // Audio/Visual). Used for the position category guesses in the Rules tab.
    let positionTeams = {};
    try {
      positionTeams = await pco.positionTeams(serviceTypeId);
    } catch (err) {
      console.warn(`  position teams failed: ${err.message}`);
    }
    console.log(`Position teams: ${Object.keys(positionTeams).length} positions`);

    if (db) {
      await db.upsert(
        'service_types',
        {
          id: serviceTypeId,
          roster,
          positions: positionsFound,
          ...(positionTeamsColumn ? { position_teams: positionTeams } : {}),
          last_synced_at: new Date().toISOString(),
        },
        'id'
      );
    }

    // 5. Rules for this folder (seed Greer rules once, or an empty rules file).
    let rulesRow = null;
    if (db) {
      const rows = await db.get(`rules?folder_id=eq.${encodeURIComponent(serviceTypeId)}&select=rules,version,updated_at`);
      rulesRow = rows[0] || null;
    }
    if (!rulesRow) {
      const rules = isGreerAdultFolder(folder.name)
        ? greerRulesForFolder(folder, positionsFound)
        : emptyRules(folder, { positions: positionsFound });
      rulesRow = { rules, version: 1, updated_at: null };
      if (db) {
        await db.upsert('rules', { folder_id: serviceTypeId, rules, updated_by: 'github-action' }, 'folder_id');
        console.log(`Seeded ${isGreerAdultFolder(folder.name) ? 'Greer' : 'empty'} rules (version 1).`);
      }
    }
    // Upgrade stored rules to the current schema (and, for the Greer folder, apply
    // the new Greer seed values where the stored value still matches the old seed).
    let rules = rulesRow.rules;
    const migrated = migrateRules(rules, folder, { positions: positionsFound });
    if (JSON.stringify(migrated) !== JSON.stringify(rules)) {
      rules = migrated;
      console.log(`Upgraded stored rules from schemaVersion ${rulesRow.rules.schemaVersion} to ${rules.schemaVersion}.`);
      if (db) {
        await db.upsert('rules', { folder_id: serviceTypeId, rules, updated_by: 'github-action' }, 'folder_id');
      }
      rulesRow = { ...rulesRow, rules, version: (rulesRow.version || 1) + 1 };
    }

    // Position categories per folder: saved values win, missing positions get
    // an auto guess from Planning Center teams and clear names. Auto guesses are
    // saved so the build and the page use the same list.
    let savedCategories = {};
    if (db) {
      try {
        const catRows = await db.get(`position_categories?folder_id=eq.${encodeURIComponent(serviceTypeId)}&select=categories`);
        savedCategories = catRows && catRows[0] ? catRows[0].categories || {} : {};
      } catch (err) {
        console.warn('position_categories table is missing. Run sql/schema.sql to add it. Builds use auto guesses only.');
      }
    }
    const categoryInfo = effectivePositionCategories({
      positions: uniq([...positionsFound, ...((rules && rules.positions) || [])]),
      planPositions: positionsFromPlans(planRecords),
      positionTeams,
      saved: savedCategories,
    });
    const categories = categoryInfo.categories;
    const savedNorm = normalizeCategoryMap(savedCategories);
    const categoriesChanged = Object.keys(categories).some((pos) => savedNorm[pos] !== categories[pos])
      || Object.keys(savedNorm).some((pos) => !(pos in categories));
    if (db && categoriesChanged) {
      try {
        await db.upsert(
          'position_categories',
          { folder_id: serviceTypeId, categories, updated_by: 'github-action', updated_at: new Date().toISOString() },
          'folder_id'
        );
      } catch (err) {
        console.warn(`  could not save position categories: ${err.message}`);
      }
    }
    const avCount = Object.values(categories).filter((c) => c === 'av').length;
    const bandCount = Object.values(categories).filter((c) => c === 'band').length;
    console.log(`Position categories: ${avCount} AV, ${bandCount} Band, ${Object.keys(categories).length - avCount - bandCount} Other`);

    // Save this month's plans (read-only display in the app). Done even when the
    // month has no plans, so the app can say so plainly.
    if (db) {
      const monthPlans = plansForMonthRecords(planRecords, month);
      await db.upsert(
        'schedule_plans',
        { folder_id: serviceTypeId, month, plans: monthPlans, synced_at: new Date().toISOString() },
        'folder_id,month'
      );
    }

    // 6. Blockouts and other-service commitments for everyone with a rule or on the roster.
    const extraRuleNames = Object.keys(rules.people || {});
    const peopleNames = uniq([...roster.map((r) => r.name), ...extraRuleNames]);
    const peopleData = {};
    const schedRangeStart = windowStart;
    const schedRangeEnd = nextBoundary;
    for (const name of peopleNames) {
      const personId = (roster.find((r) => r.name === name) || {}).personId || personIdByName.get(name.toLowerCase()) || '';
      const rec = { personId, blockouts: [], commitments: [] };
      peopleData[name] = rec;
      if (!personId) continue;
      try {
        rec.blockouts = await pco.blockouts(personId);
      } catch (err) {
        console.warn(`  blockouts failed for ${name}: ${err.message}`);
      }
      try {
        const schedules = await pco.schedules(personId);
        for (const s of schedules) {
          if (!s.planId) continue;
          if (s.serviceTypeId === serviceTypeId) continue;
          if (isDeclinedStatus(s.status)) continue;
          if (/shadow/i.test(s.position)) continue;
          if (!s.date || s.date < schedRangeStart || s.date > schedRangeEnd) continue;
          const times = await getPlanTimes(s.serviceTypeId, s.planId);
          rec.commitments.push({
            date: s.date,
            sortDate: s.sortDate,
            status: statusWord(s.status),
            serviceTypeId: s.serviceTypeId,
            serviceTypeName: s.serviceTypeName,
            teamName: s.teamName,
            position: s.position,
            planId: s.planId,
            times,
          });
        }
      } catch (err) {
        console.warn(`  schedules failed for ${name}: ${err.message}`);
      }
    }

    // 7. Build the proposal only when asked. A normal run refreshes Planning
    // Center data and schedule_plans only; it never replaces a saved proposal.
    if (!build) {
      console.log('Skipped proposal: this run only refreshed Planning Center data and schedule_plans.');
      results.push({ folder: folder.name, folderId: serviceTypeId, month, built: false });
      continue;
    }
    // AV filtering for this build: the Run input wins when it is set; otherwise
    // use the folder setting (false when the ignore_av column does not exist).
    const folderIgnoresAv = ignoreAvColumn ? !!folder.ignore_av : false;
    const ignoreAv = ignoreAvFlag === null ? folderIgnoresAv : ignoreAvFlag;
    console.log(`AV positions: ${ignoreAv ? 'ignored' : 'included'}${ignoreAvFlag === null ? ' (folder setting)' : ' (from Run)'}`);
    const proposal = buildProposal({
      month,
      folder: { id: serviceTypeId, name: folder.name, ignore_av: ignoreAv },
      ignoreAv,
      plans: planRecords,
      positionCategories: categories,
      roster,
      peopleData,
      rules,
      rulesVersion: rulesRow.version || null,
      rulesUpdatedAt: rulesRow.updated_at || null,
    });

    const targetRowCount = (proposal.rows || []).length;
    console.log(
      targetRowCount
        ? `Proposal: ${targetRowCount} rows, ${proposal.summary.critical} critical, ${proposal.summary.attention} attention, ${proposal.summary.notes} notes`
        : `No plans in ${month} for this folder. A note was saved for the leader.`
    );

    if (db) {
      await db.upsert(
        'schedules',
        {
          folder_id: serviceTypeId,
          month,
          data: proposal,
          generated_at: proposal.generatedAt,
          generated_by: 'github-action',
          manual_edits: null,
        },
        'folder_id,month'
      );
      console.log('Saved schedule to Supabase.');
    } else {
      fs.mkdirSync(outDir, { recursive: true });
      const safe = String(folder.name || serviceTypeId).replace(/[^a-z0-9]+/gi, '-').toLowerCase();
      fs.writeFileSync(path.join(outDir, `${safe}-${month}.json`), JSON.stringify({ folder, month, proposal }, null, 2));
    }
    results.push({ folder: folder.name, folderId: serviceTypeId, month, built: true, rows: targetRowCount, summary: proposal.summary });
  }

  console.log('\nDone.');
  for (const r of results) {
    if (!r.built) console.log(`  ${r.folder} ${r.month}: refreshed only (no proposal written)`);
    else console.log(`  ${r.folder} ${r.month}: ${r.rows} rows, ${r.summary.critical} critical / ${r.summary.attention} attention`);
  }
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
