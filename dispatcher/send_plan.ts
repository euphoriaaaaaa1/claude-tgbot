/**
 * 把 reply 的 text 按 [[图N]] 标记拆成发送计划，让图片能插在文字气泡中间。
 *
 * 规则：
 * - 标记写法 [[图]] / [[图1]] / [[图2]] / [[图片2]]（数字 = files 数组里的第几张，从 1 数）
 * - 不带数字的 [[图]] 按出现顺序取下一张还没被点名的图
 * - 没被任何标记点名的图，维持旧行为：全部压在最后
 * - 指到不存在的张数、或重复点名同一张：标记删掉、不发（绝不把标记原文漏给用户）
 * - cleanText = 去掉全部标记后的文本，给 peer 转发等"要原文"的地方用
 *
 * 纯函数，不碰网络不碰文件，测试直接 import。
 */
export type PlanItem =
  | { kind: 'text'; text: string }
  | { kind: 'file'; index: number }

const MARKER_RE = /\[\[图(?:片)?\s*(\d*)\s*\]\]/g

export function buildSendPlan(text: string, fileCount: number): { plan: PlanItem[]; cleanText: string } {
  const plan: PlanItem[] = []
  const used = new Set<number>()
  let cursor = 0        // 无数字标记的顺序指针
  let last = 0

  for (const m of text.matchAll(MARKER_RE)) {
    const before = text.slice(last, m.index)
    if (before.trim()) plan.push({ kind: 'text', text: before })
    last = m.index! + m[0].length

    let idx: number
    if (m[1]) {
      idx = parseInt(m[1], 10) - 1
    } else {
      while (used.has(cursor)) cursor++
      idx = cursor
    }
    if (idx >= 0 && idx < fileCount && !used.has(idx)) {
      used.add(idx)
      plan.push({ kind: 'file', index: idx })
    }
    // 越界/重复：标记吞掉即可，什么都不发
  }
  const tail = text.slice(last)
  if (tail.trim()) plan.push({ kind: 'text', text: tail })

  // 没被点名的图维持旧行为：按原顺序压尾
  for (let i = 0; i < fileCount; i++) {
    if (!used.has(i)) plan.push({ kind: 'file', index: i })
  }

  return { plan, cleanText: text.replace(MARKER_RE, '').replace(/\n{3,}/g, '\n\n').trim() }
}

// ─── 文字分块（/send 用）：/send 与 voiceForBubbles 共用这一份，两边才切得出同样的气泡 ───
export const MAX_CHUNK_LIMIT = 4096
export function chunkText(text: string, limit: number, mode: 'length' | 'newline'): string[] {
  if (text.length <= limit) return [text]
  const out: string[] = []
  let rest = text
  while (rest.length > limit) {
    let cut = limit
    if (mode === 'newline') {
      const para = rest.lastIndexOf('\n\n', limit)
      const line = rest.lastIndexOf('\n', limit)
      const space = rest.lastIndexOf(' ', limit)
      cut = para > limit / 2 ? para : line > limit / 2 ? line : space > 0 ? space : limit
    }
    out.push(rest.slice(0, cut))
    rest = rest.slice(cut).replace(/^\n+/, '')
  }
  if (rest) out.push(rest)
  return out
}

/**
 * 每个文字气泡对应哪段语音。返回值与 /send 实际发出的文字气泡按顺序一一对应，
 * 第 i 个元素是第 i 个文字气泡对应的语音，没有为 ""。/send 不直接调它，经 planVoiceAtEnd 按 /send 的文字气泡选段。
 * - 气泡拆法与 /send 相同：按图片标记切开 text（标记写法同 buildSendPlan；fileCount 只决定标记变图片还是被吞掉，
 *   两种情况标记都从文字里拿掉、把前后切开，所以不影响文字气泡）；分段时每块再按空行切段、去首尾空白、
 *   丢掉空段；最后按 chunkText 切长段。
 * - 语音技能让 voice_text 与 text 按空行逐段对应，图片标记那一段写空串；以前按"第几个文字气泡"取语音，
 *   从第一个标记段起整体错后一位。所以分段时先看模型有没有给没出气泡的段留空位：留了就按原文段对齐，
 *   一段出了多个气泡时语音跟在这段最后一个气泡后面；没留就按气泡对齐，与改前相同。不分段按气泡对齐。
 * 纯函数：永不抛、不改入参，每次返回新数组；返回的字符串原样取自 voiceChunks。
 */
export function voiceForBubbles(
  text: string,
  fileCount: number,
  splitOnParagraph: boolean,
  voiceChunks: string[],
  chunkLimit?: number,
  chunkMode?: 'length' | 'newline',
): string[] {
  const src = typeof text === 'string' ? text : ''
  // Array.from 而不是 map：稀疏数组的空位也要变成 ""，否则下面取 trim 会抛
  const voices = Array.isArray(voiceChunks) ? Array.from(voiceChunks, (v) => (typeof v === 'string' ? v : '')) : []
  const limit = typeof chunkLimit === 'number' && Number.isInteger(chunkLimit) && chunkLimit > 0 ? chunkLimit : MAX_CHUNK_LIMIT
  const mode = chunkMode === 'newline' ? 'newline' : 'length'
  const split = !!splitOnParagraph   // 与 /send 同判据：它按 access.splitOnParagraph 的真假决定切不切段

  // owners[i] = 第 i 个文字气泡所在的原文段编号（原文段按整篇 text 的空行切）。标记首尾是方括号不是换行，
  // 所以每串连续换行要么整串落在标记之间的文字里、要么整串落在标记里：两处数到的空行合起来就是整篇切段的空行。
  const owners: number[] = []
  let seg = 0
  const addBubbles = (block: string) => {
    const n = chunkText(block, limit, mode).length
    for (let j = 0; j < n; j++) owners.push(seg)
  }
  const addGap = (gap: string) => {
    // 不分段：/send 把这块文字原样（不去首尾空白）交给 chunkText，空白块不出气泡
    if (!split) { if (gap.trim()) addBubbles(gap); return }
    gap.split('\n\n').forEach((piece, k) => {
      if (k > 0) seg++
      const p = piece.trim()
      if (p) addBubbles(p)
    })
  }
  let last = 0
  for (const m of src.matchAll(MARKER_RE)) {
    addGap(src.slice(last, m.index))
    seg += m[0].split('\n\n').length - 1   // 标记内的空白也可能带空行，整篇切段时照样算一刀
    last = m.index! + m[0].length
  }
  addGap(src.slice(last))

  const byBubble = () => owners.map((_, i) => voices[i] ?? '')
  if (!split) return byBubble()
  const segCount = seg + 1   // 等于 src.split('\n\n').length
  const hasBubble = new Set(owners)
  // 规则 2：语音段数等于原文段数，或每个没出气泡的段（超出 voices 长度的不看）对应的语音都是空白，算留了空位
  let leftSlots = voices.length === segCount
  if (!leftSlots) {
    leftSlots = true
    for (let p = 0; p < segCount && p < voices.length; p++) {
      if (!hasBubble.has(p) && voices[p].trim() !== '') { leftSlots = false; break }
    }
  }
  if (!leftSlots) return byBubble()
  // 规则 1、3：气泡取所在原文段的语音，只放在这段最后一个气泡后面；没出气泡的段没人来取，它的语音就不发
  return owners.map((o, i) => (owners[i + 1] === o ? '' : voices[o] ?? ''))
}

/**
 * 一次回复的语音合成一条（voice-merge）。返回 voices 与 /send 的文字气泡一一对应：
 * 只有最后一个（下标 textCount-1）非空，内容是选出的各段去掉图片标记、去首尾空白、丢掉空段后用一个空格连起来；
 * textCount 为 0 时 voices 为 []（没有文字气泡就不发语音）。
 * 选段：分段时用 voiceForBubbles 的结果（图片段、没出气泡的段不念）；不分段时用全部段；
 * 分段但 voiceForBubbles 抛错或条数不等于 textCount 时也用全部段，并在 fallback 里说明原因，交给调用方记日志。
 * 整条合成是为了让 Fish 一次看到全部语气标签，段与段之间的情绪才连贯。纯函数：不改入参，每次返回新数组。
 * 返回与文字气泡等长的数组、只有末位非空，/send 只取末位作合并稿；保留数组形态是为与私有版一致。
 */
export function planVoiceAtEnd(
  text: string, fileCount: number, splitOnParagraph: boolean, voiceChunks: string[],
  chunkLimit: number, chunkMode: 'length' | 'newline', textCount: number,
): { voices: string[]; fallback: string | null } {
  let picked = voiceChunks
  let fallback: string | null = null
  if (splitOnParagraph) {
    // 只留这一处 try：选段出错也不能打断整条 /send，文字得照发
    try {
      const aligned = voiceForBubbles(text, fileCount, true, voiceChunks, chunkLimit, chunkMode)
      if (aligned.length === textCount) picked = aligned
      else fallback = `条数 ${aligned.length} 与文字气泡数 ${textCount} 不符`
    } catch (e) { fallback = `计算出错(${e instanceof Error ? e.name : typeof e})` }
  }
  const joined = picked.map((s) => s.replace(MARKER_RE, '').trim()).filter((s) => s !== '').join(' ')
  return { voices: Array.from({ length: textCount }, (_, i) => (i === textCount - 1 ? joined : '')), fallback }
}
