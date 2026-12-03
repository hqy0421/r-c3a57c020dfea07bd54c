import { scoreRoutes, type Outcome, type Question } from '../graph/model.ts'

export interface Grade {
  outcomeId: string
  label: string
  points: number
  feedback: string
  next: string | null
}

export function normalizeAnswer(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
}

export function selectOutcome(node: Question, answer: string): Outcome {
  const normalized = normalizeAnswer(answer)
  return node.outcomes.find((rule) =>
    rule.aliases.some((alias) => normalizeAnswer(alias) === normalized),
  ) ?? node.fallback
}

// Score bands are inclusive on both ends, so a total at an endpoint enters that band's question.
// Bands without a configured total fall back to the rule's default next question.
export function resolveScoreNext(rule: Outcome, cumulative: number): string | null {
  const band = scoreRoutes(rule).find((candidate) =>
    candidate.minScore <= cumulative && cumulative <= candidate.maxScore,
  )
  return band ? band.next : rule.next
}

export function gradeAnswer(node: Question, answer: string): Grade {
  const match = selectOutcome(node, answer)
  return { outcomeId: match.id, label: match.label, points: match.points, feedback: match.feedback, next: match.next }
}
