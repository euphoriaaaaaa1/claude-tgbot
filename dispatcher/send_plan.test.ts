import { test, expect } from 'bun:test'
import { buildSendPlan, voiceForBubbles, chunkText, planVoiceAtEnd } from './send_plan'

const kinds = (p: ReturnType<typeof buildSendPlan>) => p.plan.map(i => i.kind === 'file' ? `f${i.index}` : 't').join(',')

test('无标记：文字在前，图全部压尾（旧行为不变）', () => {
  const r = buildSendPlan('你好\n\n吃了吗', 2)
  expect(kinds(r)).toBe('t,f0,f1')
  expect(r.cleanText).toBe('你好\n\n吃了吗')
})

test('标记插中间：文-图-文', () => {
  const r = buildSendPlan('刚拍的\n\n[[图1]]\n\n好看吗', 1)
  expect(kinds(r)).toBe('t,f0,t')
})

test('无数字标记按顺序取图', () => {
  const r = buildSendPlan('a[[图]]b[[图]]c', 2)
  expect(kinds(r)).toBe('t,f0,t,f1,t')
})

test('两张图只点名一张：另一张压尾', () => {
  const r = buildSendPlan('a\n\n[[图2]]\n\nb', 2)
  expect(kinds(r)).toBe('t,f1,t,f0')
})

test('越界标记吞掉不发也不漏原文', () => {
  const r = buildSendPlan('a[[图5]]b', 1)
  expect(kinds(r)).toBe('t,t,f0')
  expect(r.cleanText).toBe('ab')
})

test('重复点名同一张只发一次', () => {
  const r = buildSendPlan('[[图1]]x[[图1]]', 1)
  expect(kinds(r)).toBe('f0,t')
})

test('纯标记无文字：只发图', () => {
  const r = buildSendPlan('[[图]]', 1)
  expect(kinds(r)).toBe('f0')
  expect(r.cleanText).toBe('')
})

test('图片写法与空格容忍', () => {
  const r = buildSendPlan('a[[图片 1]]b[[图 ]]c', 2)
  expect(kinds(r)).toBe('t,f0,t,f1,t')
})

test('cleanText 去标记且压掉多余空行', () => {
  const r = buildSendPlan('a\n\n[[图1]]\n\nb', 1)
  expect(r.cleanText).toBe('a\n\nb')
})

test('文本为空只有图：不产生空文字项', () => {
  const r = buildSendPlan('', 2)
  expect(kinds(r)).toBe('f0,f1')
})

// voiceForBubbles：白盒边界（/send 经 planVoiceAtEnd 用它选段）。
// 照抄 /send 生成文字气泡的写法（dispatcher.ts 顶层即运行、不能 import），用来核对"返回值长度恒等于文字气泡数"；
// 只核对这份照抄，不保护 /send 本身（/send 的切法由 tests/acceptance/pub_voice_merge 用真实请求覆盖）
const sendBubbles = (text: string, fileCount: number, split: boolean, limit: number, mode: 'length' | 'newline') => {
  const out: string[] = []
  for (const it of buildSendPlan(text, fileCount).plan) {
    if (it.kind !== 'text') continue
    const paragraphs = split ? it.text.split('\n\n').map(s => s.trim()).filter(s => s.length > 0) : (it.text.trim() ? [it.text] : [])
    for (const p of paragraphs) for (const c of chunkText(p, limit, mode)) out.push(c)
  }
  return out
}

test('voiceForBubbles：返回值长度恒等于 /send 切出的文字气泡数', () => {
  const texts = [
    '', '甲', '甲\n\n乙', '甲\n\n\n乙', '甲\n\n\n\n乙', '\n\n\n甲\n\n\n', '[[图1]]', '[[图]][[图]]',
    '甲[[图1]]乙\n\n丙', '甲\n[[图1]]\n丙', '甲\n\n\n[[图1]]\n\n丙', '[[图\n\n1]]\n\n乙', '甲[[图 \n\n 2]]乙',
    'a\n[[图]]\n\nb[[图]]c', '  \n\n  [[图1]]  \n\n  ', '一二三四五六七\n八 九 十 十一 十二', 'a          b\n\nc d e f g h',
  ]
  const configs = [[4096, 'length'], [3, 'length'], [3, 'newline'], [5, 'newline']] as const
  for (const t of texts) for (const split of [true, false]) for (const [limit, mode] of configs) {
    const got = voiceForBubbles(t, 2, split, ['音'], limit, mode).length
    expect({ t, split, limit, mode, n: got }).toEqual({ t, split, limit, mode, n: sendBubbles(t, 2, split, limit, mode).length })
  }
})

test('voiceForBubbles：规则 2(c) 超出 voiceChunks 长度的没气泡段不参与判定', () => {
  // 图2 段（编号 3）超出语音条数不看；图1 段留了空位 → 按原文段对齐，戊段没有语音取空串（按气泡对齐会是 甲音、空、丙音）
  expect(voiceForBubbles('甲\n\n[[图1]]\n\n丙\n\n[[图2]]\n\n戊', 2, true, ['甲音', '', '丙音'])).toEqual(['甲音', '丙音', ''])
})

test('voiceForBubbles：标记内的空白带空行时，原文段照整篇空行切，标记两半不算文字', () => {
  // 原文段为 "[[图"、"1]]"、"乙"，前两段都没有气泡
  expect(voiceForBubbles('[[图\n\n1]]\n\n乙', 1, true, ['', '', '乙音'])).toEqual(['乙音'])
  expect(voiceForBubbles('甲[[图\n\n1]]乙', 1, true, ['甲音', '乙音'])).toEqual(['甲音', '乙音'])
})

test('voiceForBubbles：奇数个换行贴着标记时，原文段与整篇 split 一致', () => {
  // 整篇切段为 "甲"、"\n[[图1]]"、"丙"，中间那段只有标记
  expect(voiceForBubbles('甲\n\n\n[[图1]]\n\n丙', 1, true, ['甲音', '', '丙音'])).toEqual(['甲音', '丙音'])
})

test('voiceForBubbles：voiceChunks 有空位或非字符串元素按空串处理，不抛', () => {
  // eslint-disable-next-line no-sparse-arrays
  const sparse = [, '乙音'] as unknown as string[]
  expect(voiceForBubbles('甲\n\n乙', 0, true, sparse)).toEqual(['', '乙音'])
  expect(voiceForBubbles('甲\n\n[[图1]]\n\n丙', 1, true, [null, 7, '丙音'] as unknown as string[])).toEqual(['', '丙音'])
})

test('voiceForBubbles：不分段时有图片标记也按气泡对齐，与改前相同', () => {
  // 标记把文字切成 "甲\n\n" 与 "\n\n丙" 两块，各出一个气泡，依次取第 0、1 条
  expect(voiceForBubbles('甲\n\n[[图1]]\n\n丙', 1, false, ['甲音', '', '丙音'])).toEqual(['甲音', ''])
})

test('chunkText：非整数上限与向下取整后切法相同（/send 据此把 limit 取整后传给 voiceForBubbles）', () => {
  const samples = ['一二三四五六七八九', 'ab cd\nef gh ij', 'a\n\nbcdef ghij\nk', '          x']
  for (const s of samples) for (const mode of ['length', 'newline'] as const) for (const x of [2.5, 3.7, 5.2]) {
    expect(chunkText(s, x, mode)).toEqual(chunkText(s, Math.floor(x), mode))
  }
})

// planVoiceAtEnd：白盒单测
test('planVoiceAtEnd：分段时与 voiceForBubbles 选段一致，只有最后一个文字气泡后面有语音', () => {
  const text = '甲\n\n[[图1]]\n\n丙\n\n丁'
  const chunks = ['[开心]甲音', '', '[温柔]丙音', '[撒娇]丁音']
  const aligned = voiceForBubbles(text, 1, true, chunks, 4096, 'length')
  const r = planVoiceAtEnd(text, 1, true, chunks, 4096, 'length', aligned.length)
  expect(r).toEqual({ voices: ['', '', aligned.filter((s) => s !== '').join(' ')], fallback: null })
  expect(r.voices[2]).toBe('[开心]甲音 [温柔]丙音 [撒娇]丁音')
  // 图片段写了非空语音时，分段主路照 voiceForBubbles 不念
  expect(planVoiceAtEnd('甲\n\n[[图1]]\n\n丙', 1, true, ['甲音', '[笑]', '丙音'], 4096, 'length', 2).voices).toEqual(['', '甲音 丙音'])
  // 一段切成多个气泡：语音仍只在最后一个气泡后面
  expect(planVoiceAtEnd('一二三四五六七八\n\n乙', 0, true, ['长音', '乙音'], 5, 'length', 3).voices).toEqual(['', '', '长音 乙音'])
})

test('planVoiceAtEnd：textCount 为 0 时 voices 为 []、fallback 为 null', () => {
  expect(planVoiceAtEnd('[[图1]]', 1, true, ['甲音'], 4096, 'length', 0)).toEqual({ voices: [], fallback: null })
  expect(planVoiceAtEnd('[[图1]]', 1, false, ['甲音'], 4096, 'length', 0)).toEqual({ voices: [], fallback: null })
})

test('planVoiceAtEnd：条数与文字气泡数不符时兜底念全部非空段，fallback 说明原因', () => {
  const r = planVoiceAtEnd('甲\n\n乙', 0, true, ['甲音', '乙音'], 4096, 'length', 3)
  expect(r.voices).toEqual(['', '', '甲音 乙音'])
  expect(r.fallback).toContain('条数 2 与文字气泡数 3 不符')
  // 兜底不按 voiceForBubbles 选段：图片段写了非空语音也会念
  const g = planVoiceAtEnd('甲\n\n[[图1]]\n\n丙', 1, true, ['甲音', '[笑]', '丙音'], 4096, 'length', 3)
  expect(g.voices).toEqual(['', '', '甲音 [笑] 丙音'])
  expect(g.fallback).not.toBeNull()
})

test('planVoiceAtEnd：不分段时 fallback 为 null，念全部非空段', () => {
  expect(planVoiceAtEnd('甲\n\n乙', 0, false, ['甲音', '乙音'], 4096, 'length', 1)).toEqual({ voices: ['甲音 乙音'], fallback: null })
  expect(planVoiceAtEnd('甲\n\n[[图1]]\n\n丙', 1, false, ['甲音', '', '丙音'], 4096, 'length', 2)).toEqual({ voices: ['', '甲音 丙音'], fallback: null })
})

test('planVoiceAtEnd：段内 [[图N]] 去掉，去首尾空白、丢空段，用一个空格连接', () => {
  const chunks = ['  甲[[图1]]音  ', '', '   ', '[[图2]]', '[[图片 3]] 乙音\t']
  expect(planVoiceAtEnd('甲', 3, false, chunks, 4096, 'length', 1).voices).toEqual(['甲音 乙音'])
  // 全部段为空：最后一个也是空串，调用方据此不发语音
  expect(planVoiceAtEnd('甲\n\n乙', 0, true, ['', ''], 4096, 'length', 2)).toEqual({ voices: ['', ''], fallback: null })
})

test('planVoiceAtEnd：不改入参；同样输入结果深度相等且是新数组', () => {
  const chunks = Object.freeze(['甲音', '', '丙音']) as unknown as string[]
  const a = planVoiceAtEnd('甲\n\n[[图1]]\n\n丙', 1, true, chunks, 4096, 'length', 2)
  a.voices[1] = '改掉'
  const b = planVoiceAtEnd('甲\n\n[[图1]]\n\n丙', 1, true, chunks, 4096, 'length', 2)
  const c = planVoiceAtEnd('甲\n\n[[图1]]\n\n丙', 1, true, chunks, 4096, 'length', 2)
  expect(chunks).toEqual(['甲音', '', '丙音'])
  expect(b).toEqual(c)
  expect(b.voices).not.toBe(c.voices)
  expect(b.voices).toEqual(['', '甲音 丙音'])
})
