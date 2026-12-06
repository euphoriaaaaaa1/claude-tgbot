# -*- coding: utf-8 -*-
"""pub-rel-init 验收测试的共用夹具与桩（不含用例）。

只依据 pub-rel-init-接口.md 的对外约定。所有用例只用临时目录与回环桩：
HOME、频道根、configs、任务记录目录都指到 tmp_path；不联网；不连本机任何已在监听的端口。
假令牌一律拼接写成，源码里不出现完整的令牌形状。
"""
import importlib.util
import json
import os
import socket
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace

import pytest

REPO = Path(__file__).resolve().parents[3]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

import adapters.claude_create as claude_create  # noqa: E402
import bots_registry  # noqa: E402
from adapters import base, lifecycle_flow, ops, registry  # noqa: E402
from adapters.claude_local import ClaudeLocalAdapter  # noqa: E402
from adapters.dsh_http import DshHttpAdapter  # noqa: E402
from moments import panel_auth, web  # noqa: E402

PASSWORD = "test-panel-pw-12345"
TOKEN = "123456789:" + "A" * 35
ADAPTER_TOKEN = "test-adapter-token-" + "0" * 20
BOT_ID = "newbot"

# 三句文案逐字（接口文件「错误契约」）
MSG_NOT_OBJECT = "relationship 要是对象，只能有 affection、trust、desire 三个键"
MSG_EXTRA_KEY = "relationship 只能有 affection、trust、desire 三个键（精力不能填，固定 85）"
MSG_GATE = "这个底层还不收关系初始值"


def msg_bad_value(key):
    return "relationship.%s 必须是 0-100 的整数" % key


# ── 假适配器（载入现有流程测试里的 FakeAdapter，模块名唯一，避免与 pytest 收集的同名模块冲突） ──

def _load_flow_fakes():
    path = REPO / "tests" / "unit" / "test_adapters_lifecycle_flow.py"
    spec = importlib.util.spec_from_file_location("pri_flow_fakes", str(path))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


_FLOW = _load_flow_fakes()
FakeAdapter = _FLOW.FakeAdapter
fake_bot = _FLOW.bot


# ── dsh 桩（抄自 tests/unit/test_adapters_dsh_http.py 的 MockDsh，只多了未知路径文案） ──

class MockDsh:
    """回环 mock dsh。``routes[(method, path)] -> callable(record) -> (status, payload)``。"""

    def __init__(self):
        self.routes = {}
        self.records = []
        self.expected_token = ADAPTER_TOKEN
        outer = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args):
                pass

            def _reply(self):
                length = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(length) if length else b""
                try:
                    body = json.loads(raw.decode("utf-8")) if raw else None
                except (ValueError, UnicodeDecodeError):
                    body = None
                rec = {"method": self.command, "path": self.path,
                       "headers": dict(self.headers), "body": body, "raw": raw}
                outer.records.append(rec)
                if outer.expected_token is not None and \
                        self.headers.get("Authorization") != "Bearer " + outer.expected_token:
                    return self._send(401, {"ok": False, "code": "unauthorized", "message": "bad token"})
                route = outer.routes.get((self.command, self.path.split("?", 1)[0]))
                if route is None:
                    return self._send(404, {"ok": False, "code": "unknown", "message": "无此路径"})
                status, payload = route(rec)
                return self._send(status, payload)

            def _send(self, status, payload):
                raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                try:
                    self.send_response(status)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(raw)))
                    self.end_headers()
                    self.wfile.write(raw)
                except (BrokenPipeError, ConnectionResetError):
                    pass

            do_GET = do_POST = do_PUT = do_DELETE = _reply

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.server.handle_error = lambda *args: None
        self.port = self.server.server_address[1]
        self.base_url = "http://127.0.0.1:%d" % self.port
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


def make_token_file(tmp_path):
    path = Path(tmp_path) / "adapter.token"
    path.write_text(ADAPTER_TOKEN + "\n", encoding="utf-8")
    path.chmod(0o600)
    return path


def unreachable_base_url():
    """先绑一个回环端口拿到端口号，关掉后用这个端口（没人监听）。"""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()
    return "http://127.0.0.1:%d" % port


class DshStub:
    """meta 能力表可在用例里改（``stub.capabilities``），``GET /bots`` 有状态，``POST /bots`` 可改成给定应答。"""

    def __init__(self, tmp_path):
        self.mock = MockDsh()
        self.token_file = make_token_file(tmp_path)
        self.capabilities = dict(base.DSH_CAPABILITIES)
        self.bots = []
        self.post_override = None            # (status, payload)
        self.adapter = DshHttpAdapter(base_url=self.mock.base_url, token_file=str(self.token_file))
        self.mock.routes[("GET", "/adapter/v1/meta")] = self._meta
        self.mock.routes[("GET", "/adapter/v1/bots")] = lambda rec: (200, {"bots": list(self.bots)})
        self.mock.routes[("POST", "/adapter/v1/bots")] = self._post_bots

    def _meta(self, rec):
        return 200, {"backend": "dsh", "adapter": "v1", "capabilities": self.capabilities,
                     "effort_levels": ["low", "medium", "high", "xhigh", "max"]}

    def _post_bots(self, rec):
        if self.post_override is not None:
            return self.post_override
        bot_id = (rec["body"] or {}).get("bot_id")
        self.bots.append({"bot_id": bot_id, "person": bot_id, "enabled": True, "state": "running",
                          "polling": True, "username": "newbot_bot"})
        return 200, {"ok": True, "bot_id": bot_id, "person": bot_id, "username": "newbot_bot",
                     "enabled": True, "running": True, "steps": []}

    def unreachable_adapter(self):
        return DshHttpAdapter(base_url=unreachable_base_url(), token_file=str(self.token_file))

    def requests(self):
        """桩收到的 (方法, 路径) 清单。"""
        return [(r["method"], r["path"]) for r in self.mock.records]

    def posted_bodies(self):
        return [r["body"] for r in self.mock.records
                if r["method"] == "POST" and r["path"] == "/adapter/v1/bots"]


@pytest.fixture
def dsh_stub(tmp_path):
    stub = DshStub(tmp_path)
    try:
        yield stub
    finally:
        stub.mock.close()


# ── 壳环境 ────────────────────────────────────────────────────────────────────

@pytest.fixture
def shell_env(tmp_path, monkeypatch):
    """隔离环境：HOME、频道根、configs、任务记录目录都在 tmp_path 下；getMe 换成假函数并计数。"""
    home, configs, channels = tmp_path / "home", tmp_path / "configs", tmp_path / "channels"
    for p in (home, configs, channels):
        p.mkdir()
    for key, value in {"HOME": home, "USERPROFILE": home, "HUB_CONFIGS_DIR": configs,
                       "CLAUDEBOT_CONFIG_DIR": configs, "HUB_CHANNELS_DIR": channels,
                       "CLAUDEBOT_CHANNELS_ROOT": channels,
                       "CLAUDE_SETTINGS_PATH": tmp_path / "settings.json",
                       "HUB_ENV_FILE": tmp_path / "hub.env",
                       "CLAUDE_TGBOT_HOME": tmp_path / "tgbot-home"}.items():
        monkeypatch.setenv(key, str(value))
    monkeypatch.delenv("CONSOLE_DSH_ADAPTER_URL", raising=False)
    monkeypatch.delenv("CONSOLE_ADAPTER_TOKEN_FILE", raising=False)
    stub_dir = tmp_path / "fake-service-bin"
    stub_dir.mkdir()
    for name in ("launchctl", "systemctl", "schtasks"):
        script = stub_dir / name
        script.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        script.chmod(0o755)
    monkeypatch.setenv("PATH", str(stub_dir) + os.pathsep + os.environ.get("PATH", ""))
    monkeypatch.setattr(panel_auth, "SECRET_PATH", str(tmp_path / "secrets" / "panel.env"))
    monkeypatch.setattr(panel_auth, "SESSIONS_PATH", str(tmp_path / "secrets" / "sessions.json"))
    monkeypatch.setattr(bots_registry, "reload", lambda: None)
    monkeypatch.setattr(lifecycle_flow, "use_moments_purge", lambda fn: None, raising=False)
    getme_calls = []

    def fake_get_me(token, *, rate_key):
        getme_calls.append(rate_key)
        return {"username": "newbot_bot", "bot_user_id": 123456789}

    old = lifecycle_flow._telegram_get_me
    lifecycle_flow.use_telegram_get_me(fake_get_me)
    panel_auth._fail.clear()
    try:
        yield SimpleNamespace(tmp=tmp_path, home=home, configs=configs, channels=channels,
                              getme_calls=getme_calls)
    finally:
        lifecycle_flow.use_telegram_get_me(old)
        panel_auth._fail.clear()


@pytest.fixture
def client(shell_env):
    panel_auth.set_password(PASSWORD)
    web.app.config["TESTING"] = True
    c = web.app.test_client()
    r = c.post("/login", data={"password": PASSWORD, "next": "/"})
    assert r.status_code == 302
    return c


def install(monkeypatch, adapters):
    """把适配器装进注册表：enabled_backends 的顺序即字典顺序。"""
    monkeypatch.setattr(registry, "enabled_backends", lambda: list(adapters))
    monkeypatch.setattr(registry, "adapter", lambda name: adapters[name])
    monkeypatch.setattr(registry, "label", lambda name: {"claude": "Claude", "dsh": "dsh"}.get(name, name))
    return adapters


def create_body(**over):
    body = {"backend": "claude", "bot_id": BOT_ID, "telegram_token": TOKEN,
            "chat_id": "12345", "enabled": True}
    body.update(over)
    return body


def wait_terminal(op_id, timeout=30.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        op = ops.get_op(op_id)
        if op is not None and op["state"] in ("done", "failed", "needs_attention"):
            return op
        time.sleep(0.02)
    raise AssertionError("任务没有在 %.0f 秒内结束：%r" % (timeout, ops.get_op(op_id)))


def tree_snapshot(*roots):
    """目录树快照：路径 -> 文件字节（目录为 None）。目录不存在记为 None。"""
    snap = {}
    for root in roots:
        root = Path(root)
        snap[str(root)] = None
        if not root.exists():
            continue
        for p in sorted(root.rglob("*")):
            snap[str(p)] = p.read_bytes() if p.is_file() else None
    return snap


def read_text_tree(root):
    """目录下全部文件的文本拼接（找令牌用）。"""
    root = Path(root)
    if not root.exists():
        return ""
    return "\n".join(p.read_text(encoding="utf-8", errors="replace")
                     for p in sorted(root.rglob("*")) if p.is_file())


# ── claude 真适配器 + 假 dispatcher（照 pub_parity/test_create_bot_hooks.py） ──

class _DispatcherHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n:
            self.rfile.read(n)
        if self.path == "/status":
            body = {"ok": True, "bot": BOT_ID, "phase": "running", "pid": 999999, "queue_depth": 0}
        elif self.path == "/ensure_worker":
            body = {"ok": True, "running": True, "spawned": False}
        else:
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        raw = json.dumps(body).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


def make_templates(shell_env):
    (shell_env.home / ".claude.json").write_text(
        json.dumps({"projects": {str(shell_env.channels): {"hasTrustDialogAccepted": True}}}), encoding="utf-8")
    root = shell_env.configs / "templates" / "claude" / "blank"
    (root / "skills" / "voice").mkdir(parents=True)
    (root / "template.json").write_text(json.dumps({"id": "blank", "label": "空白"}), encoding="utf-8")
    (root / "CLAUDE.md").write_text("你是测试 bot。\n", encoding="utf-8")
    (root / "access.json").write_text(json.dumps({"allowFrom": []}), encoding="utf-8")
    (root / "settings.json").write_text(json.dumps({}), encoding="utf-8")
    (root / "skills" / "voice" / "SKILL.md").write_text("# 语音技能\n", encoding="utf-8")


@pytest.fixture
def claude_real(shell_env, monkeypatch):
    """真 ClaudeLocalAdapter；开机自启、占端口、拉 dispatcher 三类外部副作用换成桩，其余走真实流程。"""
    make_templates(shell_env)
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), _DispatcherHandler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    monkeypatch.setattr(claude_create, "allocate_port", lambda ctx: httpd.server_address[1])
    monkeypatch.setattr(claude_create, "_install_schedule", lambda *a, **k: "ok")
    monkeypatch.setattr(claude_create, "_uninstall_schedule", lambda *a, **k: None)
    monkeypatch.setattr(claude_create, "_ensure_dispatcher", lambda *a, **k: None)
    try:
        yield ClaudeLocalAdapter()
    finally:
        httpd.shutdown()
        httpd.server_close()


def claude_spec(**over):
    """直调 claude 适配器 create 的 spec（pub_parity 的 _spec 去掉 voice、features）。"""
    spec = {"bot_id": BOT_ID, "display_name": "新 Bot", "telegram_username": "new_bot",
            "telegram_user_id": 12345, "chat_id": "987654321", "persona_template": "blank",
            "enabled": True, "op_id": "create-test-1", "confirm_other_side_unknown": False}
    spec.update(over)
    return spec


def read_relationship(shell_env, bot_id=BOT_ID):
    path = shell_env.channels / bot_id / "relationship.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
