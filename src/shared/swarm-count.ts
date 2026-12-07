/** Preserve clear numeric minimums when the model's size classifier undercounts or returns an open count. */
export function minimumSwarmWorkers(objective: string): number | undefined {
  // Conflicting/corrective prose needs contextual interpretation by the planner, rather than a guessed hard constraint.
  if (/\b(?:instead|rather|actually|but|no longer)\b/i.test(objective)) return undefined
  let minimum: number | undefined
  for (const match of objective.matchAll(/\b(?:at\s+least|minimum\s+of|no\s+fewer\s+than)\s+(\d{1,12})\s+(?:distinct\s+)?(?:agents?|workers?)\b/gi)) {
    const before = objective.slice(Math.max(0, match.index! - 28), match.index)
    if (/\b(?:not|avoid|don't|do not)\b[^.!?]*$/i.test(before)) continue
    const value = Number(match[1]); if (value > 0) minimum = Math.max(minimum ?? 0, value)
  }
  return minimum
}
