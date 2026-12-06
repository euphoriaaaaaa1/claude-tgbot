# claude-tgbot

把 Claude Code 变成一个有长期记忆、生活作息和关系状态的 Telegram 角色。它在 Telegram 里和你私聊、在群里和其他 bot 聊天，也能发朋友圈、发语音、按人设生图。

> **本仓库不附带现成人设。** 新建 bot 时只有一份空白模板，角色、说话方式、边界都由你自己写。仓库里的 `channels/_persona_template/` 也只是空壳。

---

## 1. 它由哪几块组成

| 模块 | 作用 |
|---|---|
| `dispatcher/` | 每个 bot 一个 Telegram 长轮询进程，负责收消息、合并连发、调用 worker、投递回复 |
| `adapters/` | 8767 管理台背后的两套底层：本机 Claude Code（`claude`）和外部 dsh（`dsh`） |
| `moments/` | 8767 管理台（登录、总览、供应商、功能开关、画风、朋友圈、参数页） |
| `provider_config.py` | 供应商清单的唯一写者；页面、代理、dispatcher 都只读它写出的结果 |
| `bot_features.py` | 八项功能开关的唯一写者；同步技能文件 |
| `platform_services.py` | macOS launchd / Linux systemd --user / Windows 计划任务的统一注册入口 |
| `jiwen/`、`holiday.py`、`school_calendar.py` 等 | 情绪/关系数值、节假日、校历、生活情境 |

合并连发：同一聊天里连着发的几条文字，静默满 8 秒后合成一条交给 bot；bot 正在回这个聊天时又发来的文字，等这一轮回完再按同样的静默窗合并，不会插进正在回的那一轮。私聊和群聊同样适用。参数与关闭方式见第 5 节。

---

## 2. 安装（macOS / Linux）

### 2.1 前置依赖

- Python 3.10 或更新
- [Bun](https://bun.sh)
- Claude Code CLI：`npm install -g @anthropic-ai/claude-code`，装完运行一次 `claude` 完成登录
- 可选：dsh（第二底层，见 §7）

### 2.2 一条命令

```bash
git clone https://github.com/euphoriaaaaaa1/claude-tgbot.git
cd claude-tgbot
bash install.sh
```

`install.sh` 会：

1. 检查 Python / Bun / Claude CLI；
2. `pip install -r requirements.txt`，并在 `dispatcher/` 里 `bun install`；
3. 只在文件不存在时复制 `configs/_global.example.yml` → `configs/_global.yml`、`configs/providers.example.json` → `configs/providers.json`（0600）、`restart-bots.example.sh` → `restart-bots.sh`；安装随包表情包（见 §8.1，已有表情包清单时跳过）；
4. 运行 `scripts/setup_keys.sh`，逐项告诉你去哪拿、填哪里；
5. 注册登录自启（macOS launchd / Linux systemd --user），并注册 `provider-web`（8767 管理台）。

重复运行是安全的：已有的配置、`.env`、`channels/<bot>/` 不会被覆盖。只想预览：`DRY_RUN=1 bash install.sh`。

装完先设置管理台口令（没有默认口令）：

```bash
python3 -m moments.panel_auth --set-password
```

然后打开 <http://127.0.0.1:8767/login>。管理台由 `provider-web` 服务提供；若脚本提示注册失败，手动重跑：

```bash
python3 platform_services.py register provider-web --repo "$PWD"
```

首次用 `claude` 新建 bot 前，按 §5 信任 `~/.claude/channels`。

`install.sh` 不接受位置参数，只支持 macOS/Linux；Windows 用 §3 的原生步骤。

### 2.3 三把必填密钥

| 密钥 | 用途 | 填到 |
|---|---|---|
| Telegram bot token | bot 收发消息 | `~/.claude/channels/<bot>/.env` 的 `TELEGRAM_BOT_TOKEN` |
| 你的 Telegram 数字 user_id | 私聊白名单 | `~/.claude/channels/<bot>/access.json` 的 `allowFrom` |
| DeepSeek API key | 情绪分、关系数值、群聊导演、主动消息 | `configs/_global.yml` 的 `jiwen.delta_llm.api_key` |

- token：Telegram 里找 `@BotFather` → `/newbot`。
- user_id：找 `@userinfobot` 发一句话，它回的 `Id` 就是；不是 `@用户名`。
- DeepSeek key：`platform.deepseek.com` → API keys。

随时补填：

```bash
bash scripts/setup_keys.sh          # 交互式
bash scripts/setup_keys.sh --check  # 只检查
```

### 2.4 启动 bot

```bash
bash restart-bots.sh
```

日志默认在 `~/.claude/dispatcher/logs/<bot>-dispatcher.log`。停止：

```bash
bash stop-bots.sh
```

### 2.5 装完自检（三步）

1. **管理台能开**：设置口令后打开 <http://127.0.0.1:8767/login>，应看到登录页；登录后 `/console`、`/provider` 都能打开。`/login` 返回 503 表示还没设置口令，回 §4.1。
2. **服务在跑**：分别查两个服务：
   ```bash
   python3 platform_services.py status autostart --repo "$PWD"
   python3 platform_services.py status provider-web --repo "$PWD"
   ```
3. **能建出 bot**：按 §5 新建一只，总览出现这张卡片；如果“首次拉起”显示待 dispatcher，先 `bash restart-bots.sh`，再启用一次。

---

## 3. 安装（Windows 10/11，原生，不需要 WSL）

依赖同 §2.1。打开 PowerShell：

```powershell
git clone https://github.com/euphoriaaaaaa1/claude-tgbot.git
cd claude-tgbot
python -m pip install -r requirements.txt
cd dispatcher; bun install; cd ..

copy configs\_global.example.yml configs\_global.yml
# 用记事本填 DeepSeek key
notepad configs\_global.yml

# 启动 dispatcher
powershell -ExecutionPolicy Bypass -File windows\start-bots.ps1

# 启动 8767 管理台
powershell -ExecutionPolicy Bypass -File windows\start-provider-web.ps1

# 注册计划任务（登录自启、主动消息、情绪 tick、记忆压缩、8767、8770），并先安装随包表情包
powershell -ExecutionPolicy Bypass -File windows\register-tasks.ps1
```

不注册计划任务时，表情包可单独安装：`python scripts\install_stickers.py`（规则见 §8.1）。

卸载计划任务：

```powershell
powershell -ExecutionPolicy Bypass -File windows\unregister-tasks.ps1
```

单只重启某一只 bot 的 dispatcher：`powershell -ExecutionPolicy Bypass -File windows\restart-bots.ps1 -Only <bot编号>`（管理台「重启」在主程序没响应时也走它；真机未测）。

提示“禁止运行脚本”时，在命令前加 `-ExecutionPolicy Bypass`。中文路径、带空格路径已在脚本里处理；仍建议把仓库放在纯英文路径下。

---

## 4. 8767 管理台与登录

管理台是本项目唯一的网页入口，默认只监听 `127.0.0.1:8767`，**没有默认口令**。

### 4.1 第一次：设置口令

```bash
python3 -m moments.panel_auth --set-password
python3 -m moments.panel_auth --show-status
```

`--set-password` 会在终端里提示输入两次口令（不回显），所以要在**交互式终端**里跑，不能把口令管道进去。口令哈希和 cookie secret 写在 `~/.claude/secrets/moments-panel.env`（0600）。设置新口令会让旧会话全部失效。

### 4.2 启动

```bash
MOMENTS_WEB_MODE=provider python3 -m moments.web
```

或注册成用户级服务：

```bash
python3 platform_services.py register provider-web --repo "$PWD"
python3 platform_services.py start provider-web --repo "$PWD"
```

打开 <http://127.0.0.1:8767/login>。未设置口令时页面会提示先跑 `--set-password`，不会以零鉴权状态开放。

| 页面 | 用途 |
|---|---|
| `/console` | bot 总览、新建、启停、归档/删除、人设、生活设定、语音、功能开关、群聊 |
| `/provider` | 供应商清单、绑定、模型、思考强度、重启、代理 |
| `/params` | `configs/_global.yml` 的参数页 |
| `/styles` | 画风（可选） |
| `/moments` | 朋友圈页 |
| `/console/stickers` | 表情包 |

> `MOMENTS_WEB_HOST` 只能填回环地址；填非回环会直接退出。不要把 8767 直接暴露到公网。

---

## 5. 新建 bot（空白模板）

推荐从管理台建：

1. 登录 8767 → `/console` → 新建；
2. 填 bot 编号（小写字母开头，2–32 位）、显示名；
3. 粘贴从 `@BotFather` 拿到的 token；
4. 填你的数字 user_id；
5. 人设选 **空白（blank）**，或直接粘贴你自己写的人设；
6. 选功能开关，保存。

编号 `jiwen`、`director`、`voicecall`、`media`、`group_transcripts`、`telegram` 等是保留字，不能用作 bot id。

> 首次用 `claude` 启动 bot 时，Claude Code 会询问是否信任工作目录；选信任 `~/.claude/channels`（所有 bot 目录都在其下），否则 bot 的文件读写会被拦截。

新建后：

- 人设：`/console` → 该 bot → 人设。空白模板只写了一句“在这里写下你的 bot 的角色、说话方式与边界”，**没有现成人设**。
- 生活设定：作息、爱好、城市、生日、校历、思念值变化规则等可在 `/console` 的生活设定页填。
  - 「思念值变化规则」是嵌套在 `jiwen.delta_hints` 的一项，留空时页面会提示它影响 bot 主动找你的频率；保存只改这一个子键，`jiwen` 下其他设置和注释原样保留。
  - 不想手填可以用起草脚本：`python3 scripts/draft_proactive_config.py <bot编号>` 会读这只 bot 的人设，调你在 `jiwen.delta_llm` 里配的模型地址起草「人设摘要」「什么情况下主动说话」「思念值变化规则」「睡觉时段」四项，写到 `<bot编号>-proactive-draft.yml`（0600）。**草稿只供你过目，不会自动写入**；确认后用 `--apply` 才写进配置，其他键不变、自动备份。要草拟 dsh 后端 bot 的睡觉时段用 `--backend dsh`。
  - 人设全文会发给该模型地址（单份超过 256 KiB 会直接拒绝），地址只允许 https 或本机回环 http，不跟随重定向。
- 语音：可填 TTS 音色编号；不填走默认音色。
- 段间停顿与连发合并：新建的 bot 在 `access.json` 里默认写好 `splitOnParagraph: true`、`paragraphDelay: 1200`（回复按段落分条发，段间停 1.2 秒）和 `burstWindowMs: 8000`、`burstMaxMs: 0`（连发的文字静默满 8 秒再合并，不设总上限）。
  - bot 正在回某个聊天时，这个聊天里又发来的文字会先攒着，等这一轮回完再按静默窗放行：最后一条已经静默满 8 秒的马上投，没满的等满再投。图片、文件仍是先把攒着的文字投出去再单独投。私聊和群聊同样适用；群里换人说话会把攒着的那一波先投掉，但同一个人一直隔不到 8 秒就再发，这一波会一直攒着不投。
  - 关闭合并：`burstWindowMs` 写 `0`，消息一到就投（与早先不合并的行为相同）。
  - 给合并设总上限：`burstMaxMs` 写正数（毫秒），自第一条起满这么久必投；写的值小于 `burstWindowMs` 时按 `burstWindowMs` 算。
  - 老 bot 注意：`access.json` 里没写这两个键的 bot，缺省值从原先的 5 秒静默、12 秒上限改成了 8 秒静默、无上限；以前写 `burstMaxMs: 0` 实际等于窗口长度，现在表示无上限。想恢复原先的静默与上限时长，就把这两个键写成 `5000`、`12000`（回复途中扣住连发仍然生效，只有 `burstWindowMs: 0` 能整体关掉合并）。改完重启该 bot 生效。
- 压缩与清空后的补回：四条 SessionStart 钩子，管理台新建的 bot 自动带齐。
  - 压缩后补回群聊：对话上下文被压缩后，把所在群最近的聊天补回去；
  - 压缩后补回私聊：把最近的私聊原文补回去；
  - 一次性找回：布防后 72 小时内的下一次恢复会话，把更早压缩时丢掉的私聊补回；没布防什么都不做。守卫压缩丢了老对话后会自动布防，也可以手动 `--recall` 布防；在 bot 目录的 `.claude/` 下放一个 `compact-recall.auto-off` 文件可关掉自动布防。补回的私聊要等进了会话才算用掉（之后那一轮用户消息写进了会话文件，接口报错的那一轮也算）；bot 在收到下一条消息前被重启，下次恢复会话会再补，最多 5 次。删掉 `.claude/compact-recall.armed` 即取消这一次找回；
  - 清空后回顾：/clear 后的新会话里放进清空时写下的对话摘要全文，每次清空只放一次。

  更早建的 bot 跑一次 `python3 scripts/install_compact_hook.py ~/.claude/channels/<bot编号>` 补齐四条（可重复跑，已装的不会再装、不会再备份；该 bot 目录下要已有 `.claude/settings.json`，内容是 `{}` 也行）；加 `--recall` 同时布防一次性找回。补装命令只打印 `hooks.SessionStart` 的变化，别的钩子显示为占位，settings 里的 env 等内容不会打到终端。
- 启停：总览页的启用/停用。停用后不再收发消息。
- 重启：卡片上的「重启」。主程序正常时只重启 worker；主程序没响应时（卡片显示红色的「主程序没响应」）只把这一只 bot 的主程序连 worker 一起重启，通常十几秒，别的 bot 不受影响。
  - 「主程序没响应」的判法：主程序的本机接口两次都没答上，或主程序在、但超过 300 秒没从 Telegram 成功拉到更新且线路判断没报断线。主程序刚启动或电脑刚唤醒的几秒里可能短暂出现，属正常。
  - 单只重启在 macOS/Linux 上跑 `dispatcher/restart-one.sh <bot编号>`，Windows 上跑 `windows\restart-bots.ps1 -Only <bot编号>`（Windows 真机未测）。环境取管理台进程的环境，你在自己复制的 `restart-bots.sh` 里另加的变量（代理等）不会带上，要带就写进该 bot 的 `.env`；Windows 上只从 `.env` 读令牌，其余环境同样取管理台进程的。
  - Linux 上管理台跑成 systemd 用户服务时，单只重启改用 `systemd-run --user --scope` 把脚本和它拉起的主程序放进独立的 scope，管理台服务停止、重启或崩溃自动重启时不会连带停掉它们。前提是 `systemd-run` 在 PATH 里、本用户的 systemd 用户管理器（用户会话总线）连得上；每次重启前先用同样的参数试跑一次 `systemd-run ... true`（至多 5 秒），试跑失败（systemd 低于 236 不认 `--collect`、用户管理器连不上等）或前提不满足时照旧直接起脚本，这时经网页重启过的主程序挂在管理台服务名下，管理台服务一重启它们也会被一起停掉，要用 `bash restart-bots.sh` 整体重启恢复。这一条尚未在 Linux 真机上验证。
  - 只停这一只：`restart-bots.sh`、`restart-one.sh`、`windows\start-bots.ps1` 拉起主程序时在命令行末尾带 `--bot=<bot编号>`，单只重启只停带本 bot 这个标记的本仓库主程序。pid 文件指向别的 bot（旧 pid 被复用）或没有这个标记的进程时不停，按没在跑处理；它若仍占着端口，单只重启报「端口仍被占用」并退出 3，不另起一个。加这个标记之前已经在跑的主程序就是这种情况。macOS/Linux 老用户的 `restart-bots.sh` 是早先从示例复制的，不带这个标记（`install.sh` 不会覆盖它，只会提示），要先 `cp restart-bots.example.sh restart-bots.sh` 重新复制（或在自己那份拉起主程序那行末尾加上 `"--bot=$bot"`），再跑一次 `bash restart-bots.sh` 整体重启；Windows 的脚本随仓库更新，跑一次 `windows\restart-bots.ps1` 整体重启即可。
  - 关掉判活与整只重启：建空文件 `~/.claude-tgbot/dispatcher-check.off`（Windows 为 `%USERPROFILE%\.claude-tgbot\dispatcher-check.off`），立即生效，概览与重启回到只看 worker 的旧行为。关掉线路判断（`linkGateEnabled: false`）后断网也会显示「主程序没响应」，这时可以用它关掉。

手动建（管理台不可用时）：

```bash
cp -r channels/_persona_template ~/.claude/channels/mybot
cp configs/_example.yml configs/mybot.yml
# 编辑 configs/mybot.yml：id / display_name / chat_id / birthday 等
# 编辑 ~/.claude/channels/mybot/.env：TELEGRAM_BOT_TOKEN=...
# 编辑 ~/.claude/channels/mybot/access.json：allowFrom 填你的数字 user_id
bash restart-bots.sh
```

### 5.1 bot 与你的全局 Claude 设置

bot 的 worker 默认只加载 bot 自己的项目设置与本地设置（`--setting-sources project,local`），你的用户级设置 `~/.claude/settings.json` 不再整份进 bot。

- 不再给 bot 用的：用户级钩子、插件、`~/.claude/skills/` 下的个人技能、全局 `CLAUDE.md`，以及 Claude Code 自带的通用技能（代码审查、定时任务、调试之类）。bot 只剩它自己目录 `.claude/skills/` 里的技能和生图技能。
- 个人技能与个人命令（`~/.claude/commands/`）会自动按名字关掉。个人子代理（`~/.claude/agents/`）在 bot 文件夹位于家目录下时仍会进 bot，这是 Claude Code 的已知限制，bot 文件夹放在家目录以外的不受影响。
- 依赖某个个人技能的，两条出路：把它放进 bot 目录的 `.claude/skills/`，或建下面的关闭标记。
- 生图技能照常可用：dispatcher 在 `~/.claude/worker-shared/` 下建一个指向 `$NOVELAI_SKILL_ROOT`（默认为仓库内的 `skills/novelai-skill`）的链接挂给 bot；该目录不在就不建。
- 跟随全局的：bot 自己没配的供应商、模型、思考强度。全局 `settings.json` 的 `env` 段整段带进 worker 的进程环境（bot 自己 env 里已有的键不被覆盖）；`effortLevel` 与 `modelSettings`、`alwaysThinkingEnabled`、`switchModelsOnFlag`、顶层 `model` 在 bot 两份设置都没设时照搬。
- 全局的禁止规则 `permissions.deny` 与 bot 自己的合并后照样带给 bot；要约束 bot 的规则，请写进 bot 自己的 `.claude/settings.json`。worker 以跳过权限确认的模式运行，全局禁止规则在这种模式下是否生效尚未验证。
- /clear 时生成摘要的那次模型调用同样不加载用户级设置，模型与供应商仍跟随全局。Windows 上这次调用的临时目录位于用户目录之下，全局 `CLAUDE.md`、个人技能与个人命令仍可能进入摘要调用，这是已知限制。

关闭标记有两种，存在即生效（不读内容），下次拉起 worker 或下次 /clear 时生效，不用重启 dispatcher：

- 只关这只 bot：`touch ~/.claude/channels/<bot编号>/.worker-isolation-off`
- 关全部 bot（含之后新建的）：`touch ~/.claude/channels/.worker-isolation-off`，即所有 bot 目录的上一级目录下。
- Windows 上在 PowerShell 里建：只关这只用 `New-Item -ItemType File -Force "$env:USERPROFILE\.claude\channels\<bot编号>\.worker-isolation-off"`，关全部用 `New-Item -ItemType File -Force "$env:USERPROFILE\.claude\channels\.worker-isolation-off"`。

关闭后这只 bot 的 worker 与 /clear 摘要都回到旧方式（加载用户级设置）。以下情形自动走旧方式，不用手动关：用户级设置里有 `apiKeyHelper`、`awsAuthRefresh`、`awsCredentialExport`、`gcpAuthRefresh`、`proxyAuthHelper` 任一，且 bot 自己没设同名键；准备步骤失败，例如共享链接建不成、`.worker-settings.json` 写不成；每次启动自查发现隔离设置没被 Claude Code 认出、生图技能没挂上、或 worker 在初始化前异常退出，这一次对话照常跑完，下次启动退回旧方式，dispatcher 重启后再试。用了上述名单之外的自定义登录方式的，请建关闭标记。

说明与自检：

- dispatcher 日志里每次拉起有一行 `WORKER-ISOLATION`：`mode=on status=ok` 表示已隔离；`status=degraded reason=<原因>` 表示这次走了旧方式；`mode=off` 表示关闭标记生效。
- 想确认全局 `CLAUDE.md` 没进 bot：在全局 `CLAUDE.md` 里临时加一句只有你知道的话，下次 /clear 后问 bot 是否知道，确认后删掉。
- 已在进行的会话要到下次压缩或 /clear 后才完全生效，此前会话里还留着旧的技能清单与全局说明。
- bot 的人设 `CLAUDE.md` 只经系统提示进上下文一次；已有会话历史里早先自动加载的旧副本要到下次压缩或 /clear 后才消失。
- 不支持 `CLAUDE_CONFIG_DIR`：dispatcher 与四条钩子都按 `~/.claude` 定位会话与设置。
- Windows 上共享链接用目录联接（junction），这一套尚未在 Windows 真机上实测；遇到 bot 画不了图或行为异常，先建全局关闭标记。另有一个已知限制：Windows 用户名含 `&` 时，bot 可能读不到图片附件。

---

## 6. 模型与供应商

一个 bot 的“说话模型”来自供应商绑定。两种用法：

### 6.1 Claude 官方订阅

终端里跑一次 `claude` 登录。管理台的 Claude 底层会走本机凭据；不需要把 key 写进任何仓库文件。

### 6.2 第三方 Anthropic 兼容中转

在 `/provider` 新建供应商：填名称、Base URL、API key、模型列表、默认模型。要求上游支持 **Anthropic Messages API**；只支持 OpenAI 格式的中转不能用。

- 供应商清单只由 `provider_config.py` 写：`configs/providers.json`（0600，含明文 key，已在 `.gitignore`）。
- 页面永远只回 `****abcd` 形式的掩码；不会回显完整 key。
- 绑定后按页面提示重启 bot 生效。
- `provider-proxy`（8770）是可选的本机代理实例，由同一份清单派生；不用可不注册：

```bash
python3 platform_services.py register provider-proxy --repo "$PWD"
```

- 该服务需要自行放置 `cli-proxy-api` 二进制（公开版不随附）：优先读 `CLAUDEBOT_CLI_PROXY_BIN`，否则找 `~/Library/Application Support/claudebotlife-provider-proxy/cli-proxy-api` 或 `~/.claude-tgbot/cli-proxy-api`。未安装时服务会明确报错退出，不影响其他功能。

- 每个 bot 的 `<channels>/<bot>/.claude/settings.json` 由 `provider_config` 写。**不要手改**；如果你在 `settings.local.json` 里写了 `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_MODEL` / `ANTHROPIC_API_KEY`，管理台会报 `local_conflict` 并拒绝写入，需要你手工清掉这几个键再重试。
- 旧版配置迁移（一次性、默认 dry-run）：

```bash
python3 scripts/migrate_legacy_providers.py --dry-run
# 确认后再加 --apply
```

---

## 7. 双底层：Claude 与 dsh

管理台可以同时显示两套底层，顺序由 `CONSOLE_BACKENDS` 控制，默认 `claude,dsh`。

- `claude`：本机 Claude Code。装好 CLI 并登录即可用。
- `dsh`：**外部依赖，不在本仓库内**。需要你另行安装并运行它的本机适配器：
  - 地址：`CONSOLE_DSH_ADAPTER_URL`，默认 `http://127.0.0.1:17990`，只允许回环；
  - 令牌文件：`CONSOLE_ADAPTER_TOKEN_FILE`，默认 `~/.config/claude-dsh-console/adapter.token`，只读，程序不打印、不修改；
  - dsh 适配服务从 `DSH_CONSOLE_TOKEN_FILE` 读令牌，默认同为 `~/.config/claude-dsh-console/adapter.token`；两边的令牌内容必须一致，通常指向同一个文件。令牌用可打印 ASCII 随机串，文件建议权限 0600。dsh 适配服务每次请求都重新读取令牌文件，更换令牌不需要重启；启动时令牌文件缺失、不可读或为空则拒绝启动；
  - Windows 上给令牌文件收紧 ACL：
    ```powershell
    icacls "%USERPROFILE%\.config\claude-dsh-console\adapter.token" /inheritance:r /grant:r "%USERNAME%:R"
    ```
### 7.1 装 dsh（可选，三步）

1. **装 dsh**：clone `https://github.com/wsxwj123/dsh-bot`（公开仓），需要 bun 和 python3。仓库必须放在**家目录根下**（如 `~/dsh-bot`）——放桌面/文稿/下载/iCloud 下，macOS 隐私保护会拦住 launchd。
2. **生成令牌**：写一个随机串到 `~/.config/claude-dsh-console/adapter.token`，权限 0600。两边默认读同一个文件，只需生成一次。
   ```bash
   mkdir -p ~/.config/claude-dsh-console
   python3 -c 'import secrets; print(secrets.token_hex(32))' > ~/.config/claude-dsh-console/adapter.token
   chmod 600 ~/.config/claude-dsh-console/adapter.token
   ```
3. **起适配服务**：在 dsh 仓里运行 `python3 -m moments.adapter_service`，默认监听 `127.0.0.1:17990`，只允许回环。macOS 可用 dsh 仓自带的 `com.dsh-bot.console` launchd 任务常驻；Linux/Windows 需要自己用 tmux 或系统服务拉起。

最小验证：

```bash
curl -H "Authorization: Bearer $(cat ~/.config/claude-dsh-console/adapter.token)" \
  http://127.0.0.1:17990/adapter/v1/meta
```

应返回 `{"backend":"dsh","adapter":"v1",...}`。然后在启动 8767 时设置 `CONSOLE_DSH_ADAPTER_URL=http://127.0.0.1:17990`（只认回环，写局域网 IP 或主机名会被拒）。

### 7.2 必须知道的限制

- dsh 只提供本机 `/adapter/v1` 接口，不提供公网服务；管理台和 dsh 必须在同一台机器上。
- 开机自启只有 macOS（launchd）；Linux/Windows 要用户自己拉起适配服务。
- dsh 侧 bot 运行还需要它自己的供应商清单与每只 bot 的配置（`~/.dsh-bot/` 下），先按 dsh 仓文档配好，公开版的“新建 bot”才能建出可用的 dsh bot。
- dsh 的 oauth 账号接口在没配 cliproxy 时会返回 `warnings: ["cliproxy_unconfigured"]`，功能可用，忽略这条 warning 即可。
- 公开版暂不接入 dsh 的技能全文接口（`/adapter/v1/bots/{id}/skills/{name}`）；管理台不展示技能页。

- dsh 没装或没启动时，总览里该侧显示 `未安装 / 未配置 / 连接失败`，Claude 侧不受影响；相关写接口返回 502/503，不会静默成功。
- 切换底层：`/console` 的 bot 页 → 切换。两边都必须启用，目标边必须开启群聊；切换是异步任务，页面会显示进度和失败步骤。失败不会假装回滚，按页面提示处理。

---

## 8. 功能开关（八项）

每个 bot 的开关存在 `<channels>/<bot>/features.json`，管理台的 `/console` 功能开关页是唯一写入口。

| 键 | 页面标签 | 说明 |
|---|---|---|
| `voice` | 发语音 | 需要语音桥/TTS 配置；会放上 voice 技能 |
| `image` | 生图 | 需要画风页的 NovelAI 令牌或本机 ComfyUI |
| `stickers` | 表情包 | 会放上 gif 技能 |
| `moments` | 朋友圈 | 发圈、看圈、回评论 |
| `proactive` | 主动找你聊 | 按生活素材和随机间隔主动私聊 |
| `life` | 生活作息 | 作息、爱好、情境；关掉后主动消息会缺素材 |
| `relationship` | 关系进展 | 情绪/关系数值影响语气和主动行为 |
| `groups` | 群聊 | 群内发言、群聊发现、群成员管理 |

- 文件不存在 = 八项全开；文件读不出 = 八项全关并给出 warning。
- 改开关会让程序同步对应技能文件；部分改动需要重启 bot 才完全生效。
- 缺前提时页面会提示缺什么（缺语音编号、缺 NovelAI 令牌、缺朋友圈库、缺私聊编号等），不会只报一个笼统失败。
- 关系进展的起步值：新建 bot 时，所选底层支持的话，对话框里会多出好感、信任、nsfw 三个必填框（0 到 100 的整数），精力固定为 85；经接口新建而不带这三个值时，按陌生人起步（好感 5、信任 5、nsfw 0）。claude 侧建 bot 时就写好关系文件，与这项开关勾没勾无关。
- 从旧版升级：claude 侧缺关系文件的 bot 以后按陌生人起步（旧版按好感 90、信任 88、nsfw 35），常见于关系进展一直关着、后来才打开的 bot；关系进展关着的 bot，提示里不再带关系状态那句，features.json 读不出时同样不带；切换底层不带关系值，目标边按陌生人起步。

### 8.1 表情包库

仓库自带 84 张 sfw 表情包（`assets/stickers/sfw/`，含 `manifest.json`）。`install.sh`（Windows 为 `windows\register-tasks.ps1`）会调用 `scripts/install_stickers.py` 安装，也可以单独运行它：

- 图片复制到 `STICKERS_DIR` 下的 `sfw/` 子目录。`STICKERS_DIR` 未设置时为 `~/resource/stickers`，与 dispatcher 发送表情图时认可的目录一致；自定义时须为绝对路径或以 `~/` 开头，并且与运行 dispatcher 时的取值相同。Windows 上以 `/` 或 `\` 开头而不带盘符的路径（如 `\stickers`）不算绝对路径，安装会报错退出，须写成 `D:\stickers` 这样带盘符的完整路径。
- 生成 `~/.claude/channels/_shared/stickers.json`：`sfw` 档每条含 `id`、`tier`、`url`、`label`、`path`（复制后的绝对路径），有分类时另含 `category`；随包图片没有网络来源，`url` 为空；`nsfw` 档为空。
- **已有清单不覆盖**：`stickers.json` 已存在时整步跳过，图片也不复制，只打印一句提示，不合并、不改动。目标目录里已有同名图片时不覆盖，清单指向已有文件。
- 有图片复制失败时不生成清单并报错；修好后重跑会补齐图片再生成清单。重复运行结果不变。
- 自己扩充表情库：把图片放进 `STICKERS_DIR` 下，再按上面的字段往 `stickers.json` 的 `sfw` 或 `nsfw` 档追加条目。

也可以在管理台的表情包页 `/console/stickers` 浏览、上传、按链接添加、改标签与分类、移除（移除只把图片挪进回收目录，不删除）。使用前注意：

- **先跑随包安装，再用页面**：页面第一次添加时会创建 `stickers.json`，之后再运行 `scripts/install_stickers.py` 会因清单已存在而整步跳过，随包表情就装不上了。
- 8767 管理台与 dispatcher 必须使用同一个 `STICKERS_DIR`。取值不同时，页面会把库里的条目判为不在图片目录里（改、删报找不到，图片打不开），新加的图 dispatcher 也不会发送。
- 按链接添加会拒绝指向本机与内网的地址（直接写 IP、localhost、解析到内网或保留地址段，含 `198.18.0.0/15`），通过核对的地址直接建连，不再重新解析。8767 进程的环境变量里设了 HTTP/HTTPS 代理时，目标由代理去解析，这一路的内网防护由代理负责。系统开着代理软件的 fake-ip 模式时，域名解析结果会落在 `198.18.0.0/15`，按链接添加会被拒绝，请改用上传。

---

## 9. 朋友圈、生图与画风（可选）

### 9.1 朋友圈

- 页面：`/moments`。
- 内容存在 SQLite（默认 `~/.claude-tgbot/state.db`，可用 `CLAUDEBOT_DB_PATH` 改）。登录管理台后打开朋友圈页时会自动建库、补齐朋友圈用到的表，不用手动初始化；之后每次启动管理台，第一次打开朋友圈页时再核对一次（已齐全就不动）。
- 关掉 `moments` 后仍然可以正常私聊；关掉 `life` 后很少自己发圈，但回评论、看你的朋友圈照常。

### 9.2 画风

`/styles` 是可选页。没有配置令牌时，生图功能不可用，文字聊天不受影响。

NovelAI 令牌只通过脚本写入，不从网页接收、不打印：

```bash
printf '%s\n' "$NOVELAI_TOKEN" | python3 scripts/set_novelai_key.py
python3 scripts/set_novelai_key.py --check   # 只输出 set: true|false
```

落点：`$NOVELAI_SKILL_ROOT/.env.local`（默认为仓库内的 `skills/novelai-skill/.env.local`），权限 0600，已在 `.gitignore`。不要把令牌贴进 README、issue、日志或 `configs/`。

画风页保存的画风写在 `skills/novelai-skill/assets/styles.local.json`（不进 git）；仓库里的 `assets/styles.json` 是出厂默认，只读。本地文件存在时整份遮住出厂文件，之后上游在出厂文件里新增的内置画风在画风页看不到；想要时把本地文件改名备份，画风页会重新显示出厂内容，再把自己的预设重新存一遍。本地或出厂文件读不出、格式不对时，画风页报 500、不写盘，出图脚本本次不套画风并在 stderr 记一行，修好或移走该文件即可。

令牌与本地画风都在仓库目录里：重新克隆仓库会丢，需要时先拷出来；打包分享仓库时排除这两个文件。不要对仓库运行 `git clean -x`，它会删掉所有被忽略的文件，包括令牌与本地画风。

生图技能的位置由两个变量决定：`CLAUDEBOT_SKILLS_ROOT`（bot 技能里引用的技能根，默认仓库 `skills/`）与 `NOVELAI_SKILL_ROOT`（dispatcher、画风页、令牌脚本用的生图技能目录，默认仓库 `skills/novelai-skill`）。要把技能放到别处时两个一起改，并保持 `$NOVELAI_SKILL_ROOT` 等于 `$CLAUDEBOT_SKILLS_ROOT/novelai-skill`，否则 bot 读的规则与实际跑的脚本不同源。技能里的出图命令写的是 `$CLAUDEBOTLIFE_REPO/skills/novelai-skill/...`，这个变量由 dispatcher 传给 bot；不经 dispatcher 手动起的会话不在支持范围。

同时使用 dsh 底层时，把 dsh 配置里的 `image_skill_dir` 指到本仓的 `skills/novelai-skill`，或者让两边的 `NOVELAI_SKILL_ROOT` 指向同一个目录。本地画风文件 `styles.local.json` 只有本仓这份出图脚本会读，dsh 仓自带的旧脚本不认它。

bot 的 worker 不加载用户级设置，生图技能经共享目录 `~/.claude/worker-shared/` 挂给 bot（见 5.1），照常可用。

### 9.3 ComfyUI（可选）

生图引擎按场景分开切，在 `configs/_global.yml` 的 `moments.image_generation` 下：

- `provider_moment`：朋友圈配图用哪个（`novelai` 或 `comfyui`）；
- `provider_telegram`：聊天里发图用哪个（`novelai` 或 `comfyui`）。

朋友圈配图先读 `provider_moment`，没写时才回退旧的 `provider`；样例配置里两个键都已写好，所以只改 `provider` 不会生效，要改这两个键。改成 `comfyui` 时同一节下的 `comfyui` 要填本机 `url`、workflow 路径和输出目录。可以直接编辑文件，也可以在管理台「系统参数」页（`/params`）用原文编辑改这两个键。默认仍可用 NovelAI；两者都只是生图后端，不影响文字聊天。

---

## 10. 聚会模式、摄像视角与漫画模式

- **聚会模式（party）**：按群开启，群级共享，最长 6 小时；可带 `exclude`（不参与的 bot）和 `note`（场景说明）。入口有三处：bot 工具、群聊导演、管理台群聊页。关闭词包括“聚会结束”“结束聚会”“散了”等。
- **摄像视角（photo）**：按 bot + 会话开启。消息里出现“拍照 / 摄像 / 摄影”“每轮拍照”“摄像机视角拍照”等会开启；每次图片投递算一轮，每轮出三张（旁观摄影机视角、user 的第一视角、bot 自己的第一视角，只对 NovelAI 引擎生效）；最长 24 小时。退出词包括“停 / 停下 / 别拍了 / 正常拍照”等。
- **漫画模式（comic）**：按 bot + 会话开启，与摄像视角互斥（开一个会关掉另一个）。整条消息只发（漫画）（分镜）（四格）（漫画模式）之一（全角或半角括号）时开启；每次投递算一轮，每轮出三页漫画，第一页第三人称、第二页 user 的第一视角、第三页 bot 自己的第一视角，user 不在场时只出第一页和第三页；最长 24 小时。退出词：停、不画了、结束漫画、退出漫画、正常聊（“停”同时退出摄像视角）。需要开启 image 功能，按 novelai-skill 的「漫画写法」出图；只对 NovelAI 引擎生效，引擎是 comfyui 时本轮按普通出图。本模式由本仓库的 dispatcher 实现，只对 Claude 底层 bot 生效。
- 三者都是本地状态文件，不写数据库：`.party-mode/`、`.photo-mode/`、`.comic-mode/`。损坏、时钟回拨或过期按关闭处理。
- 模板更新后，已建 bot 的 image 技能要刷新一次才生效：`python3 -m skill_gen --all --mode refresh --names image --apply`（只重写模板部分，形象段原样保留）。

---

## 11. NSFW 说明

本仓库**没有 NSFW 开关，也没有成人人设模板**。

- 角色是否涉及成人内容、边界在哪，由你自己写的人设决定；
- 不提供现成成人模板，也不在代码里按测试输入或环境识别“特殊模式”；
- 请自行确认内容合法、符合 Telegram 与模型供应商的使用条款。由此产生的账号或合规风险由使用者承担。

---

## 12. 常用命令

```bash
bash restart-bots.sh                  # 重启全部 bot（读 configs/*.yml）
bash stop-bots.sh                     # 停止全部 bot
bash scripts/watch-bot.sh mybot       # 跟踪某个 bot 的实时对话日志
python3 -m bots_registry --format=sh  # 查看注册表：id / 端口 / namespace
python3 -m bot_features --show mybot  # 查看八项开关
python3 scripts/install_compact_hook.py ~/.claude/channels/mybot  # 给更早建的 bot 补齐四条压缩与清空补回钩子（可重复跑）
python3 scripts/install_compact_hook.py ~/.claude/channels/mybot --recall  # 同上，并布防一次性找回（下一次恢复会话补回更早丢掉的私聊）
python3 platform_services.py status provider-web --repo "$PWD"
python3 platform_services.py unregister autostart
```

Telegram 里的 `/stopbot <bot编号>`、`/startbot <bot编号>` 只在私聊里、由 `allowFrom` 名单内的人发出时执行；群里或名单外的人发的不执行。公开版这两个命令不执行启停，只回一句提示，请到 8767 管理台操作。可选的 bot 名单按 `configs/*.yml` 的文件名现读（`_` 开头的文件不算），新建 bot 后不用重启就能认；编号不分大小写；只看消息第一行。环境变量 `DISPATCHER_CTL_BOTS`（逗号分隔）设了合法名字时以它为准。

---

## 13. 常见错误

| 现象 | 原因 / 处理 |
|---|---|
| 打开 8767 连接被拒 | 管理台没启动。跑 `MOMENTS_WEB_MODE=provider python3 -m moments.web`，或注册并启动 `provider-web` |
| 登录页提示“面板未配置口令” | 先跑 `python3 -m moments.panel_auth --set-password` |
| 登录一直 401 / 429 | 口令错，或连续失败触发限速；等几分钟再试 |
| bot 不回消息 | 检查 token 是否写进 `<channels>/<bot>/.env`、`allowFrom` 是否有你的数字 user_id、`bash restart-bots.sh` 是否成功、日志有没有 409（同一 token 被两个进程长轮询） |
| `local_conflict` | `<channels>/<bot>/.claude/settings.local.json` 里有 provider 键；手工删掉 `ANTHROPIC_*` 后重试 |
| dsh 页面 502 / 503 | dsh 没启动、地址不是回环、或 `adapter.token` 不存在/无权限 |
| 操作返回 409 busy | 同一 bot 有生命周期任务在跑；等任务结束后重试 |
| 8767 / 8770 / 17801 起端口占用 | 先停旧进程；`platform_services.py status` 查服务状态 |
| Windows 提示禁止运行脚本 | 命令前加 `-ExecutionPolicy Bypass` |
| 路径含中文/空格导致 worker 起不来 | 把仓库移到纯英文、无空格路径；Windows 下不要用 `~` |
| 生图报缺令牌 | 跑 `scripts/set_novelai_key.py`，或改用 ComfyUI |
| 新 bot 加完没起来 | `restart-bots.sh` 读的是 `configs/*.yml`；确认 `enabled` 不是 `false`，并重新跑一次 |
| 卡片显示「主程序没响应」 | 先看 `~/.claude-tgbot/logs/<bot>-dispatcher.log`，再点卡片上的「重启」；误报时见 §5 的关闭开关 |

### 13.1 Telegram 线路断开时

dispatcher 会判断到 Telegram 的线路是否已知不通（代理挂掉、网络断开等）。

- **怎么判不通**：只有一次 `getMe` 探测以网络层失败结束才判为不通；任何请求拿到 Telegram 回应即恢复。连接被拒这类快速失败通常在 10 秒到 2 分钟内判出；线路黑洞（连得上但一直不回包）时请求要等到超时才结束，可能要 9 分钟左右。经 HTTP 代理时，"连不上"指连不上代理。
- **启动时**：dispatcher 先做一次 `getMe` 探测，判为通之后才开始收消息；断线中启动时 HTTP 接口照常工作，每 10 秒探一次，线路恢复后约 10–20 秒内开始收消息。
- **不通期间**：文字、图片、文件、语音都不发出请求，`/send` 回包逐段记 `reason: "link_down"`；主动开口跳过且不扣冷静期；到点的约定顺延，恢复后照常触发。断线刚开始那段时间里发出的段可能状态不明，不会自动补发。
- **恢复后补发**：只针对私聊、只针对确定没有发出的段。线路连续通满 120 秒后，dispatcher 向该私聊的 inbox 投一条以 `[resend-check]` 开头的系统提醒，由 bot 结合当前对话判断是否用自己的话重新说；已经说过或不合时宜的可以不发。每批最多 3 轮，12 小时作废，`/clear` 立即作废；状态不明的段不补。补发提醒到达时 bot 按一条私聊消息处理，被晾档案会被这条提醒取走（与 `[hang-check]`、`[promise-due]` 相同）。worker 的回复工具结果里会多一行 `resend_scheduled:`，提示这几段已登记补发、不要现场重发。
- **补发记录**：存在 bot 频道目录的 `.resend/` 下，含私聊原文（文字只存前 500 字）；状态不明的段只记内容摘要（SHA-256 前 16 位十六进制，不加盐），不存原文，线路正常时偶发的 5xx 也会留下这类摘要文件。dispatcher 运行时 12 小时内清掉，单只停用补发或关掉线路判断时照样清理；dispatcher 停着期间文件保留。macOS/Linux 上目录权限 0700、文件 0600。
- **单只停用补发**：建空文件 `~/.claude/dispatcher/.disabled/resend-<bot>`（设置了 `DISABLED_DIR` 时为 `$DISABLED_DIR/resend-<bot>`），立即生效，不用重启；删掉即恢复。
- **关掉整套线路判断**：在该 bot 的 `access.json` 写 `"linkGateEnabled": false`（必须是 JSON 布尔值，写成字符串 `"false"` 不算关），重启 dispatcher 生效。关掉后启动探测、发前拦截、线路状态文件、补发一并关闭，行为与没有本功能时相同，只保留旧补发记录的过期清理。
- **线路状态文件**：不通时 dispatcher 写 `<LINK_STATE_DIR>/<bot>`（只含两个时间戳），恢复时删除；`scripts/self_initiate.py` 读同一位置。`LINK_STATE_DIR` 缺省为 `~/.claude/dispatcher/.link-state`，两侧都认这个环境变量。
- **日志**（stderr，前缀 `dispatcher[<bot>]: `，不含正文、路径和令牌）：`link_down since=<秒>`、`link_up`、`link_probe_failed`、`link_state_tick_failed`；`resend_recorded chat= added= pending=`、`resend_sent_match`、`resend_unknown_key`、`resend_skip reason=disabled|cooldown|exhausted|bad_chat`、`resend_inject chat= round=/3 parts= chars= age_s=`、`resend_taken`、`resend_done`、`resend_give_up`、`resend_void reason=session|expired`、`resend_inject_failed reason=`、`resend_record_failed`、`resend_tick_failed`、`resend_epoch_failed`；约定侧 `PAUSED gate=link_down`；主动开口 `skip: reason=link_down`。
- **Windows**：代码路径已覆盖，未在真机验证。Windows 上 0600/0700 不生效，补发记录的隐私依赖用户目录的默认权限；频道目录配到用户目录之外时由所在目录的权限决定。Bun 与 Python 在 Windows 上都按 `USERPROFILE` 取家目录，如两侧落点不一致，可用 `LINK_STATE_DIR` 显式指定同一目录。

---

## 14. 安全说明

- 8767 默认只监听 `127.0.0.1`，非回环地址直接拒绝启动。
- 口令只存哈希；会话 cookie 名 `cb_provider`，可在页面退出或 `POST /api/panel/logout_all` 全部撤销。
- 密钥文件：`<channels>/<bot>/.env`、`configs/providers.json`、`~/.claude/secrets/moments-panel*.env`、仓库内 `skills/novelai-skill/.env.local`，均按 0600 写入，且已在 `.gitignore`。
- worker 隔离写在 bot 目录下的 `.worker-settings.json`（0600）只含隔离设置、透传的模型与思考设置和禁止规则，不含 env 与任何密钥；全局 `settings.json` 的 env 段（可能含供应商令牌）只进 worker 与摘要子进程的环境，不进日志、命令行和文件。
- dsh 令牌只读，只进 `Authorization` 头；不进日志、异常文本或页面。

- 日志与页面响应会对 token / key 做打码；但**不要主动把日志原文发到公开渠道**。
- 不要把 8767 直接挂公网。必须远程访问时，用 SSH 隧道或带鉴权的反向代理，并确认 dsh 转发路径不会绕过登录门。
- `.api-token` 是 dispatcher 启动时生成的 32 字节随机口令，只经 `X-Api-Token` / Bearer 使用，不提交。

管理台对已迁出（`moved_to` 是另一底层名）或正在切换（`pending`）的行只读：详情区顶部给出提示，写按钮隐藏、输入不可编辑。这是界面层限制，服务端不会拒绝这些行的内容写请求（端口在本机、单用户面板）；修改请到目标底层那一行操作。
- `reply` 的 `files` 有出口白名单：只允许生图输出目录、表情库、`<channels>/<bot>/inbox`、`<channels>/<bot>/media` 和 `MOMENTS_MEDIA_ROOT` 内的真实文件；`..`、软链、`.env`、`configs/`、`secrets/`、`providers.json` 一律丢弃（日志只记 `file_dropped` 原因码，不记路径）。
- voice-bridge 默认 fail-closed：没有令牌时除 `/health` 外全部 401。`install.sh` 会在 `~/.claude/secrets/voice-bridge.token` 生成共享令牌（0600），dispatcher、voicecall、moments 从 `VOICE_BRIDGE_TOKEN_FILE` 读取并带 Bearer；只有显式 `VOICE_BRIDGE_ALLOW_INSECURE=1` 才允许无鉴权。
- **群聊默认不放行陌生人（重要）**：群策略 `allowFrom` 为空时回退到私聊 owner 名单，owner 名单也为空则拒绝。群成员的发言会驱动一个拥有本机工具权限的 agent；**只把 bot 拉进你信任的群**。
- 本程序没有“测试环境识别”或按特定输入写特例的逻辑；验收测试使用临时 HOME 和假服务。

---

## 15. 停用、卸载与计划任务

**停用 bot 不等于卸载计划任务。** 在管理台把 bot 设为 `enabled: false` 后，它的 dispatcher 不再收发消息，但已经注册的自启/主动消息任务仍会按计划触发，只是启动时发现 bot 已停用而跳过。要彻底不再触发，必须显式卸载任务。

```bash
bash stop-bots.sh

python3 platform_services.py unregister autostart
python3 platform_services.py unregister provider-web
python3 platform_services.py unregister provider-proxy
python3 platform_services.py unregister jiwen-tick
python3 platform_services.py unregister memory-compactor
# 每只 bot 的主动消息任务：
python3 platform_services.py unregister self-initiate-mybot
```

任务名在各平台分别是：

- macOS：`com.example.claudebotlife-self-initiate-<bot>`。也可以手动卸载：
  ```bash
  launchctl bootout "gui/$(id -u)/com.example.claudebotlife-self-initiate-<bot>"
  ```
- Windows：`claude-tgbot-self-initiate-<bot>`。也可以手动卸载：
  ```powershell
  Unregister-ScheduledTask -TaskName "claude-tgbot-self-initiate-<bot>" -Confirm:$false
  ```
- Linux：`claudebotlife-self-initiate-<bot>.service`，用 `systemctl --user disable --now` 卸载。

Windows 全量卸载：

```powershell
powershell -ExecutionPolicy Bypass -File windows\unregister-tasks.ps1
```

然后按需删除（**会丢数据，先备份**）：

- 仓库目录（只放代码，运行数据默认在 `~/.claude-tgbot/state.db`）；
- `~/.claude/channels/<bot>/`（对话记忆、人设、关系状态）；
- `configs/providers.json`、`~/.claude/secrets/moments-panel*`、`~/.claude-tgbot/`（含状态库 `state.db`）；
- 旧服务若仍存在，用 `platform_services.py status` 逐个确认后卸载。

---

## 16. 平台验证程度

| 平台 | 验证程度 | 说明 |
|---|---|---|
| macOS | 实跑验证 | 安装、8767、新建 bot、供应商、功能开关、party/photo、双门禁测试 |
| Linux | 静态检查 | 脚本与路径按 POSIX 检查；未在真实发行版上完整跑通 |
| Windows | VM 先验 + 真机复验清单 | 已做路径/编码/计划任务三项先验；管理台全流程、语音、聚会/摄像/漫画、长稳运行仍需真机复验 |

Telegram 线路断开处理（第 13.1 节）在 macOS 上用本机假 Telegram 跑过验收测试，Windows 上未真机验证。

回复途中连发的合并、新的合并缺省值（第 5 节）和 `/stopbot`、`/startbot` 按配置目录派生名单（第 12 节）在 macOS 上跑过测试，Windows 上未真机验证。

随包表情包安装（第 8.1 节）在 macOS 上于临时家目录跑过测试，Windows 上未真机验证。

### 16.1 Windows 真机验证清单

在 Windows 10/11 上按 §3 装好后逐条做，每条全部满足才算通过：

1. **表情包首次安装**：确认 `%USERPROFILE%\.claude\channels\_shared\stickers.json` 不存在，运行 `powershell -ExecutionPolicy Bypass -File windows\register-tasks.ps1`。看：输出「已安装随包表情包 84 张」；`%USERPROFILE%\resource\stickers\sfw\` 下有 84 个文件；`stickers.json` 能用记事本正常打开，中文 label 不乱码，`path` 是 `C:\...` 形式的绝对路径且文件存在。
2. **表情包已有清单不覆盖**：记下 `stickers.json` 的修改时间，再跑一次 `python scripts\install_stickers.py`。看：输出「表情包清单已存在，跳过」，退出码 0；`stickers.json` 与 `sfw\` 下文件的修改时间都不变。
3. **表情包能发出**：给一只开着「表情包」功能的 bot 发一句带强烈情绪的话，等它发表情包。看：Telegram 收到图片，dispatcher 日志里没有 `file_dropped`。关掉该 bot 的「表情包」后再试，看：不发图，日志有 `sticker_feature_off`。
4. **`/stopbot` 名单派生**：在私聊里由 `allowFrom` 内的账号发 `/stopbot <该 bot 编号>`。看：回执是「公开版请在 8767 管理台……这只 bot」的提示，不是「尚未配置可管理的 bot」；发 `/stopbot 不存在的名字` 时，用法提示里的可选名单正好是 `configs\` 下不以 `_` 开头的 `.yml` 文件名。
5. **新建 bot 缺省值**：在管理台新建一只 bot，打开它的 `access.json`。看：含 `splitOnParagraph: true`、`paragraphDelay: 1200`、`burstWindowMs: 8000`、`burstMaxMs: 0`。
6. **回复途中连发合并**：在 bot 回复途中连发两条文字（间隔超过 8 秒）。看：两条在本轮回完、静默满 8 秒后合成一条被回复，只收到一次针对两条合并内容的回复。
7. **启停脚本按注册表派生名单**：`configs\` 下放两只 bot，跑 `windows\start-bots.ps1`，再跑 `windows\restart-bots.ps1 -Only <其中一只>`。看：两只都起来；单只重启只重启这一只，另一只的进程号不变；对不在注册表里的编号退出码为 2。

未验证项会如实写在这里，不把“能启动”说成“全功能已验证”。

---

## 17. 目录速览

```text
adapters/        两套底层适配器（claude / dsh）
channels/        空人设模板（_persona_template）
configs/         示例配置；真实 _global.yml 与 providers.json 不进仓
dispatcher/      Telegram 调度器（TypeScript / Bun）
jiwen/           情绪与关系数值
moments/         8767 管理台
scripts/         安装辅助、key 写入、脱敏扫描、门禁
tests/           单元与验收测试（夹具均为假值）
windows/         Windows 启动/注册/卸载脚本
voicecall/       可选电话模块
voice-bridge/    可选语音桥
```

---

## 18. License

MIT，见 [LICENSE](LICENSE)。Copyright (c) 2026 euphoriaaaaaa1。
