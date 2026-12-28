// The "Start with AI" prompt lives in this one file. The page copies the text
// built here together with the folder's current rules file.

import { describeRulesFormat } from './rules-format.js';

export function buildAiPrompt({ folder, rules, roster, pcoPeople, positions }) {
  const folderName = (folder && folder.name) || (rules && rules.folderName) || 'this folder';
  const folderId = (folder && folder.id) || (rules && rules.folderId) || '';
  const lines = [];

  lines.push('You are helping a worship leader write a scheduling rules file for a worship scheduling app.');
  lines.push('Ask me short clarifying questions when something is unclear. When you are ready, return ONE JSON object that follows the exact format below. Do not add comments or text inside the JSON.');
  lines.push('');
  lines.push('## Folder');
  lines.push(`Folder name: ${folderName}`);
  lines.push(`Planning Center service type id: ${folderId}`);
  lines.push(`Positions in Planning Center for this folder: ${(positions || []).length ? positions.join(', ') : '(none found yet)'}`);
  lines.push('');
  lines.push('## People on the team in Planning Center');
  if ((roster || []).length) {
    for (const person of roster) {
      const pos = (person.positions || []).length ? person.positions.join(', ') : 'no positions found yet';
      lines.push(`- ${person.name} — ${pos}`);
    }
  } else {
    lines.push('- (no team members found yet)');
  }
  lines.push('');
  lines.push('## Other people in Planning Center (not on this folder team yet)');
  if ((pcoPeople || []).length) {
    lines.push(pcoPeople.map((p) => p.fullName || p.full_name || p).join(', '));
  } else {
    lines.push('(none)');
  }
  lines.push('');
  lines.push('People on the team can be scheduled in the positions listed above. People who are not on the team can be named in the rules file, but the leader must add them to the team in Planning Center before they can be scheduled.');
  lines.push('');
  lines.push('## Current rules file for this folder (JSON)');
  lines.push(JSON.stringify(rules || {}, null, 2));
  lines.push('');
  lines.push('## Rules file format (exact)');
  lines.push(describeRulesFormat());
  lines.push('');
  lines.push('## What to do');
  lines.push('1. Ask me what rules I want for this folder. Good questions: how often each person or role should serve (every week, every other week, up to twice a month, once a month, never, or no limit), who must never serve together, which positions must never be in the same service, which people are priority or exempt from rest rules, which position each person usually fills (defaultPosition), which assignments in other services to ignore (ignoreOtherAssignments, for example an assignment in another service type), and any replacement rules with their monthly limit (maxPerMonth, 1 to 10).');
  lines.push('2. Return the complete rules file as one JSON object with "schemaVersion": 2 and all 12 top-level fields from the format section. Keep the current rules I already have unless I ask to change them.');
  lines.push('3. Use only people and positions from the lists above. Use the exact field names, values and JSON shape from the format section and the worked examples. Do not invent new fields.');
  lines.push('4. Make sure every rule I ask for is written with the exact rule type explained in the format section, including action (replacement) rules, ignoreOtherAssignments, defaultPosition, frequency, maxPerMonth and pair rules. If you are unsure which rule type fits, ask me first.');
  lines.push('5. After the JSON, add a short plain-language list of what you changed from the current rules file.');

  return lines.join('\n');
}
