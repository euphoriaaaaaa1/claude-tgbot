# -*- coding: utf-8 -*-
"""pub-moment-parse 验收：半截 JSON（接口文件「12-05 补充」第 15、16 条，一条对应一条）。

只依据 .devflow/pub-moment-parse-接口.md 写，不读实现代码。
允许替换的只有三处：moments.post.call_aux、moments.post.should_post_moment、moments.post.quota.record_call；
状态库用 db.DB_PATH 指向 tmp_path 下新文件再 db.init()。其余一律走真实代码。
本文件自带夹具，不依赖 conftest，也不 import test_pmp_parse。
"""
import sys
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace

import pytest

REPO = Path(__file__).resolve().parents[3]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

PROXY_VARS = ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy")
GOOD_JSON = '{"text": "下午去公园散步了", "visibility": "public"}'
TRUNCATED_JSON = '{"text": "今天风很大，路过那家'
HALF_FAKE_JSON = "我写了一条：{text: 今天很想你"


@pytest.fixture(autouse=True)
def _isolated_env(tmp_path, monkeypatch):
    for k in PROXY_VARS:
        monkeypatch.delenv(k, raising=False)
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))


@pytest.fixture
def post_env(tmp_path, monkeypatch):
    """E2 用：临时状态库 + 三处允许替换的边界。"""
    import db
    import moments.post as post

    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "state.db"))
    db.init()
    monkeypatch.setattr(post, "should_post_moment", lambda *a, **k: (True, "hobby", "test"))
    monkeypatch.setattr(post.quota, "record_call", lambda *a, **k: None)
    calls = []
    replies = []

    def fake_call_aux(prompt, timeout=None, model=None):
        calls.append(prompt)
        idx = min(len(calls) - 1, len(replies) - 1)
        return replies[idx]

    monkeypatch.setattr(post, "call_aux", fake_call_aux)

    def run(*outputs):
        replies[:] = list(outputs)
        return post.maybe_post_moment(
            "b", {"persona_summary": "P"}, datetime(2026, 11, 30, 15, 0),
            SimpleNamespace(recurring=None, sporadic=None, hobby=None), None, None, 0.5, {}, None,
            {"moments": {"enabled": True}})

    def count():
        return len(db.list_moments(bot_id="b", limit=50))

    def texts():
        return [m["text"] for m in db.list_moments(bot_id="b", limit=50)]

    return SimpleNamespace(run=run, count=count, texts=texts, calls=calls)


def test_15_只有左花括号的半截输入_解析不抛异常且返回空正文并留一行失败日志(capsys):
    from moments.post import _parse_moment_output

    result = _parse_moment_output(HALF_FAKE_JSON)
    err = capsys.readouterr().err
    assert result == ("", "public")
    marked = [ln for ln in err.splitlines() if "moment_parse_failed" in ln]
    assert len(marked) == 1, err


def test_16_首次回被截断JSON_重生成一次后入库且恰好调用2次(post_env):
    before = post_env.count()
    result = post_env.run(TRUNCATED_JSON, GOOD_JSON)
    assert isinstance(result, int) and not isinstance(result, bool)
    assert post_env.count() == before + 1
    assert post_env.texts() == ["下午去公园散步了"]
    assert len(post_env.calls) == 2
