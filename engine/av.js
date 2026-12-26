// AV positions that a folder can ignore (for example when another team
// schedules Audio, Video and Lights). One list lives here so it is easy to
// adjust. Matching is case-insensitive on whole words, with a sensible
// substring match for longer keywords ("Videos", "Soundboard", "Cameraman").

export const AV_KEYWORDS = [
  'Audio',
  'Sound',
  'Mix',
  'Mixer',
  'Live Stream',
  'Streaming',
  'Video',
  'Media',
  'Lights',
  'Lighting',
  'Camera',
  'Broadcast',
  'Tech',
  'Production',
  'Screens',
  'Lyrics',
  'Slide',
  'Projection',
  'Director',
  'Resource Download',
];

// The only folder seeded ON for AV ignore.
export const GREER_AV_SEED_NAME = 'Greer 9am & 11am Service';

function collapse(text) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
}

function words(text) {
  return collapse(text).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

export function avIgnoreSeed(name) {
  return collapse(name).toLowerCase() === GREER_AV_SEED_NAME.toLowerCase();
}

function tokenMatches(token, keyword) {
  if (!token || !keyword) return false;
  if (token === keyword) return true;
  if (token === `${keyword}s`) return true;
  if (`${token}s` === keyword) return true;
  if (keyword.length >= 3 && token.startsWith(keyword)) return true;
  return false;
}

// True when a position or team name looks like an AV position.
export function isAvPosition(name, keywords = AV_KEYWORDS) {
  const list = (Array.isArray(keywords) ? keywords : AV_KEYWORDS)
    .map((k) => collapse(k).toLowerCase())
    .filter(Boolean);
  const tokens = words(name);
  if (!tokens.length || !list.length) return false;
  const compact = tokens.join('');
  for (const keyword of list) {
    const kw = keyword.split(/[^a-z0-9]+/).filter(Boolean);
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

// Remove AV positions from a list of position names.
export function filterAvPositions(positions, keywords = AV_KEYWORDS) {
  return (positions || []).filter((p) => !isAvPosition(p, keywords));
}
