// Shared Planning Center plan mapping. Used by scripts/sync.mjs (Node) and the
// month-plans Edge Function (Deno) so schedule_plans rows always have the same
// shape, whatever wrote them. No network and no dependencies.

export function collapse(text) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
}

export function statusWord(raw) {
  const s = String(raw || '').trim().toUpperCase();
  if (s === 'C' || s.startsWith('CONFIRM')) return 'confirmed';
  if (s === 'U' || s.startsWith('UNCONFIRM') || s.startsWith('PEND')) return 'unconfirmed';
  if (s === 'D' || s.startsWith('DECLIN')) return 'declined';
  return '';
}

export function isDeclinedStatus(raw) {
  const s = String(raw || '').trim().toUpperCase();
  return s === 'D' || s.startsWith('DECLIN');
}

// Turn Planning Center team_members rows into the plan members list that
// schedule_plans stores. skipDeclinedShadow (used by month-plans) leaves out
// declined people and shadow positions; sync keeps them and the page hides them.
export function mapTeamMembers(rows, personNameById, options = {}) {
  const skipDeclinedShadow = !!options.skipDeclinedShadow;
  const names = personNameById instanceof Map ? personNameById : new Map();
  const members = [];
  const positionsByPerson = new Map();
  for (const m of Array.isArray(rows) ? rows : []) {
    const a = (m && m.attributes) || {};
    const rel = (m && m.relationships && m.relationships.person && m.relationships.person.data) || null;
    const personId = rel ? String(rel.id) : a.person_id ? String(a.person_id) : '';
    const name = (personId && names.get(personId)) || collapse(a.name || '');
    if (!name) continue;
    const position = collapse(a.team_position_name || '');
    const teamName = collapse(a.team_name || '');
    const status = statusWord(a.status);
    const statusRaw = a.status || '';
    if (skipDeclinedShadow) {
      if (status === 'declined' || isDeclinedStatus(a.status)) continue;
      if (a.shadow || /shadow/i.test(position)) continue;
    }
    if (personId && position && !/shadow/i.test(position)) {
      if (!positionsByPerson.has(personId)) positionsByPerson.set(personId, []);
      positionsByPerson.get(personId).push(position);
    }
    members.push({ name, pcoName: a.name || name, personId, position, teamName, status, statusRaw });
  }
  return { members, positionsByPerson };
}

// One plan record exactly as schedule_plans.plans stores it.
export function buildPlanRecord({ id, date, title, times, memberRows, personNameById, skipDeclinedShadow = false }) {
  const { members, positionsByPerson } = mapTeamMembers(memberRows, personNameById, { skipDeclinedShadow });
  return {
    record: {
      id: String(id),
      date,
      title: title || '',
      times: Array.isArray(times) ? times : [],
      members,
    },
    positionsByPerson,
  };
}

export function plansForMonthRecords(records, month) {
  return (Array.isArray(records) ? records : []).filter((p) => String((p && p.date) || '').startsWith(month));
}

// Same date conversion as engine/dates.js (America/New_York by default).
export function localDate(iso, timeZone = 'America/New_York') {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(ms));
  } catch (e) {
    return new Date(ms).toISOString().slice(0, 10);
  }
}
