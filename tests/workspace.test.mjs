import 'fake-indexeddb/auto'
import { deepEqual, equal, rejects } from 'node:assert/strict'
import { test } from 'node:test'
import { answer, begin, replay, total } from '../src/attempts/run.ts'
import { sample } from '../src/graph/sample.ts'
import { openWorkspace } from '../src/storage/workspace.ts'
test('an in-flight attempt resumes under its original snapshot after edit and republish', async (t) => {
  const name = crypto.randomUUID()
  const workspace = await openWorkspace(name)
  const draft = await workspace.loadDraft(sample)
  const original = await workspace.publish(draft, '2026-09-01T08:00:00Z', 'original')
  const current = begin(original.exercise, original.id, '2026-09-01T08:30:00Z', 'old-attempt')
  await workspace.createAttempt(current)
  const started = answer(current, original.exercise, '18', '2026-09-01T08:31:00Z')
  await workspace.saveAnswer(current, started)

  draft.nodes[0].outcomes[1].aliases = ['18 当前升']
  draft.nodes[0].fallback.points = 3
  draft.nodes[0].fallback.next = 'schedule'
  draft.nodes[1].title = '拆分水量'
  draft.nodes[1].outcomes[0].points = 9
  const edited = await workspace.publish(draft, '2026-09-02T08:00:00Z', 'edited')
  workspace.close()

  const reopened = await openWorkspace(name)
  t.after(() => reopened.close())
  const [newest, oldest] = await reopened.listReleases()
  const [saved] = await reopened.listAttempts()
  equal(newest.id, edited.id)
  equal(oldest.id, original.id)
  equal(saved.currentNodeId, 'portion')
  const continued = answer(saved, oldest.exercise, '6')
  await reopened.saveAnswer(saved, continued)
  equal(total(continued), 3)
  deepEqual(replay(continued, oldest).map((step) => step.question.title), ['水箱刻度', '一份水量'])
  const fresh = begin(newest.exercise, newest.id)
  await reopened.createAttempt(fresh)
  const next = answer(fresh, newest.exercise, '18')
  equal(next.currentNodeId, 'schedule')
  equal(total(next), 3)
  equal(next.steps[0].outcomeId, 'fallback')
  equal((await reopened.loadDraft(sample)).nodes[1].title, '拆分水量')
})

test('failed publication rolls back and concurrent editions receive unique numbers', async (t) => {
  const name = crypto.randomUUID()
  const first = await openWorkspace(name)
  const second = await openWorkspace(name)
  t.after(() => { first.close(); second.close() })
  const draft = structuredClone(sample)
  const releases = await Promise.all([first.publish(draft), second.publish(draft)])
  deepEqual(releases.map((release) => release.number).sort(), [1, 2])
  draft.title = '无法替换已保存草稿'
  await rejects(first.publish(draft, '2026-09-01T08:00:00Z', releases[0].id))
  equal((await first.loadDraft(sample)).title, sample.title)
  equal((await first.listReleases()).length, 2)
})

test('a losing tab cannot overwrite an answer or save a draft preview as formal work', async (t) => {
  const name = crypto.randomUUID()
  const first = await openWorkspace(name)
  const second = await openWorkspace(name)
  t.after(() => { first.close(); second.close() })
  const release = await first.publish(sample)
  const attempt = begin(sample, release.id)
  await first.createAttempt(attempt)
  const [stale] = await second.listAttempts()
  const direct = answer(attempt, sample, '24')
  await first.saveAnswer(attempt, direct)
  await rejects(second.saveAnswer(stale, answer(stale, sample, '18')), /其他标签页/)
  await rejects(first.createAttempt(begin(sample, null)), /正式尝试/)
  deepEqual(await second.listAttempts(), [direct])
})

test('conflicting score bands block publication and a republished threshold only affects new attempts', async (t) => {
  const name = crypto.randomUUID()
  const workspace = await openWorkspace(name)
  t.after(() => workspace.close())
  const firstDraft = structuredClone(sample)
  firstDraft.nodes[0].outcomes[1].scoreRoutes = [
    { id: 'low', minScore: 0, maxScore: 3, next: 'portion' },
    { id: 'high', minScore: 3, maxScore: 100, next: 'schedule' },
  ]
  await rejects(workspace.publish(firstDraft), /在 3 分指向两个去处/)
  equal((await workspace.listReleases()).length, 0)

  firstDraft.nodes[0].outcomes[1].scoreRoutes = [
    { id: 'high', minScore: 5, maxScore: 100, next: 'schedule' },
  ]
  const oldRelease = await workspace.publish(firstDraft, '2026-09-01T08:00:00Z', 'edition-1')
  const attempt = begin(oldRelease.exercise, oldRelease.id, '2026-09-01T08:30:00Z', 'kept-attempt')
  await workspace.createAttempt(attempt)
  const answered = answer(attempt, oldRelease.exercise, '18', '2026-09-01T08:31:00Z')
  await workspace.saveAnswer(attempt, answered)
  equal(answered.currentNodeId, 'portion')

  const nextDraft = structuredClone(firstDraft)
  nextDraft.nodes[0].outcomes[1].scoreRoutes = [
    { id: 'lowered', minScore: 1, maxScore: 100, next: 'schedule' },
  ]
  const newRelease = await workspace.publish(nextDraft, '2026-09-02T08:00:00Z', 'edition-2')

  const [saved] = await workspace.listAttempts()
  const resumed = answer(saved, oldRelease.exercise, '6 升')
  await workspace.saveAnswer(saved, resumed)
  equal(total(resumed), 3)
  deepEqual(replay(resumed, oldRelease).map((step) => [step.total, step.destination]), [
    [1, '一份水量'],
    [3, '估算浇灌轮次'],
  ])

  const fresh = begin(newRelease.exercise, newRelease.id)
  await workspace.createAttempt(fresh)
  const routed = answer(fresh, newRelease.exercise, '18')
  equal(routed.currentNodeId, 'schedule')
  equal(routed.steps[0].total, 1)
})
