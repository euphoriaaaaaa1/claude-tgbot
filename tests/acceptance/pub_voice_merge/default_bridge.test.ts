// 行为 23【守】：不设 DISPATCHER_VOICE_BRIDGE_URL 时，语音请求仍发往 http://127.0.0.1:7788/send_voice。
// 进程内夹具 h3b_delivery/_fixtures.ts。本机 7788 上有真语音桥：发往 7788 的请求一律在本进程内拦下，
// 回 {message_id: 4242}，不出本进程（fetch 与 node-fetch 两条路径都拦）。
// 注意：本文件须单独运行（bun test <本文件>）。同一 bun 进程里若先加载过别的、设了接缝的 dispatcher，模块缓存会让本用例失真。
import { test, expect, afterAll } from 'bun:test'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'

// 必须在导入夹具与被测模块前清掉接缝
delete process.env.DISPATCHER_VOICE_BRIDGE_URL

import {
  BOT_TOKEN, CHANNEL_DIR, OWNER, cleanupBase, startDispatcherServer, tgCount, tgDefaultHandler, tgReset,
  type DispatcherServer,
} from '../h3b_delivery/_fixtures.ts'

const DEFAULT_BRIDGE = /^http:\/\/127\.0\.0\.1:7788(?=[/?#]|$)/
interface Stray { url: string; body: any }
const stray: Stray[] = []

async function bodyOf(input: any, init?: any): Promise<any> {
  let text = ''
  try {
    if (typeof init?.body === 'string') text = init.body
    else if (input && typeof input === 'object' && typeof input.clone === 'function') text = await input.clone().text()
  } catch { /* ignore */ }
  try { return JSON.parse(text) } catch { return text }
}
const urlOf = (input: any): string => (typeof input === 'string' ? input : input instanceof URL ? input.href : String(input?.url ?? input))
const reply = () => JSON.stringify({ message_id: 4242 })

// 外层拦截：装在夹具的改写之后，被测模块在测试里才动态导入，所以它拿到的是最外层
const prevFetch = globalThis.fetch.bind(globalThis)
globalThis.fetch = (async (input: any, init?: any) => {
  const url = urlOf(input)
  if (DEFAULT_BRIDGE.test(url)) {
    stray.push({ url, body: await bodyOf(input, init) })
    return new Response(reply(), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  return prevFetch(input, init)
}) as typeof fetch
try {
  const nf: any = createRequire(import.meta.url)('node-fetch')
  if (nf && typeof nf.default === 'function') {
    const orig = nf.default
    nf.default = async (u: any, o: any) => {
      const url = urlOf(u)
      if (DEFAULT_BRIDGE.test(url)) {
        stray.push({ url, body: await bodyOf(u, o) })
        return new nf.Response(reply(), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return orig(u, o)
    }
  }
} catch { /* 无 node-fetch */ }

writeFileSync(join(CHANNEL_DIR, 'access.json'), JSON.stringify({
  allowFrom: [OWNER], groups: {}, voiceId: 'v-test', splitOnParagraph: true, paragraphDelay: 0,
}))
writeFileSync(join(CHANNEL_DIR, 'features.json'), JSON.stringify({
  version: 1, default: true,
  features: Object.fromEntries(['voice', 'image', 'stickers', 'moments', 'proactive', 'life', 'relationship', 'groups'].map(k => [k, true])),
}))

let srv: DispatcherServer | null = null
afterAll(() => { try { srv?.stop() } catch { /* ignore */ } cleanupBase() })

test('不设接缝_双语发送_语音请求URL恰为127.0.0.1:7788/send_voice_请求体带bot令牌_回包message_ids以4242结尾', async () => {
  tgReset(); tgDefaultHandler()
  srv = await startDispatcherServer()
  const r = await fetch(`${srv.base}/send`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-token': srv.token },
    body: JSON.stringify({ chat_id: OWNER, text: '甲', voice_text: '甲音', as_voice: true }),
    signal: AbortSignal.timeout(20000),
  })
  const json: any = await r.json()
  expect(r.status).toBe(200)
  expect(tgCount('sendMessage')).toBe(1)
  expect(stray.map(s => s.url)).toEqual(['http://127.0.0.1:7788/send_voice'])
  expect(stray[0].body.bot_token).toBe(BOT_TOKEN)
  expect(json.message_ids.at(-1)).toBe(4242)
}, 30000)
