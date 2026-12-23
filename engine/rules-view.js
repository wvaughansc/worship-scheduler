// Pure helpers for the Rules tab people list.
//
// The Rules tab list is built from the folder's team roster only (the people on
// the service type's team in Planning Center). The pco_people snapshot is used
// only by the search box, so a leader can find a person who is not on the team
// yet. Such a person gets no rules row until they are added to the team in
// Planning Center and the next sync brings them into the roster.

import { normalizeName } from './rules.js';

// Team roster names only, in roster order. Exact duplicate names (same letters,
// any case) are listed once.
export function teamPeople(roster) {
  const out = [];
  const seen = new Set();
  for (const entry of roster || []) {
    const name = normalizeName(typeof entry === 'string' ? entry : entry && entry.name);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

// Split the people named in a rules file into:
// - team: names on the folder's team roster (they get a row in the Rules list)
// - pending: names not on the team yet (no row; shown as a flagged note)
export function splitRulePeople(rulePeople, roster) {
  const team = teamPeople(roster);
  const teamKeys = new Set(team.map((n) => n.toLowerCase()));
  const pending = [];
  const pendingKeys = new Set();
  for (const raw of Object.keys(rulePeople || {})) {
    const name = normalizeName(raw);
    if (!name) continue;
    const key = name.toLowerCase();
    if (teamKeys.has(key) || pendingKeys.has(key)) continue;
    pendingKeys.add(key);
    pending.push(name);
  }
  return { team, pending };
}

// Search the team roster and the Planning Center people snapshot.
// - team: roster matches ("already on the team")
// - outside: people in Planning Center who are not on the team and do not
//   already have a pending rule.
export function searchPeople({ roster, pcoPeople, query, rulePeople, limitTeam = 6, limitOutside = 8 }) {
  const q = normalizeName(query).toLowerCase();
  const result = { team: [], outside: [] };
  if (!q) return result;
  const team = teamPeople(roster);
  const teamKeys = new Set(team.map((n) => n.toLowerCase()));
  result.team = team.filter((n) => n.toLowerCase().includes(q)).slice(0, limitTeam);
  const pendingKeys = new Set(
    Object.keys(rulePeople || {})
      .map((n) => normalizeName(n).toLowerCase())
      .filter(Boolean)
  );
  const seen = new Set();
  for (const person of pcoPeople || []) {
    const name = normalizeName(typeof person === 'string' ? person : person && person.full_name);
    if (!name) continue;
    const key = name.toLowerCase();
    if (!key.includes(q) || teamKeys.has(key) || pendingKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    result.outside.push(name);
    if (result.outside.length >= limitOutside) break;
  }
  return result;
}

// The note shown when a leader picks a person who is not on the team.
export function teamNote(name, folderName) {
  return `Add ${name} to the team for ${folderName} in Planning Center so they show up automatically next time.`;
}
