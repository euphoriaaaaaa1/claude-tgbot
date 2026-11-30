"""朋友圈模型内置「Claude 订阅（本机登录账号）」选项。

对应私有版 3371baeb 的验收用例：公开版没有 aux 面板验收目录，这里用单测覆盖同一行为，
外加 call_aux 的分流与精简环境补 USER。全部不碰真实配置、不起子进程。
"""
import os
import sys
from pathlib import Path

import pytest
from flask import Flask

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import claude_cli  # noqa: E402
from moments import provider_routes as pr  # noqa: E402

PROVIDERS = {"providers": [
    {"id": "p1", "name": "供应商一", "models": [{"id": "m1"}]},
    {"id": "p2", "name": "供应商二", "models": [{"id": "m2"}]},
]}


@pytest.fixture
def aux(monkeypatch):
    state = {"aux": ("", "")}
    monkeypatch.setattr(pr.pc, "load_providers", lambda: PROVIDERS)
    monkeypatch.setattr(pr.pc, "read_aux_llm", lambda: state["aux"])

    def _set(pid, model):
        state["aux"] = (pid, model)
    monkeypatch.setattr(pr.pc, "set_global_aux_llm", _set)
    return state


def _get(app):
    with app.test_request_context("/api/aux-llm"):
        return pr.api_aux_llm_get().get_json()


def _post(app, body):
    with app.test_request_context("/api/aux-llm", method="POST", json=body):
        r = pr.api_aux_llm_set()
    if isinstance(r, tuple):
        return r[1], r[0].get_json()
    return 200, r.get_json()


def test_get_供应商列表首项为内置Claude订阅_其后是providers里的供应商(aux):
    body = _get(Flask(__name__))
    assert body["provider_id"] == "" and body["model"] == ""
    assert [p["id"] for p in body["providers"]] == ["claude-subscription", "p1", "p2"]
    assert body["providers"][0]["name"] == "Claude 订阅（本机登录账号）"
    assert body["subscription_id"] == "claude-subscription"
    assert body["subscription_models"] == list(claude_cli.CLAUDE_SUB_MODELS)
    for item in body["providers"]:
        assert "api_key" not in item


def test_post_claude订阅_合法模型保存_非法模型400(aux):
    app = Flask(__name__)
    code, _ = _post(app, {"provider_id": "claude-subscription", "model": "opus"})
    assert code == 200
    body = _get(app)
    assert (body["provider_id"], body["model"]) == ("claude-subscription", "opus")
    assert "opus" in body["models"]
    code, err = _post(app, {"provider_id": "claude-subscription", "model": "不存在的模型"})
    assert code == 400 and err["ok"] is False
    assert aux["aux"] == ("claude-subscription", "opus")


def test_post_普通供应商行为不变(aux):
    app = Flask(__name__)
    assert _post(app, {"provider_id": "p1", "model": "m1"})[0] == 200
    assert _post(app, {"provider_id": "p1", "model": "opus"})[0] == 400
    assert _post(app, {"provider_id": "nope", "model": "m1"})[0] == 404


def _global(monkeypatch, blk):
    import config_loader
    monkeypatch.setattr(config_loader, "load_global", lambda: {"aux_llm": blk})


def test_call_aux_选中订阅时走本机命令行_不走直连(monkeypatch):
    _global(monkeypatch, {"provider_id": "claude-subscription", "model": "sonnet"})
    seen = {}

    def fake_cli(prompt, timeout=60, cwd=None, model=None):
        seen.update(prompt=prompt, timeout=timeout, model=model)
        return "正文"
    monkeypatch.setattr(claude_cli, "_call_claude_cli", fake_cli)
    monkeypatch.setattr(claude_cli, "_direct_call", lambda *a, **k: pytest.fail("不应直连"))
    monkeypatch.setattr(claude_cli, "_fallback", lambda *a, **k: pytest.fail("不应回退"))
    assert claude_cli.call_aux("写一条", timeout=30) == "正文"
    assert seen == {"prompt": "写一条", "timeout": 90, "model": "sonnet"}


def test_call_aux_订阅配了不认识的模型_按model_missing回退(monkeypatch):
    _global(monkeypatch, {"provider_id": "claude-subscription", "model": "gpt-x"})
    assert claude_cli._aux_target() == (None, "model_missing")
    monkeypatch.setattr(claude_cli, "_fallback", lambda prompt, timeout, json_mode, model: "回退")
    assert claude_cli.call_aux("写一条") == "回退"


@pytest.mark.skipif(sys.platform == "win32", reason="Windows 无 pwd 模块，不补 USER")
def test_build_env_精简环境缺USER时补上(monkeypatch):
    monkeypatch.delenv("USER", raising=False)
    monkeypatch.delenv("LOGNAME", raising=False)
    env = claude_cli._build_env()
    import pwd
    name = pwd.getpwuid(os.getuid()).pw_name
    assert env["USER"] == name and env["LOGNAME"] == name
