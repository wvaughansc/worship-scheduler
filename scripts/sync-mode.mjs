// Decides whether a sync run builds proposals or only refreshes Planning Center
// data (service types, rosters, rules, blockouts, assignments, schedule_plans).
//
// A normal workflow run (cron or hand dispatch with no build input) does NOT
// build proposals. The Run button dispatches the workflow with build: true.
// Locally, pass --build or set BUILD=true.

export function syncBuildMode(argv = [], env = {}) {
  const args = Array.isArray(argv) ? argv : [];
  if (args.some((a) => a === '--build')) return true;
  return String((env && env.BUILD) != null ? env.BUILD : '').trim().toLowerCase() === 'true';
}
