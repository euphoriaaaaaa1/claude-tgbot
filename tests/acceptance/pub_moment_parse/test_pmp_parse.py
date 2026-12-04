# -*- coding: utf-8 -*-
"""pub-moment-parse 验收：朋友圈模型输出解析（接口文件行为清单 1-14，一条对应一条）。

只依据 .devflow/pub-moment-parse-接口.md 写，不读实现代码。
允许替换的只有三处：moments.post.call_aux、moments.post.should_post_moment、moments.post.quota.record_call；
状态库用 db.DB_PATH 指向 tmp_path 下新文件再 db.init()。其余一律走真实代码。
"""
import re
import sys
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace

import pytest

REPO = Path(__file__).resolve().parents[3]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

FENCE = "`" * 3
REFUSAL = "抱歉，这条我暂时不太想发，我们改天再聊好吗。"
REFUSAL_FRAGMENTS = ("暂时不太想发", "改天再聊")
PROXY_VARS = ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy")
GOOD_JSON = '{"text": "下午去公园散步了", "visibility": "public"}'


@pytest.fixture(autouse=True)
def _isolated_env(tmp_path, monkeypatch):
    for k in PROXY_VARS:
        monkeypatch.delenv(k, raising=False)
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))


def _parse(raw):
    from moments.post import _parse_moment_output
    return _parse_moment_output(raw)


@pytest.fixture
def post_env(tmp_path, monkeypatch):
    """E2 用：临时状态库 + 三处允许替换的边界。返回 SimpleNamespace(run, count, calls)。"""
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


# ---------- E1 解析函数 ----------

def test_1_标准JSON_返回正文与private():
    assert _parse('{"text": "今天去了那家咖啡馆", "visibility": "private"}') == ("今天去了那家咖啡馆", "private")


def test_2_代码块包裹的JSON_返回正文与public():
    raw = FENCE + 'json\n{"text": "云很好看", "visibility": "public"}\n' + FENCE
    assert _parse(raw) == ("云很好看", "public")


def test_3_text含未转义双引号_正文保留引号():
    assert _parse('{"text": "他说"好"了", "visibility": "public"}') == ('他说"好"了', "public")


def test_4_纯拒绝语_正文为空且可见性public():
    assert _parse(REFUSAL) == ("", "public")


def test_5_字段名不带引号的假JSON_正文为空():
    text, _vis = _parse("我写了一条：{text: 今天很想你, visibility: public}")
    assert text == ""


def test_6_代码块包裹的散文_正文为空():
    raw = FENCE + "\n今天风很大，路过那家店的时候突然想起你。\n" + FENCE
    text, _vis = _parse(raw)
    assert text == ""


def test_7_解析失败但带引号可见性_保留private():
    assert _parse('{"visibility": "private", 正文丢了}') == ("", "private")


def test_8_解析失败日志_一行且含长度与摘要且不含原文(capsys):
    _parse(REFUSAL)
    err = capsys.readouterr().err
    marked = [ln for ln in err.splitlines() if "moment_parse_failed" in ln]
    assert len(marked) == 1, err
    assert re.search(r"len=\d+", marked[0]), marked[0]
    assert re.search(r"sha=[0-9a-f]{8}(?![0-9a-f])", marked[0]), marked[0]
    for frag in REFUSAL_FRAGMENTS:
        assert frag not in err


def test_9_空串_返回空正文与public且不抛异常():
    assert _parse("") == ("", "public")


def test_10_标准JSON解析成功_stderr无失败日志(capsys):
    _parse('{"text": "今天去了那家咖啡馆", "visibility": "private"}')
    assert "moment_parse_failed" not in capsys.readouterr().err


# ---------- E2 发圈入口 ----------

def test_11_两次都回拒绝语_不发不入库且恰好调用2次(post_env, capsys):
    before = post_env.count()
    result = post_env.run(REFUSAL, REFUSAL)
    err = capsys.readouterr().err
    assert result is None
    assert post_env.count() == before
    assert len(post_env.calls) == 2
    assert "moment_parse_failed" in err


def test_12_首次拒绝语_重试得到合法JSON后入库(post_env):
    before = post_env.count()
    result = post_env.run(REFUSAL, GOOD_JSON)
    assert isinstance(result, int) and not isinstance(result, bool)
    assert post_env.count() == before + 1
    assert post_env.texts() == ["下午去公园散步了"]
    for t in post_env.texts():
        for frag in REFUSAL_FRAGMENTS:
            assert frag not in t
    assert len(post_env.calls) == 2


def test_13_合法JSON_发出且只调用1次(post_env):
    before = post_env.count()
    result = post_env.run(GOOD_JSON)
    assert isinstance(result, int) and not isinstance(result, bool)
    assert post_env.count() == before + 1
    assert post_env.texts() == ["下午去公园散步了"]
    assert len(post_env.calls) == 1


def test_14_明确空正文_返回None不入库且不重试(post_env):
    before = post_env.count()
    result = post_env.run('{"text": "", "visibility": "public"}')
    assert result is None
    assert post_env.count() == before
    assert len(post_env.calls) == 1
