// Scheduling engine for one folder (Planning Center service type) and one month.
// It is data-driven: all people, positions, caps and rules come from the folder's
// rules file and the Planning Center roster. It never calls Planning Center and
// never writes anywhere; it only builds and checks a proposal.

import {
  pad2,
  parseMonth,
  monthLabel,
  addDays,
  diffDays,
  prevMonth,
  nextMonth,
  localDate,
  localTime,
  dayWindow,
  dateParts,
  monthRange,
} from './dates.js';
import { matchName, normalizeName } from './rules.js';
import { isAvCategory, normalizeCategoryMap, filterByCategory } from './categories.js';

const TZ = 'America/New_York';

export function isShadowPosition(position) {
  return /shadow/i.test(String(position || ''));
}

export function isDeclined(status) {
  const s = String(status || '').trim().toUpperCase();
  return s === 'D' || s.startsWith('DECLIN');
}

export function statusWord(status) {
  const s = String(status || '').trim().toUpperCase();
  if (s === 'C' || s.startsWith('CONFIRM')) return 'confirmed';
  if (s === 'U' || s.startsWith('UNCONFIRM') || s.startsWith('PEND')) return 'unconfirmed';
  if (s === 'D' || s.startsWith('DECLIN')) return 'declined';
  return '';
}

// ---------- Blockouts ----------

function blockoutList(rawList) {
  return (rawList || []).map((b) => ({
    start: b.start || b.starts_at || b.startsAt,
    end: b.end || b.ends_at || b.endsAt || b.start || b.starts_at || b.startsAt,
    reason: b.reason || b.description || '',
    description: b.description || '',
    repeat_frequency: b.repeat_frequency || b.repeatFrequency || 'no_repeat',
    repeat_interval: b.repeat_interval || b.repeatInterval,
    repeat_period: b.repeat_period || b.repeatPeriod,
    repeat_until: b.repeat_until || b.repeatUntil,
    confirmed: b.confirmed !== false,
  }));
}

// Turn blockout records (including recurring ones) into concrete occurrences.
export function expandBlockouts(rawList, rangeStart, rangeEnd) {
  const out = [];
  const rs = Date.parse(rangeStart + 'T00:00:00Z') - 86400000;
  const re = Date.parse(addDays(rangeEnd, 1) + 'T00:00:00Z') + 86400000;
  for (const b of blockoutList(rawList)) {
    const startMs = Date.parse(b.start);
    const endMs = Date.parse(b.end);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;
    const dur = Math.max(0, endMs - startMs);
    const freq = String(b.repeat_frequency || 'no_repeat').toLowerCase();
    const interval = parseInt(b.repeat_interval, 10);
    const period = String(b.repeat_period || '').toLowerCase();
    const untilMs = b.repeat_until ? Date.parse(b.repeat_until) : NaN;
    const recurring = freq && freq !== 'no_repeat' && freq !== 'none' && Number.isFinite(interval) && interval > 0;
    const push = (s, e) => {
      if (e >= rs && s < re) {
        out.push({
          startMs: s,
          endMs: e,
          start: new Date(s).toISOString(),
          end: new Date(e).toISOString(),
          reason: b.reason || '',
          description: b.description || '',
          confirmed: b.confirmed,
        });
      }
    };
    if (!recurring) {
      push(startMs, endMs);
      continue;
    }
    let unit = period;
    if (!unit) {
      if (freq.includes('week')) unit = 'week';
      else if (freq.includes('day')) unit = 'day';
      else if (freq.includes('month')) unit = 'month';
      else if (freq.includes('year')) unit = 'year';
    }
    if (!unit) {
      push(startMs, endMs);
      continue;
    }
    let cur = startMs;
    for (let guard = 0; guard < 1500 && cur < re; guard++) {
      if (Number.isFinite(untilMs) && cur > untilMs) break;
      push(cur, cur + dur);
      const d = new Date(cur);
      if (unit.startsWith('day')) d.setUTCDate(d.getUTCDate() + interval);
      else if (unit.startsWith('week')) d.setUTCDate(d.getUTCDate() + 7 * interval);
      else if (unit.startsWith('month')) d.setUTCMonth(d.getUTCMonth() + interval);
      else if (unit.startsWith('year')) d.setUTCFullYear(d.getUTCFullYear() + interval);
      else break;
      const next = d.getTime();
      if (!(next > cur)) break;
      cur = next;
    }
  }
  return out;
}

function blockoutCoversDate(occ, date) {
  const w = dayWindow(date, TZ);
  return occ.startMs < w.end && occ.endMs > w.start;
}

function planTimesOverlap(aTimes, bTimes) {
  for (const a of aTimes || []) {
    const as = Date.parse(a.startsAt || a.starts_at);
    const ae = Date.parse(a.endsAt || a.ends_at || a.startsAt || a.starts_at);
    if (!Number.isFinite(as) || !Number.isFinite(ae)) continue;
    for (const b of bTimes || []) {
      const bs = Date.parse(b.startsAt || b.starts_at || b.start || '');
      const be = Date.parse(b.endsAt || b.ends_at || b.end || b.startsAt || b.starts_at || b.start || '');
      if (!Number.isFinite(bs) || !Number.isFinite(be)) continue;
      if (as < be && ae > bs) return true;
    }
  }
  return false;
}

export function emptyDayInfo() {
  return {
    confirmedBlockouts: [],
    unconfirmedBlockouts: [],
    actualConflicts: [],
    potentialConflicts: [],
    unconfirmedCommitments: [],
    otherCommitments: [],
  };
}

// ---------- Rule state ----------

function deriveRuleState(rules, people, rosterPositions, rows, prevLastRow, ignoreAv = false, positionCategories = {}) {
  const r = rules || {};
  const positions = (r.positions || [])
    .map(normalizeName)
    .filter(Boolean)
    .filter((p) => !isShadowPosition(p))
    .filter((p) => !(ignoreAv && isAvCategory(p, positionCategories)));
  const requiredPositions = (r.requiredPositions || positions).filter((p) => positions.includes(p));
  const slotsPerPosition = {};
  for (const [pos, n] of Object.entries(r.slotsPerPosition || {})) {
    if (positions.includes(pos) && Number.isInteger(n) && n > 1) slotsPerPosition[pos] = n;
  }
  const defaults = {
    frequency: (r.defaults && r.defaults.frequency) || 'once_a_month',
    noBackToBack: !(r.defaults && r.defaults.noBackToBack === false),
  };
  const rawPeople = r.people || {};
  const personRules = {};
  const personPositions = {};
  for (const name of people) {
    const pr = rawPeople[name] || {};
    personRules[name] = {
      frequency: pr.frequency || defaults.frequency,
      maxPerMonth: pr.maxPerMonth != null ? pr.maxPerMonth : null,
      priority: !!pr.priority,
      exemptRest: !!pr.exemptRest,
      cannotShareSundayWith: Array.isArray(pr.cannotShareSundayWith) ? pr.cannotShareSundayWith.slice() : [],
      defaultPosition: normalizeName(pr.defaultPosition || ''),
      ignoreOtherAssignments: Array.isArray(pr.ignoreOtherAssignments)
        ? pr.ignoreOtherAssignments.map((x) => String(x || '').trim()).filter(Boolean)
        : [],
      note: pr.note || '',
      onTeam: Object.prototype.hasOwnProperty.call(rosterPositions || {}, name),
    };
    const fromRule = Array.isArray(pr.positions) && pr.positions.length ? pr.positions : null;
    const fromRoster = rosterPositions[name] || [];
    personPositions[name] = (fromRule || fromRoster).filter((p) => positions.includes(p));
  }

  // Hard pair rules: pair never_together plus each person's cannotShareSundayWith.
  const hardPairs = [];
  const hardPairSeen = new Set();
  const addHard = (a, b, note) => {
    if (!a || !b || a === b) return;
    const key = [a, b].sort().join('|');
    if (hardPairSeen.has(key)) return;
    hardPairSeen.add(key);
    hardPairs.push({ a, b, note: note || '' });
  };
  for (const pair of r.pairs || []) {
    if (pair.rule === 'never_together' && Array.isArray(pair.people) && pair.people.length === 2) {
      addHard(pair.people[0], pair.people[1], pair.note);
    }
  }
  for (const name of people) {
    for (const other of personRules[name].cannotShareSundayWith) addHard(name, other, '');
  }
  const lastResortPairs = (r.pairs || [])
    .filter((p) => p.rule === 'last_resort' && Array.isArray(p.people) && p.people.length === 2)
    .map((p) => ({ a: p.people[0], b: p.people[1], note: p.note || '' }));

  // Every-other-week rotation: anchors on the last service of the previous month.
  const rotation = {};
  const firstDate = rows.length ? rows[0].date : null;
  for (const name of people) {
    if (personRules[name].frequency !== 'every_other_week') continue;
    const servedPrevLast =
      !!prevLastRow && firstDate && diffDays(prevLastRow.date, firstDate) <= 7 && (prevLastRow.people || []).includes(name);
    const parity = servedPrevLast ? 1 : 0;
    const expectedKeys = rows.filter((_, i) => i % 2 === parity).map((row) => row.key);
    rotation[name] = { parity, expectedKeys, expectedDates: rows.filter((_, i) => i % 2 === parity).map((row) => row.date) };
  }

  return {
    positions,
    requiredPositions,
    slotsPerPosition,
    defaults,
    personRules,
    personPositions,
    hardPairs,
    lastResortPairs,
    rotation,
    positionRules: (r.positionRules || []).filter((p) => Array.isArray(p.positions) && p.positions.length === 2),
  };
}

// True when an assignment's team or position name matches one of the person's
// ignoreOtherAssignments text matches (case-insensitive, partial match allowed).
export function matchesIgnoredAssignment(patterns, assignment) {
  const list = (patterns || []).map((p) => String(p || '').trim().toLowerCase()).filter(Boolean);
  if (!list.length) return false;
  const a = assignment || {};
  const names = [a.teamName, a.team_name, a.position, a.teamPositionName, a.team_position_name]
    .map((s) => String(s || '').trim().toLowerCase())
    .filter(Boolean);
  return list.some((p) => names.some((n) => n.includes(p)));
}

// ---------- Context ----------

function planMembers(plan, ignoreAv = false, positionCategories = {}) {
  return (plan.members || []).filter(
    (m) => !isDeclined(m.status) && !isShadowPosition(m.position) && !(ignoreAv && isAvCategory(m.position, positionCategories))
  );
}

export function buildContext(input) {
  const folder = input.folder || { id: '', name: '' };
  const month = input.month;
  const ignoreAv = !!(input.ignoreAv != null ? input.ignoreAv : folder.ignore_av);
  const positionCategories = normalizeCategoryMap(
    input.positionCategories || (folder && folder.position_categories) || {}
  );
  const members = (plan) => planMembers(plan, ignoreAv, positionCategories);
  parseMonth(month);
  const rules = input.rules || {};
  const plans = Array.isArray(input.plans) ? input.plans : [];
  const roster = (input.roster || []).map((r) => ({
    name: normalizeName(r.name),
    personId: r.personId != null ? String(r.personId) : '',
    positions: (r.positions || []).map(normalizeName).filter(Boolean),
  }));
  const peopleData = input.peopleData || {};

  const prev = prevMonth(month);
  const next = nextMonth(month);
  const prevRange = monthRange(prev);
  const targetRange = monthRange(month);

  const rosterByName = {};
  for (const r of roster) if (r.name) rosterByName[r.name] = r;
  const rosterPositions = {};
  for (const r of roster) rosterPositions[r.name] = r.positions.slice();

  // People = everyone on the folder's team in Planning Center plus anyone named
  // in the rules file (for example a person found by search who is not on the team yet).
  // Only the team roster (rosterSet) can be scheduled and counts for workload/rest.
  const people = roster.map((r) => r.name).filter(Boolean);
  const rosterSet = new Set(people);
  for (const name of Object.keys(rules.people || {})) {
    if (!people.includes(name)) people.push(name);
  }
  const peopleSet = new Set(people);

  // Plans -> rows (one row per plan, in date order).
  const withDates = plans
    .map((p) => ({ ...p, date: p.date || localDate(p.sortDate || p.sort_date || '') }))
    .filter((p) => /^\d{4}-\d{2}-\d{2}$/.test(p.date))
    .sort((a, b) => a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id)));

  const prevPlans = withDates.filter((p) => p.date >= prevRange.start && p.date <= prevRange.end);
  const targetPlans = withDates.filter((p) => p.date >= targetRange.start && p.date <= targetRange.end);
  const nextPlans = withDates.filter((p) => p.date > targetRange.end);

  const canonicalPerson = (raw) => {
    const n = normalizeName(raw);
    if (peopleSet.has(n)) return n;
    const m = matchName(n, people);
    return m || n;
  };

  const rows = targetPlans.map((p, i) => {
    const dp = dateParts(p.date);
    return {
      key: String(p.id),
      planId: String(p.id),
      date: p.date,
      title: p.title || '',
      times: p.times || [],
      index: i,
      ...dp,
    };
  });

  // Existing Planning Center entries for the target month are kept fixed.
  const existing = {};
  const existingSlots = {};
  for (const plan of targetPlans) {
    const key = String(plan.id);
    const list = [];
    const slots = {};
    for (const m of members(plan)) {
      const name = canonicalPerson(m.name);
      const pos = normalizeName(m.position);
      list.push({
        name,
        pcoName: m.pcoName || m.name || '',
        position: pos,
        status: statusWord(m.status),
        shadow: isShadowPosition(m.position),
      });
      if (!positionsList().includes(pos)) continue;
      if (!slots[pos]) slots[pos] = [];
      if (name && !slots[pos].includes(name)) slots[pos].push(name);
    }
    existing[key] = list;
    existingSlots[key] = slots;
    for (const pos of positionsList()) if (!slots[pos]) slots[pos] = [];
  }

  function positionsList() {
    return (rules.positions || [])
      .map(normalizeName)
      .filter(Boolean)
      .filter((p) => !isShadowPosition(p))
      .filter((p) => !(ignoreAv && isAvCategory(p, positionCategories)));
  }

  // Assignments a person ignores (for example a Cabin team assignment) do not
  // count in previous-month workload for this folder.
  const ignoreByPerson = {};
  for (const [rawName, pr] of Object.entries(rules.people || {})) {
    const patterns = pr && Array.isArray(pr.ignoreOtherAssignments) ? pr.ignoreOtherAssignments : [];
    if (patterns.length) ignoreByPerson[normalizeName(rawName)] = patterns;
  }
  const prevWorkload = {};
  const prevPositions = {};
  for (const p of people) {
    prevWorkload[p] = 0;
    prevPositions[p] = {};
  }
  for (const plan of prevPlans) {
    for (const m of members(plan)) {
      const name = canonicalPerson(m.name);
      if (!rosterSet.has(name)) continue;
      if (matchesIgnoredAssignment(ignoreByPerson[name], { teamName: m.teamName, position: m.position })) continue;
      prevWorkload[name] = (prevWorkload[name] || 0) + 1;
      const pos = normalizeName(m.position) || 'Unknown';
      prevPositions[name][pos] = (prevPositions[name][pos] || 0) + 1;
    }
  }

  const prevLastPlan = prevPlans.length ? prevPlans[prevPlans.length - 1] : null;
  const prevLastRow = prevLastPlan
    ? {
        date: prevLastPlan.date,
        title: prevLastPlan.title || '',
        people: uniq(members(prevLastPlan).map((m) => canonicalPerson(m.name)).filter(Boolean)),
      }
    : null;
  const nextFirstPlan = nextPlans.length ? nextPlans[0] : null;
  const nextFirstRow = nextFirstPlan
    ? {
        date: nextFirstPlan.date,
        title: nextFirstPlan.title || '',
        people: uniq(members(nextFirstPlan).map((m) => canonicalPerson(m.name)).filter(Boolean)),
      }
    : null;

  const derived = deriveRuleState(rules, people, rosterPositions, rows, prevLastRow, ignoreAv, positionCategories);
  const bandPositions = filterByCategory(derived.positions, positionCategories, 'band');

  const availability = {};
  for (const p of people) availability[p] = {};
  for (const row of rows) for (const p of people) availability[p][row.date] = emptyDayInfo();

  const sourceCounts = { planningCenterBlockouts: 0, planningCenterCommitments: 0 };
  const boRangeStart = addDays(targetRange.start, -45);
  const boRangeEnd = addDays(targetRange.end, 120);

  for (const person of people) {
    const pdata = peopleData[person] || {};
    const occs = expandBlockouts(pdata.blockouts || [], boRangeStart, boRangeEnd);
    for (const occ of occs) {
      sourceCounts.planningCenterBlockouts++;
      for (const row of rows) {
        if (!blockoutCoversDate(occ, row.date)) continue;
        const info = availability[person][row.date];
        const rec = {
          source: 'Planning Center',
          reason: occ.reason || occ.description || '',
          start: occ.start,
          end: occ.end,
        };
        if (occ.confirmed) info.confirmedBlockouts.push(rec);
        else info.unconfirmedBlockouts.push(rec);
      }
    }
  }

  for (const person of people) {
    const pdata = peopleData[person] || {};
    for (const c of pdata.commitments || []) {
      if (isDeclined(c.status)) continue;
      if (isShadowPosition(c.position)) continue;
      if (c.serviceTypeId && String(c.serviceTypeId) === String(folder.id)) continue;
      const date = c.date || localDate(c.sortDate || c.sort_date || '');
      if (!date) continue;
      const row = rows.find((r) => r.date === date);
      if (!row) continue;
      const info = availability[person][date];
      const commitTimes = (c.times || []).filter((t) => t.startsAt || t.starts_at);
      const rowTimes = (row.times || []).filter((t) => t.startsAt || t.starts_at);
      const overlaps = commitTimes.length && rowTimes.length ? planTimesOverlap(rowTimes, commitTimes) : null;
      const rec = {
        source: 'Planning Center',
        status: statusWord(c.status),
        serviceTypeName: c.serviceTypeName || c.service_type_name || 'Another service',
        position: c.position || c.team_position_name || '',
        teamName: c.teamName || c.team_name || '',
        times: c.times || [],
        date,
      };
      // ignoreOtherAssignments: skip matching assignments in the availability and
      // conflict check, and never report them as conflicts or other commitments.
      if (matchesIgnoredAssignment((derived.personRules[person] || {}).ignoreOtherAssignments, rec)) continue;
      sourceCounts.planningCenterCommitments++;
      if (overlaps === true) {
        if (rec.status === 'unconfirmed') info.unconfirmedCommitments.push({ ...rec, overlaps: true });
        else info.actualConflicts.push(rec);
      } else if (overlaps === false) {
        if (rec.status === 'unconfirmed') info.unconfirmedCommitments.push({ ...rec, overlaps: false });
        else info.otherCommitments.push(rec);
      } else if (rec.status === 'unconfirmed') {
        info.unconfirmedCommitments.push({ ...rec, overlaps: false, noTimes: true });
      } else {
        info.potentialConflicts.push({ ...rec, noTimes: true });
      }
    }
  }

  const notes = [];
  if (!rows.length) {
    notes.push(`Planning Center has no plans in ${folder.name || 'this folder'} for ${monthLabel(month)}. Create the plans in Planning Center first, then build the schedule again.`);
  }
  const missingTimes = rows.filter((r) => !(r.times || []).some((t) => t.startsAt || t.starts_at));
  if (rows.length && missingTimes.length) {
    notes.push(`${missingTimes.length} plan${missingTimes.length === 1 ? '' : 's'} in ${monthLabel(month)} ${missingTimes.length === 1 ? 'has' : 'have'} no service times in Planning Center. Availability conflicts cannot be checked for ${missingTimes.length === 1 ? 'it' : 'them'}.`);
  }
  if (input.warnings && input.warnings.length) {
    notes.push(...input.warnings.slice(0, 12));
  }

  return {
    month,
    monthLabel: monthLabel(month),
    prevMonth: prev,
    nextMonth: next,
    prevMonthLabel: monthLabel(prev),
    nextMonthLabel: monthLabel(next),
    folder: { id: String(folder.id || ''), name: folder.name || '' },
    ignoreAv,
    positionCategories,
    bandPositions,
    rules,
    rows,
    roster,
    rosterByName,
    rosterPositions,
    people,
    rosterNames: roster.map((r) => r.name),
    existing,
    existingSlots,
    prevWorkload,
    prevPositions,
    prevLastRow,
    nextFirstRow,
    availability,
    sourceCounts,
    notes,
    ...derived,
  };
}

// Rebuild a live context from a stored proposal and the folder's current rules,
// so dropdown edits are checked against the current rules.
export function hydrateContext(output, rulesOverride, options = {}) {
  const c = output.context || {};
  const rules = rulesOverride || output.rules || c.rules || {};
  const rows = output.rows || [];
  const rosterPositions = {};
  for (const r of c.roster || []) rosterPositions[r.name] = (r.positions || []).slice();
  const people = c.people || [];
  const ignoreAv = options && options.ignoreAv != null
    ? !!options.ignoreAv
    : !!(c.ignoreAv != null ? c.ignoreAv : ((output.folder || {}).ignore_av));
  const positionCategories = normalizeCategoryMap(
    (options && options.positionCategories) || c.positionCategories || ((output.folder || {}).position_categories) || {}
  );
  const derived = deriveRuleState(rules, people, rosterPositions, rows, c.prevLastRow || null, ignoreAv, positionCategories);
  const bandPositions = filterByCategory(derived.positions, positionCategories, 'band');
  // Previous-month workload without assignments the person ignores and without
  // AV-category positions when this folder ignores AV.
  const prevWorkload = { ...(c.prevWorkload || {}) };
  for (const [person, posMap] of Object.entries(c.prevPositions || {})) {
    const patterns = (derived.personRules[person] || {}).ignoreOtherAssignments || [];
    let removed = 0;
    for (const [pos, n] of Object.entries(posMap || {})) {
      if (ignoreAv && isAvCategory(pos, positionCategories)) removed += n || 0;
      else if (patterns.length && matchesIgnoredAssignment(patterns, { position: pos })) removed += n || 0;
    }
    if (removed) prevWorkload[person] = Math.max(0, (prevWorkload[person] || 0) - removed);
  }
  return {
    ...c,
    ...derived,
    ignoreAv,
    positionCategories,
    bandPositions,
    prevWorkload,
    rules,
    rows,
    month: output.month,
    monthLabel: output.monthLabel,
    prevMonth: output.prevMonth || (output.month ? prevMonth(output.month) : ''),
    nextMonth: output.nextMonth,
    prevMonthLabel: output.prevMonthLabel,
    nextMonthLabel: output.nextMonthLabel,
    folder: output.folder || { id: '', name: '' },
  };
}

// ---------- Solver ----------

function uniq(list) {
  const out = [];
  for (const x of list) if (!out.includes(x)) out.push(x);
  return out;
}

function cloneSlots(slots) {
  const out = {};
  for (const [k, v] of Object.entries(slots || {})) out[k] = v.slice();
  return out;
}

function availFor(ctx, person, date) {
  return ((ctx.availability || {})[person] || {})[date] || emptyDayInfo();
}

function isHardBlocked(ctx, person, date) {
  const a = availFor(ctx, person, date);
  return a.confirmedBlockouts.length > 0 || a.actualConflicts.length > 0;
}

function availabilityPenalty(ctx, person, date) {
  const a = availFor(ctx, person, date);
  let pen = 0;
  if (a.confirmedBlockouts.length > 0 || a.actualConflicts.length > 0) pen += 1500;
  if (a.unconfirmedBlockouts.length > 0) pen += 250;
  if ((a.unconfirmedCommitments || []).some((c) => c.overlaps)) pen += 250;
  else if ((a.unconfirmedCommitments || []).length > 0) pen += 40;
  if ((a.otherCommitments || []).length > 0) pen += 60;
  if ((a.potentialConflicts || []).length > 0) pen += 120;
  return pen;
}

function capFor(ctx, name) {
  const r = ctx.personRules[name];
  if (!r) return 0;
  if (r.frequency === 'never') return 0;
  if (r.maxPerMonth != null) return r.maxPerMonth;
  if (r.frequency === 'once_a_month') return 1;
  if (r.frequency === 'twice_a_month') return 2;
  if (r.frequency === 'every_other_week') {
    return ctx.rotation[name] ? ctx.rotation[name].expectedKeys.length : 0;
  }
  return Infinity;
}

function allowedOnRow(ctx, name, row) {
  const r = ctx.personRules[name];
  if (!r || r.frequency === 'never') return false;
  if (r.frequency === 'every_other_week') {
    const rot = ctx.rotation[name];
    return !!rot && rot.expectedKeys.includes(row.key);
  }
  return true;
}

function positionsFor(ctx, name) {
  return ctx.personPositions[name] || [];
}

function personScore(ctx, state, row, name, position) {
  const rule = ctx.personRules[name];
  const freq = rule.frequency;
  let pen = 0;
  const servedRows = state.rowsServed[name] || 0;
  if (freq === 'every_week') {
    pen += 1;
  } else {
    if (servedRows === 0) pen += 4;
    else if (servedRows === 1) pen += 16;
    else if (servedRows === 2) pen += 55;
    else pen += 140;
    pen += (ctx.prevWorkload[name] || 0) * 2.5;
  }
  if (rule.priority) pen -= 40;
  // Every-other-week people are strongly preferred on their rotation services;
  // a substitute only fills in when they are blocked or already at their cap.
  if (freq === 'every_other_week') pen -= 100;
  if (!rule.exemptRest && freq !== 'every_week' && ctx.defaults.noBackToBack) {
    const last = state.lastServed[name];
    if (last && diffDays(last, row.date) <= 7 && diffDays(last, row.date) > 0) pen += 100;
    if (
      ctx.nextFirstRow &&
      diffDays(row.date, ctx.nextFirstRow.date) <= 7 &&
      diffDays(row.date, ctx.nextFirstRow.date) > 0 &&
      (ctx.nextFirstRow.people || []).includes(name)
    ) {
      pen += 100;
    }
  }
  for (const pref of ctx.rules.preferences || []) {
    if (pref.person === name && pref.position === position) pen += pref.preference === 'avoid' ? 30 : -10;
  }
  // defaultPosition: strongly prefer this person in that position, and avoid
  // putting them in another position unless needed.
  if (rule.defaultPosition) {
    if (position === rule.defaultPosition) pen -= 60;
    else pen += 50;
  }
  return pen + availabilityPenalty(ctx, name, row.date);
}

function allNames(slots) {
  const out = [];
  for (const list of Object.values(slots || {})) for (const n of list || []) if (!out.includes(n)) out.push(n);
  return out;
}

function hardPairViolationNew(ctx, people, prevPeople) {
  const before = new Set(prevPeople);
  for (const pair of ctx.hardPairs) {
    if (!people.includes(pair.a) || !people.includes(pair.b)) continue;
    if (before.has(pair.a) && before.has(pair.b)) continue; // both were fixed in Planning Center
    return true;
  }
  return false;
}

function positionRuleViolation(ctx, slots, position) {
  for (const rule of ctx.positionRules) {
    if (!rule.positions.includes(position)) continue;
    const other = rule.positions[0] === position ? rule.positions[1] : rule.positions[0];
    if ((slots[position] || []).length && (slots[other] || []).length) return true;
  }
  return false;
}

function buildRowOptions(ctx, state, row) {
  const ex = (ctx.existingSlots || {})[row.key] || {};
  const fixed = {};
  for (const pos of ctx.positions) fixed[pos] = (ex[pos] || []).slice();

  // Replacement rules, e.g. Max Borden replaces Will Vaughan when available.
  const repsUsedDelta = {};
  for (let ri = 0; ri < (ctx.rules.replacements || []).length; ri++) {
    const rep = ctx.rules.replacements[ri];
    const key = `r${ri}`;
    const limit = rep.maxPerMonth || 1;
    if ((state.repsUsed[key] || 0) + (repsUsedDelta[key] || 0) >= limit) continue;
    if (!ctx.positions.includes(rep.position)) continue;
    if (!(ctx.rosterNames || []).includes(rep.by)) continue;
    if (!positionsFor(ctx, rep.by).includes(rep.position)) continue;
    const cur = fixed[rep.position] || [];
    if (cur.length && !cur.every((n) => n === rep.for)) continue;
    // Do not replace when the person being replaced is already fixed in another role today.
    const forElsewhere = ctx.positions.some((p) => p !== rep.position && (fixed[p] || []).includes(rep.for));
    if (forElsewhere) continue;
    if ((state.rowsServed[rep.by] || 0) >= capFor(ctx, rep.by)) continue;
    if (!allowedOnRow(ctx, rep.by, row)) continue;
    if (isHardBlocked(ctx, rep.by, row.date)) continue;
    const fixedElsewhere = ctx.positions.some((p) => p !== rep.position && (fixed[p] || []).includes(rep.by));
    if (fixedElsewhere) continue;
    const fixedNames = allNames(fixed);
    if (hardPairViolationNew(ctx, [...fixedNames, rep.by], fixedNames)) continue;
    fixed[rep.position] = [rep.by];
    repsUsedDelta[key] = (repsUsedDelta[key] || 0) + 1;
  }

  const fixedNames = allNames(fixed);
  let fixedPenalty = 8;
  for (const pos of ctx.positions) {
    for (const name of fixed[pos] || []) {
      if (ctx.personRules[name]) {
        fixedPenalty += personScore(ctx, state, row, name, pos) + (isHardBlocked(ctx, name, row.date) ? 1500 : 0);
      }
    }
  }

  const order = [
    ...ctx.requiredPositions.filter((p) => ctx.positions.includes(p)),
    ...ctx.positions.filter((p) => !ctx.requiredPositions.includes(p)),
  ];

  let partials = [{ slots: cloneSlots(fixed), people: fixedNames.slice(), penalty: fixedPenalty }];

  for (const position of order) {
    const slotsNeeded = Math.max(0, (ctx.slotsPerPosition[position] || 1) - (fixed[position] || []).length);
    if (slotsNeeded === 0) continue;
    const isRequired = ctx.requiredPositions.includes(position);
    const pool = ctx.people.filter((n) => (ctx.rosterNames || []).includes(n) && positionsFor(ctx, n).includes(position));
    const scored = [];
    for (const name of pool) {
      const freq = ctx.personRules[name].frequency;
      if (freq === 'never') continue;
      if ((state.rowsServed[name] || 0) >= capFor(ctx, name)) continue;
      if (!allowedOnRow(ctx, name, row)) continue;
      const penalty = personScore(ctx, state, row, name, position) + (isHardBlocked(ctx, name, row.date) ? 1500 : 0);
      scored.push({ name, penalty });
    }
    scored.sort((a, b) => a.penalty - b.penalty || a.name.localeCompare(b.name));

    const choices = [];
    if (!isRequired) {
      choices.push({ names: [], penalty: 0 });
      for (const c of scored.slice(0, 2)) choices.push({ names: [c.name], penalty: c.penalty - 25 });
    } else if (slotsNeeded === 1) {
      for (const c of scored.slice(0, 4)) choices.push({ names: [c.name], penalty: c.penalty });
      if (!choices.length) choices.push({ names: [], penalty: 0 });
    } else {
      const picks = scored.slice(0, slotsNeeded + 3);
      if (picks.length >= slotsNeeded) {
        const seen = new Set();
        const add = (arr) => {
          const names = arr.map((c) => c.name);
          const key = names.slice().sort().join('|');
          if (seen.has(key)) return;
          seen.add(key);
          choices.push({ names, penalty: arr.reduce((s, c) => s + c.penalty, 0) + 2 * (names.length - 1) });
        };
        const base = picks.slice(0, slotsNeeded);
        add(base);
        for (let i = 0; i < slotsNeeded; i++) {
          for (let j = slotsNeeded; j < picks.length; j++) {
            const arr = base.slice();
            arr[i] = picks[j];
            add(arr);
          }
        }
        choices.sort((a, b) => a.penalty - b.penalty);
        choices.splice(6);
      } else if (picks.length) {
        choices.push({
          names: picks.slice(0, slotsNeeded).map((c) => c.name),
          penalty: picks.reduce((s, c) => s + c.penalty, 0),
        });
      } else {
        choices.push({ names: [], penalty: 0 });
      }
    }

    const next = [];
    for (const part of partials) {
      for (const choice of choices) {
        const slots = cloneSlots(part.slots);
        slots[position] = (slots[position] || []).concat(choice.names);
        const people = [...part.people, ...choice.names];
        if (new Set(people).size !== people.length) continue;
        if (hardPairViolationNew(ctx, people, part.people)) continue;
        if (choice.names.length && positionRuleViolation(ctx, slots, position)) continue;
        next.push({ slots, people, penalty: part.penalty + choice.penalty });
      }
    }
    next.sort((a, b) => a.penalty - b.penalty);
    const kept = [];
    const seen = new Set();
    for (const p of next) {
      const sig = JSON.stringify(p.slots);
      if (seen.has(sig)) continue;
      seen.add(sig);
      kept.push(p);
      if (kept.length >= 12) break;
    }
    if (kept.length) partials = kept;
  }

  for (const p of partials) {
    for (const pair of ctx.lastResortPairs) {
      if (p.people.includes(pair.a) && p.people.includes(pair.b)) p.penalty += 3000;
    }
    p.repsUsedDelta = repsUsedDelta;
  }
  partials.sort((a, b) => a.penalty - b.penalty);

  // Keep variety for constrained positions so scarce people are not always spent early.
  const out = [];
  const seenSig = new Set();
  const add = (p) => {
    const sig = JSON.stringify(p.slots);
    if (seenSig.has(sig)) return;
    seenSig.add(sig);
    out.push(p);
  };
  const top = partials.slice(0, 12);
  for (const p of top) add(p);
  const variedPos = ctx.requiredPositions.find((pos) => {
    if ((ctx.slotsPerPosition[pos] || 1) !== 1) return false;
    const names = new Set(partials.map((p) => (p.slots[pos] || [])[0]).filter(Boolean));
    return names.size > 1 && names.size <= 6;
  });
  if (variedPos) {
    const perName = new Set();
    for (const p of partials) {
      const n = (p.slots[variedPos] || [])[0] || '';
      if (!n || perName.has(n)) continue;
      perName.add(n);
      add(p);
      if (perName.size >= 5) break;
    }
  }
  return out.sort((a, b) => a.penalty - b.penalty);
}

export function solveSchedule(ctx) {
  const rows = ctx.rows || [];
  if (!rows.length) return { schedule: {}, penalty: 0 };
  const initialLast = {};
  if (ctx.prevLastRow && rows.length && diffDays(ctx.prevLastRow.date, rows[0].date) <= 7) {
    for (const p of ctx.prevLastRow.people || []) initialLast[p] = ctx.prevLastRow.date;
  }
  // Count replacement uses already fixed in Planning Center.
  const initialReps = {};
  for (let ri = 0; ri < (ctx.rules.replacements || []).length; ri++) {
    const rep = ctx.rules.replacements[ri];
    let n = 0;
    for (const row of rows) {
      const ex = (ctx.existingSlots || {})[row.key] || {};
      if ((ex[rep.position] || []).includes(rep.by)) n++;
    }
    if (n) initialReps[`r${ri}`] = n;
  }
  let states = [{ counts: {}, rowsServed: {}, lastServed: { ...initialLast }, repsUsed: { ...initialReps }, penalty: 0, schedule: {} }];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const next = [];
    for (const st of states) {
      const options = buildRowOptions(ctx, st, row);
      for (const opt of options) {
        if (!Number.isFinite(opt.penalty)) continue;
        const counts = { ...st.counts };
        const rowsServed = { ...st.rowsServed };
        const lastServed = { ...st.lastServed };
        const repsUsed = { ...st.repsUsed };
        for (const [k, v] of Object.entries(opt.repsUsedDelta || {})) repsUsed[k] = (repsUsed[k] || 0) + v;
        for (const p of opt.people) {
          rowsServed[p] = (rowsServed[p] || 0) + 1;
          lastServed[p] = row.date;
        }
        for (const pos of ctx.positions) {
          for (const p of opt.slots[pos] || []) counts[p] = (counts[p] || 0) + 1;
        }
        next.push({
          counts,
          rowsServed,
          lastServed,
          repsUsed,
          penalty: st.penalty + opt.penalty,
          schedule: { ...st.schedule, [row.key]: opt.slots },
        });
      }
    }
    next.sort((a, b) => a.penalty - b.penalty);
    const seen = new Set();
    const kept = [];
    for (const s of next) {
      const sig = JSON.stringify([s.rowsServed, s.lastServed, s.repsUsed]);
      if (seen.has(sig)) continue;
      seen.add(sig);
      kept.push(s);
      if (kept.length >= 80) break;
    }
    states = kept.length ? kept : states;
  }
  states.sort((a, b) => a.penalty - b.penalty);
  const best = states[0];
  return { schedule: best ? best.schedule : {}, penalty: best ? best.penalty : 0, rowsServed: best ? best.rowsServed : {} };
}

// ---------- Checker ----------

function slotNames(ctx, slots, position) {
  const list = slots && Array.isArray(slots[position]) ? slots[position] : [];
  return list.map((n) => matchName(n, ctx.people) || normalizeName(n)).filter(Boolean);
}

function commitTimeText(c) {
  const times = (c && c.times) || [];
  let start = null;
  let end = null;
  for (const t of times) {
    const s = Date.parse(t.startsAt || t.starts_at || '');
    const e = Date.parse(t.endsAt || t.ends_at || t.startsAt || t.starts_at || '');
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) continue;
    if (start === null || s < start) start = s;
    if (end === null || e > end) end = e;
  }
  if (start === null) return '';
  const sText = localTime(new Date(start).toISOString());
  const eText = localTime(new Date(end).toISOString());
  return ` (${sText}${eText ? '–' + eText : ''})`;
}

export function checkSchedule(schedule, ctx) {
  const rows = ctx.rows || [];
  const violations = [];
  const add = (severity, category, message, extra) => {
    violations.push({ severity, category, message, ...(extra || {}) });
  };
  const totals = {};
  const positionsByPerson = {};
  const servedByPerson = {};
  for (const p of ctx.people) {
    totals[p] = 0;
    positionsByPerson[p] = {};
    servedByPerson[p] = [];
  }
  const dayPeopleByRow = {};

  for (const row of rows) {
    const slots = schedule[row.key] || {};
    const dayPeople = new Map();
    for (const position of ctx.positions) {
      const names = slotNames(ctx, slots, position);
      names.forEach((n) => {
        if (!dayPeople.has(n)) dayPeople.set(n, []);
        dayPeople.get(n).push(position);
        if (ctx.people.includes(n)) {
          totals[n]++;
          positionsByPerson[n][position] = (positionsByPerson[n][position] || 0) + 1;
          if (!servedByPerson[n].includes(row.key)) servedByPerson[n].push(row.key);
        }
      });
      if (ctx.requiredPositions.includes(position) && names.length < 1) {
        add('critical', 'Required position unfilled', `${row.label}: ${position} is unfilled.`, { row: row.key, date: row.date, position });
      }
    }
    dayPeopleByRow[row.key] = dayPeople;
    const dailySet = new Set(dayPeople.keys());

    for (const [person, positions] of dayPeople) {
      if (positions.length > 1) {
        add(
          'critical',
          'Assigned twice in the same service',
          `${person} is assigned ${positions.length} times on ${row.label} (${positions.join(', ')}). Nobody should be assigned twice in the same service.`,
          { row: row.key, date: row.date, person }
        );
      }
    }

    for (const pair of ctx.hardPairs) {
      if (dailySet.has(pair.a) && dailySet.has(pair.b)) {
        add(
          'critical',
          'Pair restriction',
          `${pair.a} and ${pair.b} are both scheduled on ${row.label}. ${pair.note || 'These two must never serve in the same service.'}`,
          { row: row.key, date: row.date, person: pair.a }
        );
      }
    }
    for (const pair of ctx.lastResortPairs) {
      if (dailySet.has(pair.a) && dailySet.has(pair.b)) {
        add(
          'attention',
          'Pair restriction (last resort)',
          `${pair.a} and ${pair.b} are both scheduled on ${row.label}. Use this only when no other available person can fill the role. ${pair.note || ''}`.trim(),
          { row: row.key, date: row.date, person: pair.a }
        );
      }
    }
    for (const rule of ctx.positionRules) {
      const [pa, pb] = rule.positions;
      if (slotNames(ctx, slots, pa).length && slotNames(ctx, slots, pb).length) {
        add(
          'critical',
          'Position conflict',
          `${row.label}: ${pa} and ${pb} are both scheduled. ${rule.note || 'These positions must never be in the same service.'}`,
          { row: row.key, date: row.date }
        );
      }
    }

    for (const [person, positions] of dayPeople) {
      if (!ctx.people.includes(person)) continue;
      const a = availFor(ctx, person, row.date);
      const posText = positions.join(', ');
      const personRule = ctx.personRules[person] || {};
      const ignorePatterns = personRule.ignoreOtherAssignments || [];
      const isIgnored = (c) => matchesIgnoredAssignment(ignorePatterns, { teamName: c.teamName, position: c.position });
      if (personRule.defaultPosition) {
        const off = positions.filter((p) => p !== personRule.defaultPosition);
        if (off.length) {
          add(
            'attention',
            'Default position',
            `${person} usually serves as ${personRule.defaultPosition}, but is scheduled on ${row.label} as ${off.join(', ')}. Review this assignment.`,
            { row: row.key, date: row.date, person, position: posText }
          );
        }
      }
      for (const b of a.confirmedBlockouts || []) {
        add(
          'attention',
          'Confirmed blockout',
          `${person} is scheduled on ${row.label} (${posText}) during a confirmed blockout${b.reason ? `: ${b.reason}` : ''}. Use only if no alternative exists.`,
          { row: row.key, date: row.date, person, position: posText }
        );
      }
      for (const b of a.unconfirmedBlockouts || []) {
        add(
          'attention',
          'Unconfirmed blockout',
          `${person} is scheduled on ${row.label} (${posText}) and has an unconfirmed blockout${b.reason ? `: ${b.reason}` : ''}. Confirm before entering the schedule.`,
          { row: row.key, date: row.date, person, position: posText }
        );
      }
      for (const c of a.actualConflicts || []) {
        if (isIgnored(c)) continue;
        add(
          'attention',
          'Existing commitment conflict',
          `${person} is scheduled on ${row.label} (${posText}) and has a confirmed ${c.serviceTypeName} commitment${c.position ? ` (${c.position})` : ''} at the same time. No other available combination could fill the required position.`,
          { row: row.key, date: row.date, person, position: posText }
        );
      }
      for (const c of a.unconfirmedCommitments || []) {
        if (isIgnored(c)) continue;
        if (c.overlaps) {
          add(
            'attention',
            'Unconfirmed commitment conflict',
            `${person} is scheduled on ${row.label} (${posText}) and has an unconfirmed ${c.serviceTypeName} commitment${c.position ? ` (${c.position})` : ''} at the same time. Confirm before entering the schedule.`,
            { row: row.key, date: row.date, person, position: posText }
          );
        } else {
          add(
            'attention',
            'Unconfirmed commitment',
            `${person} is scheduled on ${row.label} (${posText}) and has an unconfirmed ${c.serviceTypeName} commitment${c.position ? ` (${c.position})` : ''}. Confirm their availability before entering the schedule.`,
            { row: row.key, date: row.date, person, position: posText }
          );
        }
      }
      for (const c of a.otherCommitments || []) {
        if (isIgnored(c)) continue;
        add(
          'attention',
          'Same-day commitment (review)',
          `${person} is scheduled on ${row.label} (${posText}) and also has ${c.serviceTypeName}${c.position ? ` (${c.position})` : ''} that day${commitTimeText(c)}. It does not overlap this folder's service times, but review it before entering the schedule.`,
          { row: row.key, date: row.date, person, position: posText }
        );
      }
      for (const c of a.potentialConflicts || []) {
        if (isIgnored(c)) continue;
        add(
          'attention',
          'Possible commitment conflict',
          `${person} is scheduled on ${row.label} (${posText}) and has a ${c.serviceTypeName} commitment${c.position ? ` (${c.position})` : ''} on the same day with no service times. Review before entering the schedule.`,
          { row: row.key, date: row.date, person, position: posText }
        );
      }
    }
  }

  // Frequency, caps and rotation
  for (const person of ctx.people) {
    const rule = ctx.personRules[person];
    const served = servedByPerson[person] || [];
    const n = served.length;
    if (rule.frequency === 'never' && n > 0) {
      add('critical', 'Rule: never', `${person} is scheduled ${n} time${n === 1 ? '' : 's'} in ${ctx.monthLabel}, but the rule says never.`, { person });
    }
    const explicitCap = rule.maxPerMonth != null ? rule.maxPerMonth : rule.frequency === 'once_a_month' ? 1 : rule.frequency === 'twice_a_month' ? 2 : null;
    if (explicitCap != null && n > explicitCap) {
      add(
        'critical',
        'Monthly maximum exceeded',
        `${person} is scheduled ${n} times in ${ctx.monthLabel}. The rule allows at most ${explicitCap} time${explicitCap === 1 ? '' : 's'}.`,
        { person }
      );
    }
    if (rule.frequency === 'every_other_week' && ctx.rotation[person]) {
      const rot = ctx.rotation[person];
      const expected = rot.expectedKeys;
      const outside = served.filter((k) => !expected.includes(k));
      for (const key of outside) {
        const row = rows.find((r) => r.key === key);
        add('attention', 'Rotation', `${row ? row.date : key}: ${person} is scheduled outside their every-other-week rotation.`, { person, date: row ? row.date : undefined });
      }
      for (const key of expected) {
        if (served.includes(key)) continue;
        const row = rows.find((r) => r.key === key);
        add(
          'attention',
          'Rotation',
          `${row ? row.date : key}: ${person} is not on their every-other-week rotation.${row && isHardBlocked(ctx, person, row.date) ? ' They are blocked or have a conflict that service.' : ''}`,
          { person, date: row ? row.date : undefined }
        );
      }
      if (expected.length && n === 0) {
        add('attention', 'Rotation', `${person} is not scheduled in ${ctx.monthLabel}; their every-other-week rotation was not honored.`, { person });
      }
    }
    if (rule.frequency !== 'never' && explicitCap == null && n >= 3) {
      if (rule.exemptRest || rule.frequency === 'every_week') {
        add('note', 'Weekly role', `${person} has ${n} assignments in ${ctx.monthLabel}; this is expected for a weekly role.`, { person });
      } else {
        add('attention', 'More than two assignments', `${person} has ${n} assignments in ${ctx.monthLabel}. Three or more should be avoided unless necessary.`, { person });
      }
    }
    // Rotation over cap for every_other_week is already reported above; skip duplicate cap noise.
    void totals;
  }

  // Back-to-back services (7 days apart or less), including month boundaries
  const canUseRest = (person) => {
    const r = ctx.personRules[person];
    return r && ctx.defaults.noBackToBack && !r.exemptRest && r.frequency !== 'every_week' && r.frequency !== 'every_other_week';
  };
  const flagPair = (person, d1, d2, note) => {
    add(
      'attention',
      'Back-to-back services',
      `${person} is scheduled on consecutive services: ${d1} and ${d2}${note ? ` (${note})` : ''}.`,
      { person, date: d2 }
    );
  };
  for (let i = 0; i < rows.length - 1; i++) {
    const r1 = rows[i];
    const r2 = rows[i + 1];
    if (diffDays(r1.date, r2.date) > 7) continue;
    const set1 = new Set((dayPeopleByRow[r1.key] || new Map()).keys());
    const set2 = new Set((dayPeopleByRow[r2.key] || new Map()).keys());
    for (const person of ctx.people) {
      if (!canUseRest(person)) continue;
      if (set1.has(person) && set2.has(person)) flagPair(person, r1.date, r2.date, '');
    }
  }
  if (rows.length && ctx.prevLastRow && diffDays(ctx.prevLastRow.date, rows[0].date) <= 7) {
    const firstSet = new Set((dayPeopleByRow[rows[0].key] || new Map()).keys());
    for (const person of ctx.prevLastRow.people || []) {
      if (!canUseRest(person)) continue;
      if (firstSet.has(person)) flagPair(person, ctx.prevLastRow.date, rows[0].date, `across the ${ctx.prevMonthLabel} boundary`);
    }
  }
  if (rows.length && ctx.nextFirstRow && diffDays(rows[rows.length - 1].date, ctx.nextFirstRow.date) <= 7) {
    const lastSet = new Set((dayPeopleByRow[rows[rows.length - 1].key] || new Map()).keys());
    for (const person of ctx.nextFirstRow.people || []) {
      if (!canUseRest(person)) continue;
      if (lastSet.has(person)) flagPair(person, rows[rows.length - 1].date, ctx.nextFirstRow.date, `across the ${ctx.nextMonthLabel} boundary; the next date is already in Planning Center`);
    }
  }

  // Soft position preferences
  for (const row of rows) {
    const slots = schedule[row.key] || {};
    for (const pref of ctx.rules.preferences || []) {
      if (pref.preference !== 'avoid') continue;
      if (!ctx.people.includes(pref.person)) continue;
      if (slotNames(ctx, slots, pref.position).includes(pref.person)) {
        add(
          'attention',
          'Position preference',
          `${row.date}: ${pref.person} is on ${pref.position}. ${pref.note || 'This position should be avoided when possible.'}`,
          { row: row.key, date: row.date, person: pref.person, position: pref.position }
        );
      }
    }
  }

  // Replacement rules, e.g. Max Borden replaces Will Vaughan once a month when available.
  for (const rep of ctx.rules.replacements || []) {
    if (!ctx.people.includes(rep.by) || !ctx.positions.includes(rep.position)) continue;
    const usedRows = rows.filter((r) => slotNames(ctx, schedule[r.key], rep.position).includes(rep.by));
    const max = rep.maxPerMonth || 1;
    if (usedRows.length > max) {
      add(
        'attention',
        'Replacement rule',
        `${rep.by} is scheduled as ${rep.position} ${usedRows.length} times in ${ctx.monthLabel}. They usually replace ${rep.for} up to ${max} time${max === 1 ? '' : 's'} a month.`,
        { person: rep.by }
      );
    } else if (usedRows.length === 0) {
      const eligible = rows.find((r) => {
        if (!allowedOnRow(ctx, rep.by, r) || isHardBlocked(ctx, rep.by, r.date)) return false;
        const ex = (ctx.existingSlots || {})[r.key] || {};
        const pinnedElsewhere = ctx.positions.some((p) => p !== rep.position && (ex[p] || []).includes(rep.by));
        if (pinnedElsewhere) return false;
        return true;
      });
      if (eligible) {
        add(
          'attention',
          'Replacement rule',
          `${rep.by} is available this month but is not scheduled to replace ${rep.for} as ${rep.position}. They usually replace ${rep.for} once a month when available (for example on ${eligible.date}).`,
          { person: rep.by, date: eligible.date, position: rep.position }
        );
      } else {
        add('note', 'Replacement rule', `${rep.by} has no available service in ${ctx.monthLabel} to replace ${rep.for}.`, { person: rep.by });
      }
    }
  }

  // Workload (team roster only; people named in rules who are not on the team
  // never get an assignment, so they do not count here).
  const workload = (ctx.rosterNames && ctx.rosterNames.length ? ctx.rosterNames : ctx.people).map((person) => {
    const posMap = positionsByPerson[person] || {};
    const posParts = [];
    const posOrder = [...ctx.positions, ...Object.keys(posMap).filter((p) => !ctx.positions.includes(p))];
    for (const p of posOrder) {
      if (posMap[p]) posParts.push(posMap[p] > 1 ? `${p} ×${posMap[p]}` : p);
    }
    return {
      person,
      previous: ctx.prevWorkload[person] || 0,
      proposed: totals[person] || 0,
      services: (servedByPerson[person] || []).length,
      positions: posParts.join(', ') || '—',
      positionsMap: posMap,
      previousPositions: (ctx.prevPositions && ctx.prevPositions[person]) || {},
      frequency: ctx.personRules[person].frequency,
    };
  });

  // Recommendation
  const heavy = workload.filter((w) => w.services >= 3 && !ctx.personRules[w.person].exemptRest && !['every_week', 'every_other_week'].includes(w.frequency));
  const zero = workload.filter((w) => w.proposed === 0);
  const once = workload.filter((w) => w.proposed === 1);
  const maxNonWeekly = workload
    .filter((w) => !ctx.personRules[w.person].exemptRest && !['every_week', 'every_other_week'].includes(w.frequency))
    .reduce((m, w) => Math.max(m, w.services), 0);
  const critical = violations.filter((v) => v.severity === 'critical');
  const attention = violations.filter((v) => v.severity === 'attention');
  const points = [];
  if (!heavy.length) {
    points.push(`The schedule is reasonably balanced. Nobody outside weekly roles is above ${Math.max(1, maxNonWeekly)} service${maxNonWeekly > 1 ? 's' : ''}, and everyone on the team is used at most twice.`);
  } else {
    points.push(`Workload needs attention: ${heavy.map((w) => `${w.person} (${w.services})`).join(', ')} ${heavy.length === 1 ? 'has' : 'have'} three or more assignments this month.`);
  }
  const weekly = workload.filter((w) => w.frequency === 'every_week' && w.proposed > 0);
  if (weekly.length) {
    points.push(`Weekly roles: ${weekly.map((w) => `${w.person} (${w.proposed})`).join(', ')}.`);
  }
  const room = [...zero, ...once].map((w) => w.person);
  if (room.length) points.push(`Room to serve more: ${room.join(', ')} ${room.length === 1 ? 'has' : 'have'} 0–1 assignment${room.length === 1 ? '' : 's'} this month.`);
  const availIssues = attention.filter((v) =>
    ['Confirmed blockout', 'Unconfirmed blockout', 'Existing commitment conflict', 'Unconfirmed commitment', 'Unconfirmed commitment conflict', 'Possible commitment conflict', 'Same-day commitment (review)'].includes(v.category)
  );
  if (availIssues.length) {
    points.push(`Availability compromises: ${availIssues.length} flagged item${availIssues.length === 1 ? ' involves' : 's involve'} blockouts or other commitments. Review the exceptions above.`);
  } else {
    points.push('No availability compromises: no confirmed blockout or actual commitment conflict is being ignored.');
  }
  let keptCount = 0;
  let keptUnconfirmed = 0;
  for (const row of rows) {
    const slots = schedule[row.key] || {};
    const ex = (ctx.existingSlots || {})[row.key] || {};
    for (const position of ctx.positions) {
      const exNames = ex[position] || [];
      for (const name of slotNames(ctx, slots, position)) {
        if (!exNames.includes(name)) continue;
        keptCount++;
        const entry = ((ctx.existing || {})[row.key] || []).find((m) => m.name === name && m.position === position && !m.shadow);
        if (entry && entry.status === 'unconfirmed') keptUnconfirmed++;
      }
    }
  }
  if (keptCount) {
    points.push(`Kept ${keptCount} assignment${keptCount === 1 ? '' : 's'} already in Planning Center and filled the open slots around ${keptCount === 1 ? 'it' : 'them'}.`);
    if (keptUnconfirmed) points.push(`${keptUnconfirmed} of the kept Planning Center assignment${keptUnconfirmed === 1 ? ' is' : 's are'} still unconfirmed.`);
  }
  if (critical.length || attention.length) {
    points.push(`Before entering the schedule, review the ${critical.length + attention.length} flagged item${critical.length + attention.length === 1 ? '' : 's'} above.${critical.length ? ' Critical items must be fixed first.' : ''}`);
  } else {
    points.push('No changes are recommended before entering the schedule in Planning Center.');
  }
  points.push('Enter the final schedule in Planning Center by hand. This tool is read-only and never writes to Planning Center.');

  const order = { critical: 0, attention: 1, note: 2 };
  violations.sort(
    (a, b) =>
      order[a.severity] - order[b.severity] ||
      String(a.date || '').localeCompare(String(b.date || '')) ||
      String(a.person || '').localeCompare(String(b.person || '')) ||
      String(a.message).localeCompare(String(b.message))
  );

  return {
    violations,
    workload,
    recommendation: { balanced: !heavy.length && !critical.length, points },
    summary: {
      critical: critical.length,
      attention: attention.length,
      notes: violations.filter((v) => v.severity === 'note').length,
    },
  };
}

// ---------- Full proposal ----------

function serializeContext(ctx) {
  return {
    roster: ctx.roster,
    people: ctx.people,
    rosterNames: ctx.rosterNames,
    prevWorkload: ctx.prevWorkload,
    prevPositions: ctx.prevPositions,
    prevLastRow: ctx.prevLastRow,
    nextFirstRow: ctx.nextFirstRow,
    availability: ctx.availability,
    existing: ctx.existing,
    existingSlots: ctx.existingSlots,
    sourceCounts: ctx.sourceCounts,
    notes: ctx.notes,
    ignoreAv: !!ctx.ignoreAv,
    positionCategories: ctx.positionCategories || {},
    bandPositions: ctx.bandPositions || [],
    rules: ctx.rules,
  };
}

export function buildProposal(input) {
  const ctx = buildContext(input);
  const generatedAt = new Date().toISOString();
  const base = {
    generatedAt,
    month: ctx.month,
    monthLabel: ctx.monthLabel,
    prevMonth: ctx.prevMonth,
    prevMonthLabel: ctx.prevMonthLabel,
    nextMonth: ctx.nextMonth,
    nextMonthLabel: ctx.nextMonthLabel,
    folder: ctx.folder,
    rules: ctx.rules,
    rulesUpdatedAt: input.rulesUpdatedAt || null,
    rulesVersion: input.rulesVersion || null,
  };
  if (!ctx.rows.length) {
    return {
      ...base,
      emptyReason: 'no_plans',
      rows: [],
      schedule: {},
      workload: [],
      violations: [],
      summary: { critical: 0, attention: 0, notes: 0 },
      recommendation: {
        balanced: true,
        points: [
          `Planning Center has no plans in ${ctx.folder.name || 'this folder'} for ${ctx.monthLabel}.`,
          'Create the plans in Planning Center first. Then press Run to build a proposal.',
        ],
      },
      solverPenalty: 0,
      context: serializeContext(ctx),
    };
  }
  const solved = solveSchedule(ctx);
  const checked = checkSchedule(solved.schedule, ctx);
  return {
    ...base,
    rows: ctx.rows,
    positions: ctx.positions,
    requiredPositions: ctx.requiredPositions,
    slotsPerPosition: ctx.slotsPerPosition,
    schedule: solved.schedule,
    workload: checked.workload,
    violations: checked.violations,
    recommendation: checked.recommendation,
    summary: checked.summary,
    solverPenalty: solved.penalty,
    context: serializeContext(ctx),
  };
}

// Copy-ready text table of the current schedule.
export function scheduleToText(output, schedule) {
  const rows = output.rows || [];
  if (!rows.length) return '';
  const header = ['Position', ...rows.map((r) => `${r.date} ${r.title || ''}`.trim())];
  const lines = [header.join('\t')];
  for (const pos of output.positions || (output.context && output.context.rules && output.context.rules.positions) || []) {
    const cells = rows.map((r) => {
      const slots = schedule[r.key] || {};
      const names = slots[pos] || [];
      return names.length ? names.join(' & ') : '—';
    });
    lines.push([pos, ...cells].join('\t'));
  }
  return lines.join('\n');
}
