// What a branch changed in harness.baseline.json that only a person may change: CI's check
// (verify --check) that the bar was not lowered by hand. verify writes the file itself and
// only ever tightens it, except through --allow-drop, which records a drop with its reason.
// Every loosening is listed here; CI fails on any unless a person approved it on the pull
// request (HARNESS_BASELINE_APPROVED=true, set from a label).
import { HIGHER_IS_BETTER } from './figures.mjs';

export function baselineLoosened(before, after) {
  const problems = [];
  const newDrops = (after.drops ?? []).length - (before.drops ?? []).length;
  if (newDrops > 0) problems.push(`${newDrops} new drop(s) recorded: ${(after.drops ?? []).slice(-newDrops).map((drop) => drop.reason).join('; ')}`);
  if (newDrops < 0) problems.push(`${-newDrops} recorded drop(s) removed: the list only grows`);

  // The exemptions `init` listed when the harness was adopted: each list only gets shorter.
  for (const [key, what] of [['screenshotExempt', 'screenshot'], ['axeExempt', 'accessibility'], ['routesExempt', 'route']]) {
    const listed = new Set(before[key] ?? []);
    const fresh = (after[key] ?? []).filter((item) => !listed.has(item));
    if (fresh.length > 0) problems.push(`new ${what} exemptions: ${fresh.join(', ')}`);
  }

  // Before adoption the base has no list, and the first one is what verify measured.
  // Removed later, it would count as adoption again and exempt every file over the limit.
  if (before.maxLinesExempt) {
    if (after.maxLinesExempt === undefined) problems.push('maxLinesExempt removed: without it every file over the line limit passes as first adoption');
    for (const [file, lines] of Object.entries(after.maxLinesExempt ?? {})) {
      const was = before.maxLinesExempt[file];
      if (was === undefined) problems.push(`${file} newly exempt from the line limit (${lines} lines)`);
      else if (lines > was) problems.push(`${file} may now have ${lines} lines; the base allowed ${was}`);
    }
  }

  for (const [name, was] of Object.entries(before.figures ?? {})) {
    const now = after.figures?.[name];
    if (now === undefined) problems.push(`figure ${name} removed (it was ${was})`);
    else if (HIGHER_IS_BETTER(name) ? now < was : now > was) problems.push(`figure ${name} loosened from ${was} to ${now}`);
  }
  return problems;
}
