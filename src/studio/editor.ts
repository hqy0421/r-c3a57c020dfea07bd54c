import { newOutcome, newQuestion, newScoreRoute, question, routes, scoreRoutes, type Exercise, type Outcome, type Question, type ScoreRoute } from '../graph/model.ts'
import { checkExercise } from '../graph/validate.ts'
import { button, el, errorText, field, input, select, status } from '../ui.ts'
import { renderMap } from './map.ts'

interface StudioOptions {
  draft: Exercise
  selected: string
  pick: (id: string) => void
  refresh: () => void
  save: () => Promise<void>
  preview: () => void
}

export function renderStudio({ draft, selected, pick, refresh, save, preview }: StudioOptions) {
  const page = el('div', 'studio')
  const info = el('section', 'surface toolbar')
  const commands = el('div', 'actions')
  const message = status()
  const map = el('div')
  const redrawMap = () => map.replaceChildren(renderMap(draft, selected, pick))
  const check = () => {
    const issues = checkExercise(draft)
    message.textContent = issues.length ? issues.join(' ') : '结构有效，可以发布。'
  }
  const saveButton = button('保存草稿', () => {
    saveButton.disabled = true
    void save().then(() => {
      message.textContent = '草稿已保存。'
    }, (error) => {
      message.textContent = errorText(error)
    }).finally(() => {
      saveButton.disabled = false
    })
  }, 'primary')
  commands.append(saveButton, button('检查分支', check), button('试答草稿', preview), button('添加问题', () => {
    const node = newQuestion()
    draft.nodes.push(node)
    pick(node.id)
  }))
  info.append(field('练习名称', input(draft.title, (value) => { draft.title = value })), commands, message)
  page.append(info)
  const layout = el('div', 'studio-layout')
  redrawMap()
  layout.append(map, renderNode(draft, question(draft, selected), refresh, pick, redrawMap, message))
  page.append(layout)
  return page
}

function renderNode(
  draft: Exercise, node: Question, refresh: () => void, pick: (id: string) => void,
  redrawMap: () => void, message: HTMLElement,
) {
  const section = el('section', 'surface editor')
  section.append(el('h2', '', '问题编辑'))
  section.append(
    field('题名', input(node.title, (value) => { node.title = value; redrawMap() })),
    field('题干', input(node.prompt, (value) => { node.prompt = value }, true)),
  )
  const entry = button('设为起始题', () => { draft.entry = node.id; refresh() })
  entry.disabled = draft.entry === node.id
  const remove = button('删除问题', () => {
    const hasReferences = draft.nodes.some((other) => other.id !== node.id &&
      (other.prerequisites.includes(node.id) ||
        routes(other).some((rule) => rule.next === node.id ||
          scoreRoutes(rule).some((band) => band.next === node.id))))
    if (hasReferences) {
      message.textContent = '请先解除指向该题的分支及先修引用。'
      return
    }
    draft.nodes = draft.nodes.filter((other) => other.id !== node.id)
    pick(draft.entry)
  })
  remove.disabled = draft.entry === node.id
  const actions = el('div', 'actions')
  actions.append(entry, remove)
  section.append(actions)
  const prerequisites = el('fieldset')
  prerequisites.append(el('legend', '', '先修题'))
  for (const other of draft.nodes) {
    if (other.id === node.id) continue
    const check = el('input')
    check.type = 'checkbox'
    check.checked = node.prerequisites.includes(other.id)
    check.addEventListener('change', () => {
      node.prerequisites = check.checked ? [...node.prerequisites, other.id] : node.prerequisites.filter((id) => id !== other.id)
      redrawMap()
    })
    const label = el('label', 'checkbox')
    label.append(check, document.createTextNode(other.title || '未命名问题'))
    prerequisites.append(label)
  }
  section.append(prerequisites)
  for (const rule of routes(node)) {
    section.append(renderOutcome(draft, node, rule, refresh, redrawMap))
  }
  section.append(button('添加答案类别', () => { node.outcomes.push(newOutcome()); refresh() }))
  return section
}

function renderOutcome(draft: Exercise, node: Question, rule: Outcome, refresh: () => void, redrawMap: () => void) {
  const group = el('fieldset', 'rule')
  const fallback = rule === node.fallback
  group.append(el('legend', '', fallback ? '兜底规则' : '答案类别'))
  group.append(field('类别名称', input(rule.label, (value) => { rule.label = value; redrawMap() })))
  if (!fallback) {
    group.append(field('等价答案（每行一个）', input(rule.aliases.join('\n'), (value) => {
      rule.aliases = value.split(/\r?\n/).map((alias) => alias.trim()).filter(Boolean)
    }, true)))
  }
  const score = input(String(rule.points), (value) => {
    rule.points = value === '' ? NaN : Number(value)
    redrawMap()
  })
  score.type = 'number'
  score.min = '0'
  score.max = '100'
  const next: [string, string][] = [['', '结束练习'], ...draft.nodes.map((other): [string, string] => [other.id, other.title])]
  group.append(
    field('分数', score),
    field('反馈', input(rule.feedback, (value) => { rule.feedback = value }, true)),
    field('下一题（未命中累计分区间时）', select(rule.next ?? '', next, (value) => { rule.next = value || null; redrawMap() })),
  )
  group.append(renderScoreRoutes(rule, next, refresh, redrawMap))
  if (!fallback) group.append(button('移除此类别', () => {
    node.outcomes = node.outcomes.filter((item) => item.id !== rule.id)
    refresh()
  }))
  return group
}

function renderScoreRoutes(rule: Outcome, next: [string, string][], refresh: () => void, redrawMap: () => void) {
  const group = el('fieldset', 'score-routes')
  group.append(el('legend', '', '按累计分跳转（闭区间，端点含在内）'))
  const bands = scoreRoutes(rule)
  group.append(el('p', 'secondary', '提交本题后按当时累计分匹配；同一累计分不能同时落入两个区间，否则无法发布。未命中任何区间时走上方默认下一题。'))
  for (const band of bands) group.append(renderScoreRoute(rule, band, next, refresh, redrawMap))
  group.append(button('添加分数区间', () => {
    rule.scoreRoutes = [...bands, newScoreRoute()]
    refresh()
  }))
  return group
}

function renderScoreRoute(rule: Outcome, band: ScoreRoute, next: [string, string][], refresh: () => void, redrawMap: () => void) {
  const row = el('div', 'score-route')
  const numberField = (wording: string, value: number, apply: (parsed: number) => void) => {
    const control = input(Number.isNaN(value) ? '' : String(value), (raw) => {
      apply(raw === '' ? NaN : Number(raw))
      redrawMap()
    })
    control.type = 'number'
    control.min = '0'
    control.max = '100'
    return field(wording, control)
  }
  row.append(
    numberField('累计分 ≥', band.minScore, (value) => { band.minScore = value }),
    numberField('累计分 ≤', band.maxScore, (value) => { band.maxScore = value }),
    field('进入题目', select(band.next ?? '', next, (value) => { band.next = value || null; redrawMap() })),
    button('移除区间', () => {
      rule.scoreRoutes = scoreRoutes(rule).filter((item) => item.id !== band.id)
      refresh()
    }),
  )
  return row
}
