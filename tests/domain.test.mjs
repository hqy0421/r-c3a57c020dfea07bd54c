import { deepEqual, equal, match, throws } from 'node:assert/strict'
import { test } from 'node:test'
import { answer, begin, replay, total } from '../src/attempts/run.ts'
import { sample } from '../src/graph/sample.ts'
import { checkExercise } from '../src/graph/validate.ts'
import { resolveScoreNext } from '../src/grading/grade.ts'

test('the synthetic exercise has a reachable, valid branching graph', () => {
  deepEqual(checkExercise(sample), [])
})

test('normalized aliases and remediation use their own path and score', () => {
  const direct = answer(begin(sample, 'release-a'), sample, ' ２４　升 ')
  equal(direct.currentNodeId, 'schedule')
  equal(total(direct), 4)
  let remedial = answer(begin(sample, 'release-a'), sample, '18')
  equal(remedial.currentNodeId, 'portion')
  remedial = answer(remedial, sample, '6 升')
  remedial = answer(remedial, sample, '6 轮')
  deepEqual(remedial.steps.map(({ nodeId, points }) => [nodeId, points]), [
    ['tank', 1], ['portion', 2], ['schedule', 4],
  ])
  equal(total(remedial), 7)
  equal(remedial.currentNodeId, null)
  throws(() => answer(remedial, sample, '6 轮'), /已完成/)
})

test('a draft with a bypassed prerequisite is rejected and preview will block the bypass', () => {
  const draft = structuredClone(sample)
  draft.nodes[2].prerequisites.push('portion')
  match(checkExercise(draft).join(' '), /路径并非都完成先修/)
  const attempt = begin(draft, null)
  throws(() => answer(attempt, draft, '24'), /尚未完成/)
  deepEqual(attempt.steps, [])
  equal(answer(attempt, draft, '18').currentNodeId, 'portion')
})

test('a cross-category alias collision and an actual cycle each prevent publication', () => {
  const draft = structuredClone(sample)
  draft.nodes[0].outcomes[1].aliases.push('２４　升')
  draft.nodes[1].fallback.next = 'tank'
  const issues = checkExercise(draft).join(' ')
  match(issues, /命中多个类别/)
  match(issues, /分支存在循环/)
})

test('historical replay rejects a foreign release before using its metadata', () => {
  const attempt = answer(begin(sample, 'old'), sample, '18')
  deepEqual(replay(attempt, { id: 'old', number: 1, exercise: sample })[0].destination, '一份水量')
  throws(() => replay(attempt, { id: 'new', number: 2, exercise: sample }), /其他版本/)
})

test('score bands route by the cumulative total with both endpoints inclusive', () => {
  const draft = structuredClone(sample)
  // “填写了当前水量” normally awards 1 point and goes to 一份水量.
  const filled = draft.nodes[0].outcomes[1]
  filled.scoreRoutes = [
    { id: 'band-low', minScore: 0, maxScore: 0, next: 'portion' },
    { id: 'band-high', minScore: 2, maxScore: 100, next: 'schedule' },
  ]
  deepEqual(checkExercise(draft), [])
  // Default next stays in place for totals no band covers.
  equal(resolveScoreNext(filled, 1), 'portion')
  equal(resolveScoreNext(filled, 0), 'portion')
  equal(resolveScoreNext(filled, 2), 'schedule')
  equal(resolveScoreNext(filled, 100), 'schedule')
  // Raising the rule's points to 2 makes the cumulative 2, so the high band wins.
  filled.points = 2
  const routed = answer(begin(draft, 'r1'), draft, '18')
  equal(routed.currentNodeId, 'schedule')
  equal(routed.steps[0].total, 2)
  equal(routed.steps[0].next, 'schedule')
})

test('overlapping score bands, including a shared endpoint, block publication', () => {
  const draft = structuredClone(sample)
  draft.nodes[0].outcomes[1].scoreRoutes = [
    { id: 'a', minScore: 0, maxScore: 3, next: 'portion' },
    { id: 'b', minScore: 3, maxScore: 5, next: 'schedule' },
  ]
  const issues = checkExercise(draft).join(' ')
  match(issues, /在 3 分指向两个去处/)
  // An interior overlap names the first shared score too.
  draft.nodes[0].outcomes[1].scoreRoutes = [
    { id: 'a', minScore: 0, maxScore: 4, next: 'portion' },
    { id: 'b', minScore: 3, maxScore: 5, next: 'schedule' },
  ]
  match(checkExercise(draft).join(' '), /在 3 分指向两个去处/)
  // Malformed endpoints and missing targets are rejected as well.
  draft.nodes[0].outcomes[1].scoreRoutes = [
    { id: 'c', minScore: 5, maxScore: 3, next: 'portion' },
    { id: 'd', minScore: 1.5, maxScore: 2, next: 'gone' },
  ]
  const broken = checkExercise(draft).join(' ')
  match(broken, /起点不能高于终点/)
  match(broken, /端点须为 0 至 100 的整数/)
  match(broken, /分数区间目标不存在/)
})

test('replay keeps the cumulative total and destination recorded at each step', () => {
  const draft = structuredClone(sample)
  draft.nodes[0].outcomes[1].scoreRoutes = [
    { id: 'jump', minScore: 1, maxScore: 100, next: 'schedule' },
  ]
  let attempt = answer(begin(draft, 'r2'), draft, '18')
  equal(attempt.currentNodeId, 'schedule')
  attempt = answer(attempt, draft, '6 轮')
  const rows = replay(attempt, { id: 'r2', number: 1, exercise: draft })
  deepEqual(rows.map((step) => [step.total, step.destination]), [
    [1, '估算浇灌轮次'],
    [5, null],
  ])
})

test('a legacy step without a stored total still replays with a reconstructed cumulative', () => {
  const attempt = answer(begin(sample, 'legacy'), sample, '18')
  delete attempt.steps[0].total
  const rows = replay(attempt, { id: 'legacy', number: 1, exercise: sample })
  equal(rows[0].total, 1)
  equal(rows[0].destination, '一份水量')
})

test('attempts on an old edition keep the old score bands after a new threshold is published', () => {
  const first = structuredClone(sample)
  first.nodes[0].outcomes[1].scoreRoutes = [
    { id: 'old-band', minScore: 5, maxScore: 100, next: 'schedule' },
  ]
  const oldRelease = { id: 'old-edition', number: 1, publishedAt: '2026-09-01T08:00:00Z', exercise: first }
  const started = begin(first, oldRelease.id)
  // Under edition 1 a total of 1 misses the band and follows the default next.
  const continued = answer(started, first, '18')
  equal(continued.currentNodeId, 'portion')

  const second = structuredClone(first)
  second.nodes[0].outcomes[1].scoreRoutes = [
    { id: 'new-band', minScore: 1, maxScore: 100, next: 'schedule' },
  ]
  const newRelease = { id: 'new-edition', number: 2, publishedAt: '2026-09-02T08:00:00Z', exercise: second }
  // The in-flight attempt resumes against its original snapshot and stays on the old band.
  equal(answer(continued, oldRelease.exercise, '6 升').currentNodeId, 'schedule')
  // A fresh attempt on the new edition immediately takes the new threshold.
  const fresh = answer(begin(second, newRelease.id), second, '18')
  equal(fresh.currentNodeId, 'schedule')
  equal(fresh.steps[0].total, 1)
})

test('score band edges participate in cycle and prerequisite validation', () => {
  const cyclic = structuredClone(sample)
  cyclic.nodes[2].fallback.scoreRoutes = [
    { id: 'loop', minScore: 0, maxScore: 100, next: 'tank' },
  ]
  match(checkExercise(cyclic).join(' '), /分支存在循环/)

  const draft = structuredClone(sample)
  // A node reachable only through a score band still needs its prerequisites on that route.
  draft.nodes.push({
    id: 'extra', title: '额外补救', prompt: '再算一次一份水量。',
    prerequisites: ['portion'],
    outcomes: [{ id: 'extra-one', label: '答对', aliases: ['6'], points: 1, feedback: '', next: 'schedule' }],
    fallback: { id: 'fallback', label: '其他答案', aliases: [], points: 0, feedback: '', next: 'schedule' },
  })
  draft.nodes[0].fallback.scoreRoutes = [
    { id: 'skip', minScore: 0, maxScore: 100, next: 'extra' },
  ]
  match(checkExercise(draft).join(' '), /路径并非都完成先修/)

  const fixed = structuredClone(draft)
  fixed.nodes[3].prerequisites = ['tank']
  deepEqual(checkExercise(fixed), [])
})
