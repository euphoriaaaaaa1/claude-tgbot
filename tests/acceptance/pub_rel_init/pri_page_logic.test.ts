// pub-rel-init：管理台页面 LifecycleUX 纯函数（行为 19、20、21）。
// 做法：取 moments/templates/console.html 里 <script id="lifecycleLogic"> 的脚本块，放进 node:vm 的干净上下文执行，
// 只调 ctx.LifecycleUX 上的纯函数；不装库、不开浏览器、不起服务。
// 当前代码里还不存在的函数先用 typeof 断言表达：红来自断言失败，不来自 TypeError。
import { test, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'

const TEMPLATE = join(import.meta.dir, '..', '..', '..', 'moments', 'templates', 'console.html')
const TOKEN = '123456789:' + 'A'.repeat(35)
const NUM_ERR = '信任要填 0 到 100 的整数（半角数字）'
const GATE_MSG = '这个底层还不收关系初始值'

function loadUX(): any {
  const html = readFileSync(TEMPLATE, 'utf8')
  const block = html.match(/<script id="lifecycleLogic">([\s\S]*?)<\/script>/)
  expect(block).not.toBeNull()
  const ctx: any = {}
  vm.createContext(ctx)
  vm.runInContext(block![1], ctx)
  expect(typeof ctx.LifecycleUX).toBe('object')
  return ctx.LifecycleUX
}

function baseForm(relationship?: unknown): any {
  const form: any = { backend: 'claude', bot_id: 'newbot', telegram_token: TOKEN, chat_id: '12345', enabled: true, features: [] }
  if (relationship !== undefined) form.relationship = relationship
  return form
}

function relationshipErrors(UX: any, form: any): Record<string, string> {
  const errors = UX.validateCreate(form)
  const out: Record<string, string> = {}
  for (const key of Object.keys(errors)) if (key.startsWith('relationship_')) out[key] = errors[key]
  return out
}

// ── 行为 19：validateCreate 的 relationship_ 错误 ───────────────────────────

const trustCase = (trust: string) => ({ affection: '5', trust, desire: '5' })

test.each([
  ['三个框都空', { affection: '', trust: '', desire: '' },
    { relationship_affection: '好感没填', relationship_trust: '信任没填', relationship_desire: 'nsfw没填' }],
  ['信任填小数 3.5', trustCase('3.5'), { relationship_trust: NUM_ERR }],
  ['信任填负数 -1', trustCase('-1'), { relationship_trust: NUM_ERR }],
  ['信任填 101', trustCase('101'), { relationship_trust: NUM_ERR }],
  ['信任填字母 abc', trustCase('abc'), { relationship_trust: NUM_ERR }],
  ['信任填科学计数 1e2', trustCase('1e2'), { relationship_trust: NUM_ERR }],
  ['信任填全角数字', trustCase('３０'), { relationship_trust: NUM_ERR }],
  ['信任填 0030（页面比接口严）', trustCase('0030'), { relationship_trust: NUM_ERR }],
  ['合法值（含首尾空白）没有 relationship_ 错误', { affection: ' 030 ', trust: '0', desire: '100' }, {}],
] as Array<[string, any, Record<string, string>]>)(
  '行为19 validateCreate：%s', (_label, relationship, expected) => {
    const UX = loadUX()
    expect(relationshipErrors(UX, baseForm(relationship))).toEqual(expected)
  })

// ── 行为 20：createBody 的 relationship ──────────────────────────────────────

test.each([
  ['带三框值：规整成数', baseForm({ affection: ' 030 ', trust: '0', desire: '100' }),
    { affection: 30, trust: 0, desire: 100 }],
  ['表单没有 relationship 键：输出也没有', baseForm(), undefined],
] as Array<[string, any, Record<string, number> | undefined]>)(
  '行为20 createBody：%s', (_label, form, expected) => {
    const UX = loadUX()
    const body = UX.createBody(form)
    if (expected === undefined) {
      expect(Object.prototype.hasOwnProperty.call(body, 'relationship')).toBe(false)
      return
    }
    expect(body.relationship).toEqual(expected)
    for (const key of ['affection', 'trust', 'desire']) expect(typeof body.relationship[key]).toBe('number')
  })

// ── 行为 21：relationshipOn / createRelationship / reloadFormAfter ───────────

const FORM = {
  backends: [
    { backend: 'claude', create_relationship: true },
    { backend: 'dsh', create_relationship: false },
    { backend: 'x' },
    { backend: 'y', create_relationship: 'true' },
  ],
}
const RAW = { affection: '1', trust: '2', desire: '3' }

function need(UX: any, name: string): (...args: any[]) => any {
  expect(typeof UX[name]).toBe('function')
  return UX[name].bind(UX)
}

const rows: Array<[string, (UX: any) => void]> = [
  ['relationshipOn：只有 create_relationship 严格为 true 才开', (UX) => {
    const on = need(UX, 'relationshipOn')
    expect(on(FORM, 'claude')).toBe(true)
    for (const name of ['dsh', 'x', 'y', 'z']) expect(on(FORM, name)).toBe(false)
    expect(on(null, 'claude')).toBe(false)
  }],
  ['createRelationship：开则原样给三个字符串，其余一律 undefined', (UX) => {
    const create = need(UX, 'createRelationship')
    expect(create(FORM, 'claude', RAW)).toEqual(RAW)
    for (const name of ['dsh', 'x', 'y', 'z']) expect(create(FORM, name, RAW)).toBeUndefined()
    expect(create(null, 'claude', RAW)).toBeUndefined()
  }],
  ['dsh 关着时：校验没有 relationship_ 错误、请求体没有 relationship 键', (UX) => {
    const create = need(UX, 'createRelationship')
    const dshForm = { ...baseForm(), backend: 'dsh', relationship: create(FORM, 'dsh', RAW) }
    expect(relationshipErrors(UX, dshForm)).toEqual({})
    expect(Object.prototype.hasOwnProperty.call(UX.createBody(dshForm), 'relationship')).toBe(false)
  }],
  ['reloadFormAfter：422 且 fields 有 relationship（能力门文案）→ true', (UX) => {
    expect(need(UX, 'reloadFormAfter')({ status: 422, body: { fields: { relationship: GATE_MSG } } })).toBe(true)
  }],
  ['reloadFormAfter：422 且 fields 有 relationship（取值文案）→ true', (UX) => {
    expect(need(UX, 'reloadFormAfter')(
      { status: 422, body: { fields: { relationship: 'relationship.trust 必须是 0-100 的整数' } } })).toBe(true)
  }],
  ['reloadFormAfter：422 但 fields 只有别的字段 → false', (UX) => {
    expect(need(UX, 'reloadFormAfter')({ status: 422, body: { fields: { bot_id: 'x' } } })).toBe(false)
  }],
  ['reloadFormAfter：409 other_side_unknown → false', (UX) => {
    expect(need(UX, 'reloadFormAfter')({ status: 409, body: { code: 'other_side_unknown' } })).toBe(false)
  }],
  ['reloadFormAfter：null → false', (UX) => {
    expect(need(UX, 'reloadFormAfter')(null)).toBe(false)
  }],
]

test.each(rows)('行为21 %s', (_label, check) => {
  check(loadUX())
})
