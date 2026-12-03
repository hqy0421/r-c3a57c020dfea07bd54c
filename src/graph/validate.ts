import { normalizeAnswer } from '../grading/grade.ts'
import { destinationsOf, routes, scoreRoutes, type Exercise, type NodeId, type Outcome, type Question, type ScoreRoute } from './model.ts'

const integerScore = (value: number) => Number.isInteger(value) && value >= 0 && value <= 100

export function checkExercise(exercise: Exercise): string[] {
  const issues = new Set<string>()
  const nodes = new Map(exercise.nodes.map((node) => [node.id, node]))
  if (!exercise.title.trim()) issues.add('请输入练习名称。')
  if (nodes.size !== exercise.nodes.length) issues.add('问题 ID 重复。')
  if (!nodes.has(exercise.entry)) issues.add('请选择有效的起始题。')

  for (const node of exercise.nodes) {
    const name = node.title || node.id
    if (!node.title.trim() || !node.prompt.trim()) issues.add(name + '需要题名和题干。')
    const prerequisiteIds = new Set(node.prerequisites)
    if (prerequisiteIds.size !== node.prerequisites.length) issues.add(name + '有重复先修。')
    for (const id of prerequisiteIds) {
      if (id === node.id || !nodes.has(id)) issues.add(name + '有无效先修。')
    }
    const aliases = new Map<string, string>()
    const outcomeIds = new Set<string>()
    for (const rule of routes(node)) {
      if (outcomeIds.has(rule.id)) issues.add(name + '有重复的答案类别 ID。')
      outcomeIds.add(rule.id)
      if (!rule.label.trim()) issues.add(name + '有未命名的答案类别。')
      if (!Number.isInteger(rule.points) || rule.points < 0 || rule.points > 100) {
        issues.add(name + '的分数须为 0 至 100 的整数。')
      }
      if (rule.next !== null && !nodes.has(rule.next)) issues.add(name + '的分支目标不存在。')
      if (rule !== node.fallback && !rule.aliases.length) issues.add(name + '的答案类别需要至少一个等价答案。')
      for (const alias of rule.aliases.map(normalizeAnswer)) {
        if (!alias) issues.add(name + '有空的等价答案。')
        if (aliases.has(alias) && aliases.get(alias) !== rule.id) issues.add(name + '的答案“' + alias + '”命中多个类别。')
        aliases.set(alias, rule.id)
      }
      checkScoreRoutes(node, rule, issues, nodes)
    }
  }

  const visited = new Set<NodeId>()
  const active = new Set<NodeId>()
  const order: Question[] = []
  let cyclic = false
  function visit(id: NodeId) {
    const node = nodes.get(id)
    if (!node) return
    if (active.has(id)) {
      cyclic = true
      return
    }
    if (visited.has(id)) return
    visited.add(id)
    active.add(id)
    for (const rule of routes(node)) {
      for (const target of destinationsOf(rule)) {
        if (target !== null) visit(target)
      }
    }
    active.delete(id)
    order.push(node)
  }

  visit(exercise.entry)
  for (const node of exercise.nodes) {
    if (!visited.has(node.id)) issues.add('从起始题无法到达“' + node.title + '”。')
  }
  if (cyclic) issues.add('分支存在循环。')

  if (!cyclic) {
    // A prerequisite is guaranteed only when it is in every predecessor's history.
    const guaranteedBefore = new Map<NodeId, Set<NodeId>>([[exercise.entry, new Set()]])
    for (const node of order.reverse()) {
      const seen = guaranteedBefore.get(node.id)!
      for (const id of node.prerequisites) {
        if (!seen.has(id) && nodes.has(id)) {
          issues.add('到达“' + node.title + '”的路径并非都完成先修“' + nodes.get(id)!.title + '”。')
        }
      }
      const after = new Set([...seen, node.id])
      for (const rule of routes(node)) {
        for (const target of destinationsOf(rule)) {
          if (target === null || !nodes.has(target)) continue
          const previous = guaranteedBefore.get(target)
          guaranteedBefore.set(target, previous
            ? new Set([...previous].filter((id) => after.has(id))) : new Set(after))
        }
      }
    }
  }
  return [...issues]
}

function checkScoreRoutes(
  node: Question, rule: Outcome, issues: Set<string>, nodes: Map<NodeId, Question>,
) {
  const name = (node.title || node.id) + '的“' + rule.label + '”'
  const bands = scoreRoutes(rule)
  const bandIds = new Set<string>()
  for (const band of bands) {
    if (bandIds.has(band.id)) issues.add(name + '有重复的分数区间 ID。')
    bandIds.add(band.id)
    if (!integerScore(band.minScore) || !integerScore(band.maxScore)) {
      issues.add(name + '的分数区间端点须为 0 至 100 的整数。')
    } else if (band.minScore > band.maxScore) {
      issues.add(name + '的分数区间起点不能高于终点。')
    }
    if (band.next !== null && !nodes.has(band.next)) issues.add(name + '的分数区间目标不存在。')
  }
  // Bands are closed intervals: a total shared by two bands would have two destinations,
  // so touching endpoints (e.g. [0,3] and [3,5]) are reported as a conflict at 3.
  const valid = bands.filter((band) => integerScore(band.minScore) && integerScore(band.maxScore) && band.minScore <= band.maxScore)
  for (let i = 0; i < valid.length; i += 1) {
    for (let j = i + 1; j < valid.length; j += 1) {
      const conflict = overlapAt(valid[i], valid[j])
      if (conflict !== null) issues.add(name + '的分数区间在 ' + conflict + ' 分指向两个去处。')
    }
  }
}

function overlapAt(a: ScoreRoute, b: ScoreRoute): number | null {
  const low = Math.max(a.minScore, b.minScore)
  const high = Math.min(a.maxScore, b.maxScore)
  return low <= high ? low : null
}
