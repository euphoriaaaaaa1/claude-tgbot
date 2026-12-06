// pub-rel-init：「关系进展」开关关掉的 bot，worker 拼给模型的消息里不再带关系状态句（行为 22）。
// 零副作用：HOME/CHANNEL_DIR 全在临时目录，不起进程、不联网（PYTHON_BIN 指向不存在的路径）。
// 模块级 CHANNEL_DIR 在首次 import 时定死：先设环境变量再动态 import。
// features.json 按修改时间、大小、inode 缓存：每例先删再写，且让每例内容长度互不相同（尾部补空格）。
// stderr 出现一行 situation-bridge: probe_failed 属预期。
import { test, expect, afterAll } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const BASE = mkdtempSync(join(tmpdir(), 'pri-gate-'))
const BOT_DIR = join(BASE, 'channels', 'bot1')
mkdirSync(BOT_DIR, { recursive: true })
mkdirSync(join(BASE, 'home'), { recursive: true })
Object.assign(process.env, {
  HOME: join(BASE, 'home'), CHANNEL_DIR: BOT_DIR, BOT_NAME: 'bot1', TELEGRAM_WORKER_BOT: 'bot1',
  TELEGRAM_DISPATCHER_URL: 'http://127.0.0.1:9', TELEGRAM_BOT_TOKEN: 'FAKE-TOKEN-DO-NOT-LEAK', BOT_TZ: 'UTC',
  PYTHON_BIN: join(BASE, 'no-such-python'),
})
afterAll(() => { try { rmSync(BASE, { recursive: true, force: true }) } catch { /* ignore */ } })

const SENTINEL = '[REL-GATE-SENTINEL-5c1e] 关系哨兵句'
const FEATURES_FILE = join(BOT_DIR, 'features.json')
writeFileSync(join(BOT_DIR, 'relationship.json'), JSON.stringify({ prompt_snippet: SENTINEL }))

const { WorkerManager } = await import('../../../dispatcher/worker-manager')

function build(meta: Record<string, unknown>): string {
  const manager = Object.create(WorkerManager.prototype) as any
  manager.inFlight = null; manager.phaseVal = 'running'; manager.queue = []
  return String(manager.buildContent(meta))
}

const GROUP_ID = '-1009876543210'
const directorCall = () => build({
  text: '[director] 群里有新消息，轮到你说话了。', chat_id: GROUP_ID, from_id: GROUP_ID,
  from_username: 'director', sender_username: 'director', chat_type: 'group', scene: 'group',
  is_bot_sender: false, ts: '2026-11-12T08:00:00.000Z', message_id: '201',
})
const privateMessage = () => build({
  text: '在吗', chat_id: '555001', from_id: '555001', from_username: 'owner', sender_username: 'owner',
  chat_type: 'private', scene: 'private', is_bot_sender: false, ts: '2026-11-12T08:02:00.000Z', message_id: '301',
})

// 每例：[编号, 说明, features.json 内容（null 表示没有这个文件）, 驱动, 是否应带哨兵句]
type Row = [string, string, string | null, 'group' | 'private', boolean]
const ROWS: Row[] = [
  ['①', '群聊：default 真、relationship 假 → 关', '{"version":1,"default":true,"features":{"relationship":false}}', 'group', false],
  ['②', '群聊：default 假、relationship 真 → 开', '{"version":1,"default":false,"features":{"relationship":true}}', 'group', true],
  ['③', '群聊：没有 features.json → 开', null, 'group', true],
  ['④', '群聊：缺 relationship 键、default 真 → 开', '{"version":1,"default":true,"features":{"voice":true}}', 'group', true],
  ['⑤', '群聊：缺 relationship 键、default 假 → 关', '{"version":1,"default":false,"features":{"voice":true}}', 'group', false],
  ['⑥', '群聊：relationship 是字符串 "true" → 关', '{"version":1,"default":true,"features":{"relationship":"true"}}', 'group', false],
  ['⑦', '群聊：features.json 不是合法 JSON → 关', '{"version":1,', 'group', false],
  ['⑧', '私聊：default 真、relationship 假 → 关', '{"version":1,"default":true,"features":{"relationship":false}}', 'private', false],
  ['⑨', '私聊：default 假、relationship 真 → 开', '{"version":1,"default":false,"features":{"relationship":true}}', 'private', true],
]

test.each(ROWS.map((row, index) => [...row, index] as [...Row, number]))(
  '行为22 %s %s', (_no, _label, features, driver, expectSentinel, index) => {
    rmSync(FEATURES_FILE, { force: true })
    if (features !== null) writeFileSync(FEATURES_FILE, features + ' '.repeat(index + 1))
    const content = driver === 'group' ? directorCall() : privateMessage()
    expect(content.includes(SENTINEL)).toBe(expectSentinel)
  })
