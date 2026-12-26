// Position categories per folder: AV, Band or Other.
// Planning Center teams (for example Audio/Visual, Band, Vocals) give the first
// guess for each position. If a position has no team match, clear names from the
// old AV list and the band name list give the guess. Every guess can be edited
// in the Rules tab and saved per folder. Positions not in a saved map fall back
// to the same guess, so a new Planning Center position never hides silently.

import { isAvPosition } from './av.js';

export const POSITION_CATEGORIES = [
  {
    value: 'av',
    label: 'AV',
    hint: 'Hidden when Show AV positions is off. Left out of Greer builds, conflicts and workload when the folder ignores AV.',
  },
  {
    value: 'band',
    label: 'Band',
    hint: 'Band and vocal positions. They stay visible and schedule as normal.',
  },
  {
    value: 'other',
    label: 'Other',
    hint: 'Any other position. It stays visible and schedules as normal.',
  },
];

export const CATEGORY_VALUES = ['av', 'band', 'other'];

// Names that clearly look like band or vocal roles when Planning Center teams
// do not give a category. "Host" is not guessed as band.
export const BAND_NAME_KEYWORDS = [
  'Worship Leader',
  'Vocals',
  'Vocal',
  'Acoustic',
  'Electric',
  'Keys',
  'Keyboard',
  'Piano',
  'Drums',
  'Bass',
  'Strings',
  'Guitar',
  'Percussion',
];

const AV_TEAM_RE = /\b(audio|visual|av|tech|production|media|light|lighting|video|stream|streaming|broadcast|sound|screens?|projection)\b/i;
const BAND_TEAM_RE = /\b(band|vocals?|vocalists?|worship|music|choir|praise)\b/i;

export function collapsePosition(text) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
}

export function normalizeCategory(value) {
  const v = String(value == null ? '' : value).trim().toLowerCase();
  return CATEGORY_VALUES.includes(v) ? v : '';
}

function words(text) {
  return collapsePosition(text).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

function tokenMatches(token, keyword) {
  if (!token || !keyword) return false;
  if (token === keyword) return true;
  if (token === `${keyword}s`) return true;
  if (`${token}s` === keyword) return true;
  if (keyword.length >= 3 && token.startsWith(keyword)) return true;
  return false;
}

// True when a position name looks like a band or vocal position.
export function isBandName(name, keywords = BAND_NAME_KEYWORDS) {
  const tokens = words(name);
  if (!tokens.length) return false;
  const compact = tokens.join('');
  for (const raw of Array.isArray(keywords) ? keywords : BAND_NAME_KEYWORDS) {
    const kw = words(raw);
    if (!kw.length) continue;
    if (kw.length === 1) {
      if (tokens.some((t) => tokenMatches(t, kw[0]))) return true;
      continue;
    }
    if (compact.includes(kw.join(''))) return true;
    for (let i = 0; i + kw.length <= tokens.length; i++) {
      let ok = true;
      for (let j = 0; j < kw.length; j++) {
        if (!tokenMatches(tokens[i + j], kw[j])) { ok = false; break; }
      }
      if (ok) return true;
    }
  }
  return false;
}

export function teamLooksAv(teamName) {
  return AV_TEAM_RE.test(collapsePosition(teamName));
}

export function teamLooksBand(teamName) {
  return BAND_TEAM_RE.test(collapsePosition(teamName));
}

// Normalize a position -> team names map. Accepts a list of team names or one
// team name text for each position.
export function normalizePositionTeams(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [rawPos, rawTeams] of Object.entries(raw)) {
    const pos = collapsePosition(rawPos);
    if (!pos) continue;
    const list = (Array.isArray(rawTeams) ? rawTeams : [rawTeams])
      .map(collapsePosition)
      .filter(Boolean);
    const merged = [];
    for (const team of list) if (!merged.includes(team)) merged.push(team);
    if (merged.length) out[pos] = merged;
  }
  return out;
}

// Normalize a saved position -> category map. Unknown values are ignored.
export function normalizeCategoryMap(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [rawPos, rawCat] of Object.entries(raw)) {
    const pos = collapsePosition(rawPos);
    const cat = normalizeCategory(rawCat);
    if (pos && cat) out[pos] = cat;
  }
  return out;
}

// All position names to show in the category list: Planning Center positions,
// team positions, rules positions and plan positions. Saved category keys are
// not added on their own, so a position removed from Planning Center drops off
// the list while its saved value stays harmless.
export function positionCatalog(options = {}) {
  const teams = normalizePositionTeams(options.positionTeams || options.teams || {});
  const list = [
    ...(Array.isArray(options.positions) ? options.positions : []),
    ...(Array.isArray(options.planPositions) ? options.planPositions : []),
    ...Object.keys(teams),
  ];
  const out = [];
  for (const raw of list) {
    const pos = collapsePosition(raw);
    if (pos && !out.includes(pos)) out.push(pos);
  }
  out.sort((a, b) => a.localeCompare(b));
  return out;
}

// Position names used in stored Planning Center plans.
export function positionsFromPlans(plans) {
  const out = [];
  for (const plan of Array.isArray(plans) ? plans : []) {
    for (const m of Array.isArray(plan && plan.members) ? plan.members : []) {
      const pos = collapsePosition(m && m.position);
      if (pos && !out.includes(pos)) out.push(pos);
    }
  }
  return out;
}

// First guess for one position. Real Planning Center team names win over name
// matching. If both AV and Band team names fit, AV wins for safety.
export function guessPositionCategory(position, teams = []) {
  const list = (Array.isArray(teams) ? teams : [teams]).map(collapsePosition).filter(Boolean);
  if (list.some(teamLooksAv)) return 'av';
  if (list.some(teamLooksBand)) return 'band';
  if (isAvPosition(position)) return 'av';
  if (isBandName(position)) return 'band';
  return 'other';
}

// Build the effective categories for a folder. Saved categories always win.
// Missing positions get an auto guess; anything unknown is Other (visible).
export function effectivePositionCategories(options = {}) {
  const teams = normalizePositionTeams(options.positionTeams || options.teams || {});
  const saved = normalizeCategoryMap(options.saved || options.savedCategories || {});
  const positions = positionCatalog({
    positions: options.positions || [],
    planPositions: options.planPositions || options.plans || [],
    positionTeams: teams,
    saved,
  });
  const categories = {};
  const guesses = {};
  for (const pos of positions) {
    if (saved[pos]) {
      categories[pos] = saved[pos];
      guesses[pos] = { category: saved[pos], source: 'saved', teams: teams[pos] || [] };
      continue;
    }
    const posTeams = teams[pos] || [];
    const category = guessPositionCategory(pos, posTeams);
    categories[pos] = category;
    const source = posTeams.some(teamLooksAv) || posTeams.some(teamLooksBand)
      ? 'team'
      : isAvPosition(pos) || isBandName(pos)
        ? 'name'
        : 'default';
    guesses[pos] = { category, source, teams: posTeams };
  }
  return { positions, categories, guesses, teams };
}

function lookupCategory(categories, position) {
  if (!categories || typeof categories !== 'object') return '';
  const pos = collapsePosition(position);
  if (!pos) return '';
  const direct = normalizeCategory(categories[pos]);
  if (direct) return direct;
  const lower = pos.toLowerCase();
  for (const [key, value] of Object.entries(categories)) {
    if (collapsePosition(key).toLowerCase() === lower) {
      const cat = normalizeCategory(value);
      if (cat) return cat;
    }
  }
  return '';
}

// Category for a position. A saved or passed category wins. A position missing
// from the map falls back to the same auto guess (AV name list, band names,
// otherwise Other), so no position is silently dropped.
export function categoryForPosition(position, categories) {
  const direct = lookupCategory(categories, position);
  if (direct) return direct;
  return guessPositionCategory(position, []);
}

export function isAvCategory(position, categories) {
  return categoryForPosition(position, categories) === 'av';
}

export function isBandCategory(position, categories) {
  return categoryForPosition(position, categories) === 'band';
}

export function filterByCategory(positions, categories, category) {
  const want = normalizeCategory(category);
  if (!want) return (positions || []).slice();
  return (positions || []).filter((p) => categoryForPosition(p, categories) === want);
}

export function categoryLabel(value) {
  const cat = normalizeCategory(value);
  const found = POSITION_CATEGORIES.find((c) => c.value === cat);
  return found ? found.label : 'Other';
}
