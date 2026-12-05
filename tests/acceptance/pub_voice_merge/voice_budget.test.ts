// 行为 14、15【新】：合并语音单独计时，时长取 30 秒与 /send 总预算剩余时间中较小者，剩余预算已尽时不发。
// 进程内夹具 h3b_delivery/_fixtures.ts + 注入时钟（startDispatcherServer({ now })）。
// 隔离（本机 127.0.0.1:7788 上有真语音桥，绝不能连）：
//   - 接缝指向本机一个「接受即销毁」的监听端口（拦截层漏网也连不到任何真服务），在导入被测模块前设好
//   - fetch 与 node-fetch 外再包一层：发往 7788 的请求在进程内拦下、记为「误连默认地址」回 503；
//     发往接缝端口的请求在进程内处理（挂起到请求被中止）
// 注意：本文件须单独运行（bun test <本文件>）。
import { test, expect, afterAll } from 'bun:test'
import net from 'node:net'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'

// 接缝端口：测试自己持有，接受即销毁
const seamServer = net.createServer(s => s.destroy())
await new Promise<void>(res => seamServer.listen(0, '127.0.0.1', () => res()))
const SEAM_PORT = (seamServer.address() as net.AddressInfo).port
process.env.DISPATCHER_VOICE_BRIDGE_URL = `http://127.0.0.1:${SEAM_PORT}`

import {
  CHANNEL_DIR, OWNER, cleanupBase, startDispatcherServer, tgDefaultHandler, tgReset, tgSetHandler,
  type DispatcherServer,
} from '../h3b_delivery/_fixtures.ts'

const DEFAULT_BRIDGE = /^http:\/\/127\.0\.0\.1:7788(?=[/?#]|$)/
const SEAM = new RegExp(`^http://127\\.0\\.0\\.1:${SEAM_PORT}(?=[/?#]|$)`)
const strayDefault: string[] = []                       // 「误连默认地址」
const seamCalls: { url: string; body: any; aborted: boolean }[] = []

const urlOf = (input: any): string => (typeof input === 'string' ? input : input instanceof URL ? input.href : String(input?.url ?? input))
async function bodyOf(input: any, init?: any): Promise<any> {
  let text = ''
  try {
    if (typeof init?.body === 'string') text = init.body
    else if (input && typeof input === 'object' && typeof input.clone === 'function') text = await input.clone().text()
  } catch { /* ignore */ }
  try { return JSON.parse(text) } catch { return text }
}
/** 挂起到请求被中止；没有 signal 则永远挂着（由测试的 10 秒等待上限判失败） */
function hangUntilAborted(input: any, init: any, rec: { aborted: boolean }): Promise<never> {
  const signal: AbortSignal | undefined = init?.signal ?? input?.signal
  return new Promise((_, rej) => {
    if (!signal) return
    const onAbort = () => { rec.aborted = true; rej(Object.assign(new Error('aborted'), { name: 'AbortError' })) }
    if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true })
  })
}

const prevFetch = globalThis.fetch.bind(globalThis)
globalThis.fetch = (async (input: any, init?: any) => {
  const url = urlOf(input)
  if (DEFAULT_BRIDGE.test(url)) {
    strayDefault.push(url)
    return new Response('{}', { status: 503, headers: { 'content-type': 'application/json' } })
  }
  if (SEAM.test(url)) {
    const rec = { url, body: await bodyOf(input, init), aborted: false }
    seamCalls.push(rec)
    return hangUntilAborted(input, init, rec)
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
        strayDefault.push(url)
        return new nf.Response('{}', { status: 503, headers: { 'content-type': 'application/json' } })
      }
      if (SEAM.test(url)) {
        const rec = { url, body: await bodyOf(u, o), aborted: false }
        seamCalls.push(rec)
        return hangUntilAborted(u, o, rec)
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

afterAll(() => { try { seamServer.close() } catch { /* ignore */ } cleanupBase() })

const T0 = 1_000_000_000
const TEXT_MSG_ID = 55

/** 假 Telegram 收到 sendMessage 时把注入时钟拨到 T0 + elapsedMs */
async function run(elapsedAfterTextMs: number) {
  let clock = T0
  tgReset(); tgDefaultHandler()
  tgSetHandler((method) => {
    if (method === 'sendMessage') clock = T0 + elapsedAfterTextMs
    const result = method === 'sendMessage' ? { message_id: TEXT_MSG_ID, chat: { id: 1 }, date: 0 } : true
    return new Response(JSON.stringify({ ok: true, result }), { status: 200, headers: { 'content-type': 'application/json' } })
  })
  seamCalls.length = 0; strayDefault.length = 0
  const srv: DispatcherServer = await startDispatcherServer({ now: () => clock })
  try {
    const t = Date.now()
    const r = await fetch(`${srv.base}/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-token': srv.token },
      body: JSON.stringify({ chat_id: OWNER, text: '甲', voice_text: '甲音', as_voice: true }),
      signal: AbortSignal.timeout(10000),
    })
    const elapsed = Date.now() - t
    return { status: r.status, json: (await r.json()) as any, elapsed }
  } finally { try { srv.stop() } catch { /* ignore */ } tgDefaultHandler() }
}

test('语音预算只剩0点5秒_语音桥不回_5秒内返回_文字成功_回包不含语音号_语音请求被中止', async () => {
  const r = await run(59_500)
  expect(r.elapsed).toBeLessThan(5000)
  expect(r.status).toBe(200)
  expect(r.json.ok).toBe(true)
  expect(r.json.planned).toBe(1)
  expect(r.json.sent).toBe(1)
  expect(r.json.parts[0].ok).toBe(true)
  expect(r.json.message_ids).toEqual([TEXT_MSG_ID])
  expect(seamCalls.length).toBe(1)
  expect(seamCalls[0].aborted).toBe(true)
  expect(strayDefault).toEqual([])
}, 30000)

test('总预算已尽60秒零1毫秒_不调语音桥_文字成功_回包不含语音号', async () => {
  const r = await run(60_001)
  expect(r.status).toBe(200)
  expect(r.json.ok).toBe(true)
  expect(r.json.parts[0].ok).toBe(true)
  expect(r.json.message_ids).toEqual([TEXT_MSG_ID])
  expect(seamCalls.length).toBe(0)
  expect(strayDefault).toEqual([])
}, 30000)
