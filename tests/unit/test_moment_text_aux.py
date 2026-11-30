"""朋友圈文案走 call_aux + 解析为空重生成一次（对应私有版 17e1ac4e、fb07e1ac）。

不碰真实模型与配额库：调用函数与 quota.record_call 一律替换。
"""
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import claude_cli  # noqa: E402
from moments import post  # noqa: E402

OK = '{"text": "今天的云好看", "visibility": "public"}'
EXPLICIT_EMPTY = '{"text": "", "visibility": "public"}'


@pytest.fixture(autouse=True)
def _no_quota(monkeypatch):
    monkeypatch.setattr(post.quota, "record_call", lambda *a, **k: None)


def _seq(replies):
    calls = []

    def call(prompt, timeout=None, model=None):
        calls.append({"prompt": prompt, "timeout": timeout, "model": model})
        return replies[len(calls) - 1]
    return call, calls


def test_文案主路径用的是call_aux():
    assert post.call_aux is claude_cli.call_aux
    assert not hasattr(post, "call_claude")


def test_首次成功不重试_单次30秒_sonnet():
    call, calls = _seq([OK])
    assert post._gen_moment_text_with_retry("P", call, "b") == ("今天的云好看", "public")
    assert calls == [{"prompt": "P", "timeout": 30, "model": "sonnet"}]


@pytest.mark.parametrize("first", ["", "   ", None])
def test_首次回空_重生成一次(first):
    call, calls = _seq([first, OK])
    assert post._gen_moment_text_with_retry("P", call, "b") == ("今天的云好看", "public")
    assert len(calls) == 2


def test_两次都空_返回空串_不循环():
    call, calls = _seq(["", ""])
    text, _ = post._gen_moment_text_with_retry("P", call, "b")
    assert text == "" and len(calls) == 2


@pytest.mark.parametrize("raw", [EXPLICIT_EMPTY, "```json\n" + EXPLICIT_EMPTY + "\n```"])
def test_模型按约定明确输出空正文_不重试(raw):
    call, calls = _seq([raw, OK])
    text, vis = post._gen_moment_text_with_retry("P", call, "b")
    assert (text, vis) == ("", "public") and len(calls) == 1


def test_生图翻译走call_aux的json模式(monkeypatch):
    seen = {}

    def fake(prompt, timeout=60, json_mode=False, model=None):
        seen.update(prompt=prompt, timeout=timeout, json_mode=json_mode, model=model)
        return {"prompt": "x"}
    monkeypatch.setattr(claude_cli, "call_aux", fake)
    assert post._translate_via_cli("场景", timeout=45) == {"prompt": "x"}
    assert seen == {"prompt": "场景", "timeout": 45, "json_mode": True, "model": "haiku"}


def test_未配aux时call_aux与原call_claude等价(monkeypatch):
    import config_loader
    monkeypatch.setattr(config_loader, "load_global", lambda: {})
    seen = []
    monkeypatch.setattr(claude_cli, "call_claude",
                        lambda prompt, timeout=60, cwd=None, model=None: seen.append((prompt, timeout, model)) or OK)
    text, vis = post._gen_moment_text_with_retry("P", claude_cli.call_aux, "b")
    assert (text, vis) == ("今天的云好看", "public")
    assert seen == [("P", 30, "sonnet")]


def test_活动对象为None时整条发圈流程不抛错_入库recurring为None(monkeypatch):
    """遗留 2：提示词已不读 recurring.name，入库 metadata 也不能读（学期日历契约 3）。"""
    import types
    from datetime import datetime
    monkeypatch.setattr(post, "should_post_moment", lambda *a, **k: (True, "hobby", "test"))
    monkeypatch.setattr(post.db, "count_moments_today", lambda *a, **k: 0)
    monkeypatch.setattr(post.db, "list_moments", lambda *a, **k: [])
    monkeypatch.setattr(post.db, "list_active_obsessions", lambda *a, **k: [])
    saved = {}
    monkeypatch.setattr(post.db, "insert_moment",
                        lambda bot_id, ts, text, image_path, metadata, kind, visibility="public":
                        saved.update(metadata=metadata, text=text) or 7)
    monkeypatch.setattr(post, "call_aux", lambda prompt, timeout=None, model=None: OK)
    sit = types.SimpleNamespace(recurring=None, sporadic=None, hobby=None)
    mid = post.maybe_post_moment("b", {"persona_summary": "P"}, datetime(2026, 11, 30, 15, 0), sit,
                                 None, None, 0.5, {}, None, {"moments": {"enabled": True}})
    assert mid == 7
    assert saved["text"] == "今天的云好看" and saved["metadata"]["recurring"] is None
