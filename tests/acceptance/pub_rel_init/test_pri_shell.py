# -*- coding: utf-8 -*-
"""pub-rel-init：管理台壳（Flask 测试客户端）对关系初始值的受理、校验、转发与回包。

行为编号对应 pub-rel-init-接口.md 的「行为清单」：1、3、4、5、6、9、10、11、12、13、15a、18、23。
"""
import json
import logging

import pytest

from pri_helpers import (  # noqa: F401  （夹具按名字被 pytest 取用）
    BOT_ID, MSG_EXTRA_KEY, MSG_GATE, MSG_NOT_OBJECT, TOKEN, FakeAdapter, claude_real, client,
    create_body, dsh_stub, fake_bot, install, msg_bad_value, read_relationship, read_text_tree,
    shell_env, tree_snapshot, wait_terminal,
)
from adapters import ops

CAP_KEY = "bot.create.relationship"
META_GET = ("GET", "/adapter/v1/meta")


def stage_for(trust):
    for limit, name in ((25, "陌生防备"), (45, "客气试探"), (65, "愿意多聊"), (82, "亲近暧昧")):
        if trust < limit:
            return name
    return "交心亲密"


def assert_rel(rel, affection, trust, desire):
    assert rel is not None, "没有写出 relationship.json"
    assert sorted(rel) == sorted(["affection", "trust", "desire", "energy", "stage", "prompt_snippet", "updated_ts"])
    assert (rel["affection"], rel["trust"], rel["desire"], rel["energy"]) == (affection, trust, desire, 85)
    assert rel["stage"] == stage_for(trust)
    expected_head = "【当前关系状态】好感%d/信任%d/nsfw%d/精力85，处于「%s」阶段" % (
        affection, trust, desire, stage_for(trust))
    assert rel["prompt_snippet"].startswith(expected_head), rel["prompt_snippet"]
    assert type(rel["updated_ts"]) is int


def accept_and_finish(client, body):
    """POST 新建，要求 202 且任务终态 done，返回任务。"""
    r = client.post("/api/console/bots", json=body)
    assert r.status_code == 202, r.get_json()
    op = wait_terminal(r.get_json()["op_id"])
    assert op["state"] == "done", op
    return op


def claude_body(**over):
    return create_body(persona_template="blank", **over)


# ── 行为 1：create_form 的 create_relationship ───────────────────────────────

def _caps_true(stub):
    stub.capabilities[CAP_KEY] = True


def _caps_absent(stub):
    stub.capabilities.pop(CAP_KEY, None)


def _caps_false(stub):
    stub.capabilities[CAP_KEY] = False


def _caps_string_true(stub):
    stub.capabilities[CAP_KEY] = "true"


def _caps_empty_list(stub):
    stub.capabilities = []


def _unreachable(stub):
    return stub.unreachable_adapter()


@pytest.mark.parametrize("mutate,expect_rel,expect_can_create", [
    pytest.param(_caps_true, True, None, id="dsh能力true"),
    pytest.param(_caps_absent, False, None, id="dsh能力不给"),
    pytest.param(_caps_false, False, None, id="dsh能力false"),
    pytest.param(_caps_string_true, False, None, id="dsh能力字符串true"),
    pytest.param(_caps_empty_list, False, False, id="dsh能力表是空列表"),
    pytest.param(_unreachable, False, False, id="dsh桩不可达"),
])
def test_行为01_create_form的create_relationship严格取能力表(
        client, claude_real, dsh_stub, monkeypatch, mutate, expect_rel, expect_can_create):
    dsh_adapter = mutate(dsh_stub) or dsh_stub.adapter
    install(monkeypatch, {"claude": claude_real, "dsh": dsh_adapter})
    r = client.get("/api/console/create_form")
    assert r.status_code == 200, r.get_json()
    by_name = {b.get("backend"): b for b in r.get_json()["backends"]}
    assert by_name["claude"].get("create_relationship") is True
    assert by_name["dsh"].get("create_relationship") is expect_rel
    if expect_can_create is not None:
        assert by_name["dsh"].get("can_create") is expect_can_create


# ── 行为 3、4、5、18：claude 新建写出关系文件 ────────────────────────────────

def test_行为03_壳新建claude带关系初始值_写出关系文件(client, shell_env, claude_real, monkeypatch):
    install(monkeypatch, {"claude": claude_real})
    accept_and_finish(client, claude_body(
        features=[], relationship={"affection": 60, "trust": 70, "desire": 20}))
    rel = read_relationship(shell_env)
    assert_rel(rel, 60, 70, 20)
    assert rel["stage"] == "亲近暧昧"
    assert rel["prompt_snippet"].startswith(
        "【当前关系状态】好感60/信任70/nsfw20/精力85，处于「亲近暧昧」阶段")
    assert not (shell_env.home / ".claude" / "channels" / BOT_ID).exists()


@pytest.mark.parametrize("features", [[], ["relationship"]], ids=["features为空", "features含relationship"])
def test_行为04_壳新建claude不带关系_按陌生人起步(client, shell_env, claude_real, monkeypatch, features):
    install(monkeypatch, {"claude": claude_real})
    accept_and_finish(client, claude_body(features=features))
    rel = read_relationship(shell_env)
    assert_rel(rel, 5, 5, 0)
    assert rel["stage"] == "陌生防备"


@pytest.mark.parametrize("relationship,expected", [
    pytest.param(None, (5, 5, 0), id="null"),
    pytest.param({}, (5, 5, 0), id="空对象"),
    pytest.param({"trust": 40}, (5, 40, 0), id="只给信任"),
    pytest.param({"affection": None, "desire": 7}, (5, 5, 7), id="好感为null加nsfw7"),
])
def test_行为05_壳新建claude关系部分缺省_缺的取默认(
        client, shell_env, claude_real, monkeypatch, relationship, expected):
    install(monkeypatch, {"claude": claude_real})
    accept_and_finish(client, claude_body(features=[], relationship=relationship))
    assert_rel(read_relationship(shell_env), *expected)


# ── 行为 6、9、10：假适配器（能力全开）上的受理期 422 ─────────────────────────

BAD_SHAPE_CASES = [
    pytest.param("abc", MSG_NOT_OBJECT, id="字符串abc"),
    pytest.param([], MSG_NOT_OBJECT, id="空列表"),
    pytest.param(5, MSG_NOT_OBJECT, id="整数5"),
    pytest.param(True, MSG_NOT_OBJECT, id="布尔true"),
    pytest.param({"energy": 50}, MSG_EXTRA_KEY, id="填了精力"),
    pytest.param({"affection": 5, "zzz": 1}, MSG_EXTRA_KEY, id="陌生键zzz"),
    pytest.param({"energy": 50, "trust": 3.5}, MSG_EXTRA_KEY, id="陌生键先于取值检查"),
]


@pytest.mark.parametrize("relationship,expected_message", BAD_SHAPE_CASES)
def test_行为06_关系形状不对_受理期422且不建任务不调getMe不调create(
        client, shell_env, monkeypatch, relationship, expected_message):
    fake = FakeAdapter("claude")
    install(monkeypatch, {"claude": fake})
    before = tree_snapshot(ops.ops_dir(), shell_env.channels, shell_env.configs)
    r = client.post("/api/console/bots", json=create_body(relationship=relationship))
    assert r.status_code == 422
    body = r.get_json()
    assert body["code"] == "invalid"
    assert body["message"] == "入参不合规"
    assert body["fields"]["relationship"] == expected_message
    assert shell_env.getme_calls == []
    assert [c for c in fake.calls if c[0] == "create"] == []
    assert tree_snapshot(ops.ops_dir(), shell_env.channels, shell_env.configs) == before


# 每例：(relationship, 不许在任何输出里出现的片段)
LEAK_CASE_TABLE = [
    pytest.param("abc", ["abc"], id="字符串abc"),
    pytest.param([], [], id="空列表"),
    pytest.param(5, [], id="整数5"),
    pytest.param(True, [], id="布尔true"),
    pytest.param({"energy": 50}, ["energy"], id="填了精力"),
    pytest.param({"affection": 5, "zzz": 1}, ["zzz"], id="陌生键zzz"),
    pytest.param({"energy": 50, "trust": 3.5}, ["energy", "3.5"], id="精力加小数"),
    pytest.param({"trust": 3.5}, ["3.5"], id="信任小数"),
    pytest.param({"desire": 101}, ["101"], id="nsfw超界"),
]


@pytest.mark.parametrize("relationship,forbidden", LEAK_CASE_TABLE)
def test_行为09_422回包日志输出不回显令牌与用户给的值(
        client, shell_env, monkeypatch, caplog, capsys, relationship, forbidden):
    install(monkeypatch, {"claude": FakeAdapter("claude")})
    caplog.set_level(logging.DEBUG)
    r = client.post("/api/console/bots", json=create_body(relationship=relationship))
    assert r.status_code == 422
    out, err = capsys.readouterr()
    channels = {"回包": json.dumps(r.get_json(), ensure_ascii=False), "日志": caplog.text,
                "标准输出": out, "错误输出": err}
    for where, text in channels.items():
        for fragment in [TOKEN] + forbidden:
            assert fragment not in text, "%s里出现了不该回显的内容：%r" % (where, fragment[:12])


def test_行为10_关系错与bot_id错同时列出(client, shell_env, monkeypatch):
    install(monkeypatch, {"claude": FakeAdapter("claude")})
    r = client.post("/api/console/bots", json=create_body(bot_id="A", relationship={"trust": 3.5}))
    assert r.status_code == 422
    body = r.get_json()
    assert body["code"] == "invalid"
    assert "bot_id" in body["fields"]
    assert body["fields"]["relationship"] == msg_bad_value("trust")


# ── 行为 11、12、13、23：dsh 桩 ──────────────────────────────────────────────

def install_dsh(monkeypatch, stub, dsh_adapter=None):
    return install(monkeypatch, {"claude": FakeAdapter("claude"), "dsh": dsh_adapter or stub.adapter})


def dsh_body(**over):
    return create_body(backend="dsh", **over)


@pytest.mark.parametrize("relationship,kind", [
    pytest.param({"trust": 40}, "能力门", id="有值被能力门拒"),
    pytest.param(None, "受理", id="null照常受理"),
    pytest.param({}, "受理", id="空对象照常受理"),
    pytest.param({"affection": None}, "受理", id="好感为null照常受理"),
    pytest.param("abc", "格式", id="格式错先于能力门"),
])
def test_行为11_dsh能力false时的关系处理(client, shell_env, monkeypatch, dsh_stub, relationship, kind):
    dsh_stub.capabilities[CAP_KEY] = False
    install_dsh(monkeypatch, dsh_stub)
    r = client.post("/api/console/bots", json=dsh_body(relationship=relationship))
    if kind == "受理":
        assert r.status_code == 202, r.get_json()
        assert wait_terminal(r.get_json()["op_id"])["state"] == "done"
        posted = dsh_stub.posted_bodies()
        assert len(posted) == 1
        assert "relationship" not in posted[0]
        return
    assert r.status_code == 422
    body = r.get_json()
    assert body["code"] == "invalid" and body["message"] == "入参不合规"
    if kind == "能力门":
        assert body["fields"] == {"relationship": MSG_GATE}
        assert set(dsh_stub.requests()) == {META_GET}
    else:
        assert body["fields"]["relationship"] == MSG_NOT_OBJECT


def _drop_create(stub):
    del stub.capabilities["bot.create"]


@pytest.mark.parametrize("scenario,expected_status,expected_code", [
    pytest.param("nosuch", 404, "unknown_backend", id="底层不在名单"),
    pytest.param("unsupported", 501, "unsupported", id="底层没有新建能力"),
    pytest.param("down", 502, "backend_down", id="底层连不上"),
])
def test_行为12_坏关系值不改变判定顺序(
        client, shell_env, monkeypatch, dsh_stub, scenario, expected_status, expected_code):
    backend = "dsh"
    adapter = dsh_stub.adapter
    if scenario == "nosuch":
        backend = "nosuch"
    elif scenario == "unsupported":
        _drop_create(dsh_stub)
    else:
        adapter = dsh_stub.unreachable_adapter()
    install_dsh(monkeypatch, dsh_stub, adapter)
    r = client.post("/api/console/bots", json=create_body(backend=backend, relationship="abc"))
    body = r.get_json()
    assert r.status_code == expected_status
    assert body["code"] == expected_code
    assert "relationship" not in (body.get("fields") or {})


def test_行为13_dsh能力true_关系值规整成整数原样转发(client, shell_env, monkeypatch, dsh_stub):
    dsh_stub.capabilities[CAP_KEY] = True
    install_dsh(monkeypatch, dsh_stub)
    r = client.post("/api/console/bots", json=dsh_body(relationship={"affection": " 030 ", "trust": 40}))
    assert r.status_code == 202, r.get_json()
    assert wait_terminal(r.get_json()["op_id"])["state"] == "done"
    posted = dsh_stub.posted_bodies()
    assert len(posted) == 1
    forwarded = posted[0]["relationship"]
    assert forwarded == {"affection": 30, "trust": 40}
    assert all(type(v) is int for v in forwarded.values())


@pytest.mark.parametrize("stub_message,expected_message", [
    pytest.param(msg_bad_value("trust"), msg_bad_value("trust"), id="底层拒绝原文透传"),
    pytest.param("令牌 " + TOKEN + " 不对", "令牌 <令牌已隐藏> 不对", id="message里的令牌被隐藏"),
])
def test_行为23_dsh底层拒绝新建_任务failed且令牌不外泄(
        client, shell_env, monkeypatch, dsh_stub, caplog, capsys, stub_message, expected_message):
    dsh_stub.capabilities[CAP_KEY] = True
    dsh_stub.post_override = (422, {"ok": False, "code": "invalid", "message": stub_message,
                                    "fields": {"relationship": msg_bad_value("trust")}})
    install_dsh(monkeypatch, dsh_stub)
    caplog.set_level(logging.DEBUG)
    r = client.post("/api/console/bots", json=dsh_body(relationship={"trust": 40}))
    assert r.status_code == 202, r.get_json()
    op = wait_terminal(r.get_json()["op_id"])
    assert op["state"] == "failed"
    assert op["code"] == "invalid"
    assert op["message"] == expected_message
    assert "fields" not in op
    out, err = capsys.readouterr()
    for where, text in {"任务记录": read_text_tree(ops.ops_dir()), "日志": caplog.text,
                        "标准输出": out, "错误输出": err,
                        "202回包": json.dumps(r.get_json(), ensure_ascii=False)}.items():
        assert TOKEN not in text, "%s里出现了令牌原文" % where


# ── 行为 15a：切换忽略 relationship ──────────────────────────────────────────

class RecordingFake(FakeAdapter):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.specs = []

    def create(self, spec, token):
        self.specs.append(dict(spec))
        return super().create(spec, token)


@pytest.mark.parametrize("relationship,target_exists", [
    pytest.param({"trust": 99}, False, id="合法关系被忽略"),
    pytest.param("abc", False, id="不合法关系也被忽略"),
    pytest.param({"trust": 99}, True, id="目标边已有同一只则跳过新建"),
])
def test_行为15a_切换忽略关系参数(client, shell_env, monkeypatch, relationship, target_exists):
    source = FakeAdapter("dsh", bots=[fake_bot(backend="dsh", polling=True, username="newbot_bot")])
    existing = ([fake_bot(backend="claude", polling=False, enabled=False, username="newbot_bot")]
                if target_exists else [])
    target = RecordingFake("claude", bots=existing)
    install(monkeypatch, {"claude": target, "dsh": source})
    r = client.post("/api/console/bots/dsh/mybot/switch", json={"to": "claude", "relationship": relationship})
    assert r.status_code == 202, r.get_json()
    op = wait_terminal(r.get_json()["op_id"])
    assert op["state"] == "done", op
    if target_exists:
        steps = {s["step"]: s for s in op["steps"]}
        assert steps["create_target"]["status"] == "skipped"
        assert [c for c in target.calls if c[0] == "create"] == []
    else:
        assert len(target.specs) == 1
        assert "relationship" not in target.specs[0]


# ── 行为 18：新建不动别的 bot 的关系文件 ─────────────────────────────────────

def test_行为18_新建另一只bot_已有关系文件字节不变(client, shell_env, claude_real, monkeypatch):
    old_dir = shell_env.channels / "oldbot"
    old_dir.mkdir()
    original = '{"affection": 11, "trust": 22, "desire": 33, "energy": 44, "note": "手写内容"}\n'
    (old_dir / "relationship.json").write_bytes(original.encode("utf-8"))
    install(monkeypatch, {"claude": claude_real})
    accept_and_finish(client, claude_body(features=[]))
    assert (old_dir / "relationship.json").read_bytes() == original.encode("utf-8")
