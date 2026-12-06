# -*- coding: utf-8 -*-
"""pub-rel-init：直调公开函数与 claude 适配器。

行为编号对应 pub-rel-init-接口.md 的「行为清单」：2、7、8、14、15b。
"""
import pytest

from pri_helpers import (  # noqa: F401  （夹具按名字被 pytest 取用）
    BOT_ID, MSG_EXTRA_KEY, MSG_NOT_OBJECT, TOKEN, claude_real, claude_spec, msg_bad_value,
    read_relationship, shell_env, tree_snapshot,
)
from adapters import base
from adapters.base import AdapterError, SecretToken
from adapters.claude_local import ClaudeLocalAdapter

CAP_KEY = "bot.create.relationship"
KEYS = ("affection", "trust", "desire")


def get_relationship_init():
    """当前代码里还没有的函数用断言表达：红来自断言失败，不来自 AttributeError。"""
    fn = getattr(base, "relationship_init", None)
    assert callable(fn), "adapters.base 里还没有可调用的 relationship_init"
    return fn


# ── 行为 2：meta 能力 ────────────────────────────────────────────────────────

def test_行为02_claude适配器meta声明支持关系初始值(shell_env):
    capabilities = ClaudeLocalAdapter().meta()["capabilities"]
    assert capabilities.get(CAP_KEY) is True


# ── 行为 7：非法值逐项拒绝 ───────────────────────────────────────────────────

BAD_VALUES = [
    (True, "布尔true"), (3.5, "小数3.5"), (30.0, "浮点30.0"), (-1, "负数"), (101, "超界101"),
    (10 ** 30, "极大整数"), ("", "空串"), ("  ", "纯空白"), ("+5", "带加号"), ("-5", "字符串负数"),
    ("3.5", "字符串小数"), ("１０", "全角数字"), ("0" * 20 + "5", "21位数字串"),
]

REJECT_CASES = [pytest.param({key: value}, msg_bad_value(key), id="%s-%s" % (key, label))
                for key in KEYS for value, label in BAD_VALUES]
REJECT_CASES += [
    pytest.param({"trust": True, "affection": "x"}, msg_bad_value("affection"), id="多个坏值按好感信任nsfw顺序报第一个-好感"),
    pytest.param({"desire": -1, "trust": 101}, msg_bad_value("trust"), id="多个坏值按好感信任nsfw顺序报第一个-信任"),
    pytest.param({"energy": 50, "trust": 3.5}, MSG_EXTRA_KEY, id="陌生键先于取值检查"),
]


@pytest.mark.parametrize("value,expected_err", REJECT_CASES)
def test_行为07_relationship_init_拒绝非法值并给出具体文案(value, expected_err):
    clean, err = get_relationship_init()(value)
    assert err == expected_err


# ── 行为 8：合法值规整 ───────────────────────────────────────────────────────

ACCEPT_CASES = [
    pytest.param({"affection": " 030 "}, {"affection": 30}, id="首尾空白与前导零"),
    pytest.param({"trust": "100"}, {"trust": 100}, id="字符串100"),
    pytest.param({"desire": "0"}, {"desire": 0}, id="字符串0"),
    pytest.param({"affection": "0" * 18 + "30"}, {"affection": 30}, id="20位数字串"),
    pytest.param({"trust": 0}, {"trust": 0}, id="JSON整数0"),
    pytest.param({"desire": 100}, {"desire": 100}, id="JSON整数100"),
    pytest.param(None, {}, id="None"),
    pytest.param({}, {}, id="空对象"),
    pytest.param({"affection": None}, {}, id="键为None当没给"),
    pytest.param({"trust": 40}, {"trust": 40}, id="只含给了的键"),
]


@pytest.mark.parametrize("value,expected_clean", ACCEPT_CASES)
def test_行为08_relationship_init_合法值规整为整数(value, expected_clean):
    clean, err = get_relationship_init()(value)
    assert err is None
    assert clean == expected_clean
    assert all(type(v) is int for v in clean.values())


# ── 行为 14：直调 claude 适配器 create 拒绝坏关系 ────────────────────────────

@pytest.mark.parametrize("value,expected_message,forbidden", [
    pytest.param("abc", MSG_NOT_OBJECT, ["abc"], id="字符串abc"),
    pytest.param({"energy": 50}, MSG_EXTRA_KEY, ["energy"], id="填了精力"),
    pytest.param({"trust": 3.5}, msg_bad_value("trust"), ["3.5"], id="信任小数"),
])
def test_行为14_claude适配器create拒绝坏关系_422且不建任何文件(
        shell_env, claude_real, value, expected_message, forbidden):
    before = tree_snapshot(shell_env.tmp)
    try:
        claude_real.create(claude_spec(relationship=value), SecretToken(TOKEN))
        raised = None
    except AdapterError as exc:
        raised = exc
    assert raised is not None, "create 没有拒绝坏的 relationship"
    assert raised.code == "invalid"
    assert raised.http_status == 422
    assert raised.message == expected_message
    assert not raised.fields
    for text in (str(raised), repr(raised)):
        for fragment in [TOKEN] + forbidden:
            assert fragment not in text
    assert tree_snapshot(shell_env.tmp) == before


# ── 行为 15b：切入新建也写关系文件 ───────────────────────────────────────────

def test_行为15b_switch_in新建_不带关系与features也写陌生人关系文件(shell_env, claude_real):
    spec = {"bot_id": BOT_ID, "person": BOT_ID, "display_name": "新 Bot", "telegram_username": "new_bot",
            "telegram_user_id": 12345, "chat_id": "987654321", "enabled": False,
            "purpose": "switch_in", "op_id": "switch-in-test-1"}
    claude_real.create(spec, SecretToken(TOKEN))
    rel = read_relationship(shell_env)
    assert rel is not None, "切入新建没有写出 relationship.json"
    assert (rel["affection"], rel["trust"], rel["desire"], rel["energy"]) == (5, 5, 0, 85)
    assert rel["stage"] == "陌生防备"
    assert not (shell_env.channels / BOT_ID / "features.json").exists()
