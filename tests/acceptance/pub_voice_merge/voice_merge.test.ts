// pub-voice-merge · 行为 1–13、16–20、24：POST /send 双语模式合并成一条语音（真 dispatcher 子进程）。
// 夹具：pub_outage/_harness.ts（假 Telegram + 子进程）。语音桥由本文件起（Bun.serve 端口 0），经
// extraEnv.DISPATCHER_VOICE_BRIDGE_URL 指过去。
//
// 【安全】本机 127.0.0.1:7788 上有真语音桥，任何用例都不得连到它：
//   文件开头先做前置探针：以 DISPATCHER_VOICE_BRIDGE_URL="" 起一次子进程，要求它在 10 秒内以退出码 1 退出。
//   没有接缝（当前代码会正常启动并一直运行）时探针失败，整个文件所有用例判失败，且不发任何 /send，
//   因此不会连到 7788。每个用例第一行都先过 gate()。
import { test, expect, beforeAll, afterEach } from 'bun:test'
import net from 'node:net'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Harness, GROUP_CHAT, PRIVATE_CHAT, TOKEN, sleep, stopAll, waitFor } from '../pub_outage/_harness.ts'

// ─── 前置探针 ────────────────────────────────────────────────────────────────
let probeError: string | null = null
beforeAll(async () => {
  const h = await Harness.create({ extraEnv: { DISPATCHER_VOICE_BRIDGE_URL: '' } })
  try {
    h.start()
    const code = await Promise.race([h.proc!.exited as Promise<number>, sleep(10000).then(() => 'timeout' as const)])
    if (code === 'timeout') probeError = '前置探针失败：DISPATCHER_VOICE_BRIDGE_URL="" 时子进程 10 秒内没有退出（被测代码没有地址接缝），整个文件中止、不发任何 /send'
    else if (code !== 1) probeError = `前置探针失败：DISPATCHER_VOICE_BRIDGE_URL="" 时子进程退出码为 ${code}，应为 1，整个文件中止、不发任何 /send`
  } finally { await h.stop() }
}, 40000)

function gate(): void { if (probeError) throw new Error(probeError) }

// ─── 假语音桥 ────────────────────────────────────────────────────────────────
interface VoiceReq {
  method: string; path: string; headers: Record<string, string>; raw: string; body: any
  tg: { sendMessage: number; sendPhoto: number }   // 到达时假 Telegram 已收的条数
}
type FakeTg = Harness['fake']

class FakeVoiceBridge {
  reqs: VoiceReq[] = []
  conns = 0                       // kind=cut 时的连接数
  handler: ((n: number, req: VoiceReq) => Response | Promise<Response>) | null = null
  port = 0
  private srv: ReturnType<typeof Bun.serve> | null = null
  private raw: net.Server | null = null
  constructor(private kind: 'http' | 'cut', private fakeTg: () => FakeTg) {}
  get url(): string { return `http://127.0.0.1:${this.port}` }
  /** 收到的次数：http 为请求数，cut 为被掐断的连接数 */
  count(): number { return this.kind === 'cut' ? this.conns : this.reqs.length }
  async listen(): Promise<void> {
    if (this.kind === 'cut') {
      const s = net.createServer(sock => { this.conns++; sock.destroy() })
      await new Promise<void>(res => s.listen(0, '127.0.0.1', () => res()))
      this.raw = s
      this.port = (s.address() as net.AddressInfo).port
      return
    }
    this.srv = Bun.serve({
      port: 0, hostname: '127.0.0.1',
      fetch: async (req) => {
        const raw = await req.text()
        let body: any = null
        try { body = JSON.parse(raw) } catch { /* 非 JSON */ }
        const headers: Record<string, string> = {}
        req.headers.forEach((v, k) => { headers[k.toLowerCase()] = v })
        const calls = this.fakeTg().calls
        const rec: VoiceReq = {
          method: req.method, path: new URL(req.url).pathname, headers, raw, body,
          tg: { sendMessage: calls.filter(c => c.method === 'sendMessage').length, sendPhoto: calls.filter(c => c.method === 'sendPhoto').length },
        }
        this.reqs.push(rec)
        const n = this.reqs.length
        if (this.handler) return await this.handler(n, rec)
        return Response.json({ message_id: 9000 + n })
      },
    })
    this.port = this.srv.port as number
  }
  async close(): Promise<void> {
    try { this.srv?.stop(true) } catch { /* ignore */ }
    await new Promise<void>(res => { if (!this.raw) return res(); this.raw.close(() => res()); }).catch(() => { /* ignore */ })
  }
}

// ─── 场景搭建 ────────────────────────────────────────────────────────────────
const toClose: { close: () => Promise<void> | void }[] = []
afterEach(async () => {
  await stopAll()
  for (const c of toClose.splice(0)) { try { await c.close() } catch { /* ignore */ } }
})

interface Ctx { h: Harness; bridge: FakeVoiceBridge; imgs: string[]; bridgeUrl: string }
interface BootOpts {
  access?: Record<string, unknown>
  noVoiceId?: boolean
  voiceFeature?: boolean
  bridgeKind?: 'http' | 'cut'
  extraEnv?: Record<string, string>
  /** 第二个参数是会传给子进程的 extraEnv，可在这里补需要 base 目录才能算出的取值 */
  preStart?: (h: Harness, env: Record<string, string>) => void
}

async function boot(o: BootOpts = {}): Promise<Ctx> {
  gate()
  const holder: { h: Harness | null } = { h: null }
  const bridge = new FakeVoiceBridge(o.bridgeKind ?? 'http', () => holder.h!.fake)
  await bridge.listen()
  toClose.push(bridge)
  const extraEnv: Record<string, string> = { DISPATCHER_VOICE_BRIDGE_URL: bridge.url, ...(o.extraEnv ?? {}) }
  const h = await Harness.create({
    access: { ...(o.noVoiceId ? {} : { voiceId: 'v-test' }), splitOnParagraph: true, paragraphDelay: 0, ...(o.access ?? {}) },
    extraEnv,
    preStart: hh => {
      writeFileSync(join(hh.channel, 'features.json'), JSON.stringify({
        version: 1, default: true,
        features: Object.fromEntries(['voice', 'image', 'stickers', 'moments', 'proactive', 'life', 'relationship', 'groups']
          .map(k => [k, k === 'voice' ? (o.voiceFeature ?? true) : true])),
      }))
      o.preStart?.(hh, extraEnv)
    },
  })
  holder.h = h
  const imgs = [h.makeMedia('a.png', 'png'), h.makeMedia('b.png', 'png')]
  h.start()
  await h.waitStderr('polling as', 30000)
  return { h, bridge, imgs, bridgeUrl: bridge.url }
}

const SEND_KINDS = ['sendMessage', 'sendPhoto', 'sendDocument']
const tgSeq = (h: Harness) => h.fake.calls.map(c => c.method).filter(m => SEND_KINDS.includes(m))
const tgTexts = (h: Harness) => h.fake.calls.filter(c => c.method === 'sendMessage').map(c => c.body?.text)

async function send(c: Ctx, body: Record<string, unknown>) {
  const r = await c.h.send({ chat_id: PRIVATE_CHAT, as_voice: true, ...body }, 90000)
  await sleep(300)   // 等日志落到 stderr
  return r
}

const INPUT1 = { text: '甲段文字\n\n乙段文字\n\n丙段文字', voice_text: '[开心]甲段语音\n\n[温柔]乙段语音\n\n[撒娇]丙段语音' }
const MERGED1 = '[开心]甲段语音 [温柔]乙段语音 [撒娇]丙段语音'
const T_ID = (n: number) => 100 + n   // 假 Telegram 第 n 条成功发送的消息号（按到达顺序，含图片）
const V_ID = (n: number) => 9000 + n  // 假语音桥第 n 次请求默认回的消息号

// ─── 1 ──────────────────────────────────────────────────────────────────────
test('1_三段文字加三段语音_文字逐条发出_语音合并成一条在文字之后_回包语音号排在文字号之后', async () => {
  const c = await boot()
  const r = await send(c, INPUT1)
  expect(tgSeq(c.h)).toEqual(['sendMessage', 'sendMessage', 'sendMessage'])
  expect(tgTexts(c.h)).toEqual(['甲段文字', '乙段文字', '丙段文字'])
  expect(c.bridge.reqs.length).toBe(1)
  const v = c.bridge.reqs[0]
  expect([v.method, v.path]).toEqual(['POST', '/send_voice'])
  expect(v.tg).toEqual({ sendMessage: 3, sendPhoto: 0 })
  expect(v.body.text).toBe(MERGED1)
  expect(v.body.voice_id).toBe('v-test')
  expect(v.body.emotion).toBe('NEUTRAL')
  expect(v.body.instruct).toBe('')
  expect(v.body.bot_token).toBe(TOKEN)
  expect('reply_to_message_id' in v.body).toBe(false)
  expect(v.headers['authorization']).toBeUndefined()
  expect(r.status).toBe(200)
  expect(r.json.ok).toBe(true)
  expect(r.json.planned).toBe(3)
  expect(r.json.sent).toBe(3)
  expect(r.json.dropped).toEqual([])
  expect(r.json.parts.map((p: any) => [p.kind, p.ok])).toEqual([['text', true], ['text', true], ['text', true]])
  expect(r.json.message_ids).toEqual([T_ID(1), T_ID(2), T_ID(3), V_ID(1)])
}, 150000)

// ─── 2 ──────────────────────────────────────────────────────────────────────
test('2_文字之间夹图片标记且语音给图片段留了空位_发送顺序文字图片文字_语音在最后一个文字之后_留空位的语音段丢弃', async () => {
  const c = await boot()
  const r = await send(c, { text: '甲\n\n[[图1]]\n\n丙', files: [c.imgs[0]], voice_text: '甲音\n\n[笑]\n\n丙音' })
  expect(tgSeq(c.h)).toEqual(['sendMessage', 'sendPhoto', 'sendMessage'])
  expect(c.bridge.reqs.length).toBe(1)
  expect(c.bridge.reqs[0].tg).toEqual({ sendMessage: 2, sendPhoto: 1 })
  expect(c.bridge.reqs[0].body.text).toBe('甲音 丙音')
  expect(r.json.parts.map((p: any) => p.kind)).toEqual(['text', 'file', 'text'])
  expect(r.json.message_ids).toEqual([T_ID(1), T_ID(2), T_ID(3), V_ID(1)])
}, 150000)

// ─── 3 ──────────────────────────────────────────────────────────────────────
test('3_语音没给图片段留空位_按第几个气泡取_合并稿与留空位时相同_收件顺序相同', async () => {
  const c = await boot()
  const r = await send(c, { text: '甲\n\n[[图1]]\n\n丙', files: [c.imgs[0]], voice_text: '甲音\n\n丙音' })
  expect(c.bridge.reqs.length).toBe(1)
  expect(c.bridge.reqs[0].body.text).toBe('甲音 丙音')
  expect(tgSeq(c.h)).toEqual(['sendMessage', 'sendPhoto', 'sendMessage'])
  expect(r.json.parts.map((p: any) => p.kind)).toEqual(['text', 'file', 'text'])
}, 150000)

// ─── 4 ──────────────────────────────────────────────────────────────────────
test('4_图片标记在末尾_两条文字后先发语音再发两张图_语音号夹在第二条文字号与图片号之间', async () => {
  const c = await boot()
  const r = await send(c, { text: '甲\n\n乙\n\n[[图1]]', files: [c.imgs[0], c.imgs[1]], voice_text: '甲音\n\n乙音' })
  expect(tgSeq(c.h)).toEqual(['sendMessage', 'sendMessage', 'sendPhoto', 'sendPhoto'])
  expect(c.bridge.reqs.length).toBe(1)
  expect(c.bridge.reqs[0].tg).toEqual({ sendMessage: 2, sendPhoto: 0 })
  expect(c.bridge.reqs[0].body.text).toBe('甲音 乙音')
  expect(r.json.parts.map((p: any) => p.kind)).toEqual(['text', 'text', 'file', 'file'])
  expect(r.json.message_ids).toEqual([T_ID(1), T_ID(2), V_ID(1), T_ID(3), T_ID(4)])
}, 150000)

// ─── 5 ──────────────────────────────────────────────────────────────────────
test('5_语音中间段为空_丢掉空段后用一个空格连接', async () => {
  const c = await boot()
  await send(c, { text: '甲\n\n嗯…\n\n丙', voice_text: '甲音\n\n\n\n丙音' })
  expect(tgTexts(c.h)).toEqual(['甲', '嗯…', '丙'])
  expect(c.bridge.reqs.length).toBe(1)
  expect(c.bridge.reqs[0].body.text).toBe('甲音 丙音')
}, 150000)

// ─── 6 ──────────────────────────────────────────────────────────────────────
test('6_语音稿只有空白_合并稿为空_不调语音桥_回包只有文字号', async () => {
  const c = await boot()
  const r = await send(c, { text: '甲\n\n乙', voice_text: '\n\n' })
  expect(tgTexts(c.h)).toEqual(['甲', '乙'])
  expect(c.bridge.count()).toBe(0)
  expect(r.status).toBe(200)
  expect(r.json.ok).toBe(true)
  expect(r.json.message_ids).toEqual([T_ID(1), T_ID(2)])
}, 150000)

// ─── 7 ──────────────────────────────────────────────────────────────────────
test('7_文字超长被切块_语音与切块条数一致_合并稿取与气泡对应的段_日志无不符', async () => {
  const c = await boot({ access: { textChunkLimit: 5 } })
  await send(c, { text: '一二三四五六七八\n\n[[图1]]\n\n乙', files: [c.imgs[0]], voice_text: '长音\n\n[笑]\n\n乙音' })
  expect(tgSeq(c.h)).toEqual(['sendMessage', 'sendMessage', 'sendPhoto', 'sendMessage'])
  expect(tgTexts(c.h)).toEqual(['一二三四五', '六七八', '乙'])
  expect(c.bridge.reqs.length).toBe(1)
  expect(c.bridge.reqs[0].tg).toEqual({ sendMessage: 3, sendPhoto: 1 })
  expect(c.bridge.reqs[0].body.text).toBe('长音 乙音')
  expect(c.h.stderr().split('\n').filter(l => l.includes('不符'))).toEqual([])
}, 150000)

// ─── 8 ──────────────────────────────────────────────────────────────────────
test('8_不分段的bot_文字一个气泡_语音取全部段合并', async () => {
  const c = await boot({ access: { splitOnParagraph: false } })
  await send(c, { text: '甲\n\n乙', voice_text: '甲音\n\n乙音' })
  expect(tgTexts(c.h)).toEqual(['甲\n\n乙'])
  expect(c.bridge.reqs.length).toBe(1)
  expect(c.bridge.reqs[0].body.text).toBe('甲音 乙音')
}, 150000)

// ─── 9 ──────────────────────────────────────────────────────────────────────
test('9_不传voice_text_语音稿取去掉提及的正文_图片标记不被念出_按段合并', async () => {
  const c = await boot()
  await send(c, { text: '@peer_bot 甲\n\n乙[[图1]]', files: [c.imgs[0]] })
  expect(tgSeq(c.h)).toEqual(['sendMessage', 'sendMessage', 'sendPhoto'])
  expect(tgTexts(c.h)).toEqual(['@peer_bot 甲', '乙'])
  expect(c.bridge.reqs.length).toBe(1)
  expect(c.bridge.reqs[0].tg).toEqual({ sendMessage: 2, sendPhoto: 0 })
  expect(c.bridge.reqs[0].body.text).toBe('甲 乙')
  expect(c.h.stderr().split('\n').filter(l => l.includes('不符'))).toEqual([])
}, 150000)

// ─── 10 ─────────────────────────────────────────────────────────────────────
type Fail10 = 'http500' | 'cut' | 'nonjson' | 'emptyobj'
test.each([
  ['语音桥回500', 'http500'],
  ['语音桥接受连接后立即断开', 'cut'],
  ['语音桥回200但正文不是JSON', 'nonjson'],
  ['语音桥回200正文是空对象', 'emptyobj'],
] as [string, Fail10][])('10_%s_已发文字不受影响_不补发_回包不含语音号_回包与日志不泄露正文令牌地址', async (_label, form) => {
  const c = await boot({ bridgeKind: form === 'cut' ? 'cut' : 'http' })
  if (form === 'http500') c.bridge.handler = () => new Response('boom', { status: 500 })
  if (form === 'nonjson') c.bridge.handler = () => new Response('this is not json', { status: 200 })
  if (form === 'emptyobj') c.bridge.handler = () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  const r = await send(c, INPUT1)
  expect(tgSeq(c.h)).toEqual(['sendMessage', 'sendMessage', 'sendMessage'])
  expect(c.bridge.count()).toBe(1)
  expect(r.status).toBe(200)
  expect(r.json.ok).toBe(true)
  expect(r.json.planned).toBe(3)
  expect(r.json.sent).toBe(3)
  expect(r.json.dropped).toEqual([])
  expect(r.json.parts.map((p: any) => [p.kind, p.ok])).toEqual([['text', true], ['text', true], ['text', true]])
  expect(r.json.message_ids).toEqual([T_ID(1), T_ID(2), T_ID(3)])
  const err = c.h.stderr()
  for (const bad of ['段文字', '段语音', TOKEN, c.bridgeUrl]) {
    expect([bad, r.text.includes(bad)]).toEqual([bad, false])
    expect([bad, err.includes(bad)]).toEqual([bad, false])
  }
}, 150000)

// ─── 11 ─────────────────────────────────────────────────────────────────────
test('11_语音桥回307指向另一本机服务_不跟随跳转_另一服务零请求_其余同第10条', async () => {
  let otherHits = 0
  const other = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => { otherHits++; return Response.json({ message_id: 7777 }) } })
  toClose.push({ close: () => { other.stop(true) } })
  const c = await boot()
  c.bridge.handler = () => new Response(null, { status: 307, headers: { Location: `http://127.0.0.1:${other.port}/send_voice` } })
  const r = await send(c, INPUT1)
  expect(otherHits).toBe(0)
  expect(tgSeq(c.h)).toEqual(['sendMessage', 'sendMessage', 'sendMessage'])
  expect(c.bridge.count()).toBe(1)
  expect(r.status).toBe(200)
  expect(r.json.ok).toBe(true)
  expect(r.json.sent).toBe(3)
  expect(r.json.dropped).toEqual([])
  expect(r.json.message_ids).toEqual([T_ID(1), T_ID(2), T_ID(3)])
  const err = c.h.stderr()
  for (const bad of ['段文字', '段语音', TOKEN, c.bridgeUrl, `127.0.0.1:${other.port}`]) {
    expect([bad, r.text.includes(bad)]).toEqual([bad, false])
    expect([bad, err.includes(bad)]).toEqual([bad, false])
  }
}, 150000)

// ─── 12 ─────────────────────────────────────────────────────────────────────
test('12_最后一段文字被Telegram拒绝400_该段仍记失败_语音照发且仍是三段合并稿', async () => {
  const c = await boot()
  c.h.fake.sendResponder = (_m, n) => (n === 3 ? { status: 400, body: { ok: false, error_code: 400, description: 'Bad Request: chat not found' } } : null)
  const r = await send(c, INPUT1)
  expect(r.status).toBe(200)
  expect(r.json.ok).toBe(true)
  expect(r.json.sent).toBe(2)
  expect(r.json.dropped).toEqual([{ index: 2, reason: 'telegram_4xx' }])
  expect(r.json.parts[2].ok).toBe(false)
  expect(r.json.parts[2].reason).toBe('telegram_4xx')
  expect(r.json.parts[2].message_id).toBeNull()
  expect(c.bridge.reqs.length).toBe(1)
  expect(c.bridge.reqs[0].body.text).toBe(MERGED1)
  expect(r.json.message_ids).toEqual([T_ID(1), T_ID(2), V_ID(1)])
}, 150000)

// ─── 13 ─────────────────────────────────────────────────────────────────────
test('13_Telegram停止监听后发送_文字段network失败_不调语音桥_回包502_补发视图含该段', async () => {
  const c = await boot()
  await c.h.fake.setMode('off')
  const r = await send(c, { text: '甲', voice_text: '甲音' })
  expect(r.status).toBe(502)
  expect(r.json.ok).toBe(false)
  expect(r.json.sent).toBe(0)
  expect(r.json.parts[0].reason).toBe('network')
  expect(r.json.resend_parts).toEqual([0])
  expect(c.bridge.count()).toBe(0)
}, 150000)

// ─── 16 ─────────────────────────────────────────────────────────────────────
test('16_没配音色_降级纯文字_三条文字_语音桥零请求', async () => {
  const c = await boot({ noVoiceId: true })
  const r = await send(c, INPUT1)
  expect(tgTexts(c.h)).toEqual(['甲段文字', '乙段文字', '丙段文字'])
  expect(c.bridge.count()).toBe(0)
  expect(r.status).toBe(200)
  expect(r.json.ok).toBe(true)
  expect(r.json.parts.map((p: any) => [p.kind, p.ok])).toEqual([['text', true], ['text', true], ['text', true]])
}, 150000)

// ─── 17 ─────────────────────────────────────────────────────────────────────
test('17_群聊带引用并配同伴_引用只在第一个气泡_合并语音不带引用_同伴收到语音稿原文', async () => {
  gate()
  const peerReqs: { path: string; headers: Record<string, string>; body: any }[] = []
  const peer = Bun.serve({
    port: 0, hostname: '127.0.0.1',
    fetch: async (req) => {
      const raw = await req.text()
      let body: any = null
      try { body = JSON.parse(raw) } catch { /* ignore */ }
      const headers: Record<string, string> = {}
      req.headers.forEach((v, k) => { headers[k.toLowerCase()] = v })
      peerReqs.push({ path: new URL(req.url).pathname, headers, body })
      return Response.json({ ok: true })
    },
  })
  toClose.push({ close: () => { peer.stop(true) } })
  const peerEnv = (channelDir: string): Record<string, string> => ({
    PEERS_JSON: JSON.stringify([{ name: 'peer_bot', username: 'peer_bot', url: `http://127.0.0.1:${peer.port}` }]),
    CHANNEL_DIR_PEER_BOT: channelDir,
  })
  const RAW_VOICE = '[开心]甲音\\n\\n[温柔]乙音'   // 字面反斜杠加 n
  const c = await boot({
    preStart: (hh, env) => {
      const peerChannel = join(hh.base, 'peer_channel')
      mkdirSync(peerChannel, { recursive: true })
      writeFileSync(join(peerChannel, '.api-token'), 'peer-token-' + 'c'.repeat(32), { mode: 0o600 })
      Object.assign(env, peerEnv(peerChannel))
    },
  })
  const r = await c.h.send({ chat_id: GROUP_CHAT, reply_to: 7, text: '甲\n\n乙', voice_text: RAW_VOICE, as_voice: true }, 90000)
  await waitFor(() => peerReqs.filter(p => p.path.endsWith('/peer_inbound')).length >= 1, 10000, '同伴收到 /peer_inbound')
  await sleep(500)
  const sent = c.h.fake.calls.filter(x => x.method === 'sendMessage')
  expect(sent.length).toBe(2)
  expect(sent[0].body.reply_parameters).toBeDefined()
  expect(sent[1].body.reply_parameters).toBeUndefined()
  expect(c.bridge.reqs.length).toBe(1)
  expect(c.bridge.reqs[0].body.text).toBe('[开心]甲音 [温柔]乙音')
  expect('reply_to_message_id' in c.bridge.reqs[0].body).toBe(false)
  const inbound = peerReqs.filter(p => p.path.endsWith('/peer_inbound'))
  expect(inbound.length).toBe(1)
  expect(inbound[0].body.text).toBe(RAW_VOICE)
  expect(r.json.message_ids).toEqual([T_ID(1), T_ID(2), V_ID(1)])
}, 150000)

// ─── 18 ─────────────────────────────────────────────────────────────────────
test('18_纯语音模式_第二块语音失败_回退成文字_回退成功记该段成功_语音号在前文字号在后', async () => {
  const c = await boot()
  c.bridge.handler = (n) => (n === 1 ? Response.json({ message_id: 9001 }) : new Response('boom', { status: 500 }))
  const r = await send(c, { text: '甲\n\n乙', voice_text: '' })
  expect(c.bridge.reqs.length).toBe(2)
  expect(c.bridge.reqs.map(q => q.body.text)).toEqual(['甲', '乙'])
  expect(tgTexts(c.h)).toEqual(['乙'])
  expect(r.status).toBe(200)
  expect(r.json.ok).toBe(true)
  expect(r.json.parts.map((p: any) => [p.kind, p.ok])).toEqual([['text', true], ['text', true]])
  expect(r.json.message_ids).toEqual([9001, T_ID(1)])
}, 150000)

// ─── 19 ─────────────────────────────────────────────────────────────────────
test('19_语音稿600字单段_不截断_语音桥收到的text与之逐字相同', async () => {
  const c = await boot()
  const longVoice = '零一二三四五六七八九'.repeat(60)
  expect(longVoice.length).toBe(600)
  const r = await send(c, { text: '一段文字', voice_text: longVoice })
  expect(c.bridge.reqs.length).toBe(1)
  expect(c.bridge.reqs[0].body.text).toBe(longVoice)
  expect(r.json.ok).toBe(true)
}, 150000)

// ─── 20 ─────────────────────────────────────────────────────────────────────
test('20_语音功能关_三条文字_语音桥零请求_回包带voice_dropped为feature_off', async () => {
  const c = await boot({ voiceFeature: false })
  const r = await send(c, INPUT1)
  expect(tgTexts(c.h)).toEqual(['甲段文字', '乙段文字', '丙段文字'])
  expect(c.bridge.count()).toBe(0)
  expect(r.json.voice_dropped).toBe('feature_off')
  expect(r.json.parts.map((p: any) => p.kind)).toEqual(['text', 'text', 'text'])
}, 150000)

// ─── 24 ─────────────────────────────────────────────────────────────────────
const INVALID_SEAMS: [string, string][] = [
  ['空串', ''],
  ['localhost', 'http://localhost:7788'],
  ['末尾斜杠', 'http://127.0.0.1:7788/'],
  ['带路径', 'http://127.0.0.1:7788/send_voice'],
  ['https', 'https://127.0.0.1:7788'],
  ['外部域名', 'http://example.com:80'],
  ['IPv6回环', 'http://[::1]:7788'],
  ['端口0', 'http://127.0.0.1:0'],
  ['端口65536', 'http://127.0.0.1:65536'],
  ['端口前导零', 'http://127.0.0.1:07788'],
  ['带用户信息', 'http://user@127.0.0.1:7788'],
  ['带查询串', 'http://127.0.0.1:7788?x=1'],
  ['末尾换行', 'http://127.0.0.1:7788\n'],
]
test.each(INVALID_SEAMS)('24_接缝取值非法_%s_拒绝启动_退出码1_stderr有固定提示且不回显取值_不连Telegram', async (_label, value) => {
  gate()
  const h = await Harness.create({ extraEnv: { DISPATCHER_VOICE_BRIDGE_URL: value } })
  try {
    h.start()
    const code = await Promise.race([h.proc!.exited as Promise<number>, sleep(10000).then(() => 'timeout' as const)])
    expect(code).toBe(1)
    await sleep(300)
    const err = h.stderr()
    expect(err).toContain('DISPATCHER_VOICE_BRIDGE_URL 不合规')
    const shown = value.replace(/\n$/, '')
    if (shown !== '') expect(err.includes(shown)).toBe(false)
    expect(h.fake.calls.length).toBe(0)
  } finally { await h.stop() }
}, 60000)
