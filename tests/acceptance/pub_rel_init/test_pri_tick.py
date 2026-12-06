# -*- coding: utf-8 -*-
"""pub-rel-init：关系模块 relationship.load 与一次积温 tick。

行为编号对应 pub-rel-init-接口.md 的「行为清单」：16、17。
HOME、configs、状态目录全在临时目录；不替换随机源、时间或 tick 内任何函数；沙箱里没有会话文件，判官不会被调用。
"""
import json
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[3]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

BOT = "nobot"


@pytest.fixture
def rel_env(tmp_path, monkeypatch):
    home, configs, state_dir = tmp_path / "home", tmp_path / "configs", tmp_path / "state"
    for p in (home, configs, state_dir):
        p.mkdir()
    channel = home / ".claude" / "channels" / BOT
    channel.mkdir(parents=True)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.setenv("CLAUDEBOT_CONFIG_DIR", str(configs))
    monkeypatch.setenv("CLAUDEBOT_GLOBAL_CFG", str(tmp_path / "no-such-global.yml"))
    monkeypatch.setenv("CLAUDEBOT_SECRETS_FILE", str(tmp_path / "no-such-secrets.env"))
    return {"home": home, "configs": configs, "state_dir": state_dir, "channel": channel}


# ── 行为 16：relationship.load 的默认值 ──────────────────────────────────────

@pytest.mark.parametrize("file_text,expected", [
    pytest.param(None, {"affection": 5, "trust": 5, "desire": 0, "energy": 85}, id="文件不存在按陌生人"),
    pytest.param('{"affection": 50, "trust": "坏"}', {"affection": 90, "trust": 88, "desire": 35, "energy": 85},
                 id="某字段转不成数则整份取profile默认"),
    pytest.param('{"affection": 50}', {"affection": 50, "trust": 88, "desire": 35, "energy": 85},
                 id="缺键只补该键的profile默认"),
])
def test_行为16_relationship_load_缺文件按陌生人_坏文件按profile默认(rel_env, file_text, expected):
    import relationship
    channel = rel_env["home"] / ".claude" / "channels" / "nobot"
    rel_file = channel / "relationship.json"
    if file_text is not None:
        rel_file.write_text(file_text, encoding="utf-8")
    got = relationship.load("nobot", "established")
    assert {k: got[k] for k in ("affection", "trust", "desire", "energy")} == expected
    if file_text is None:
        assert not rel_file.exists(), "load 不应创建关系文件"


# ── 行为 17：首次积温 tick 按陌生人起步 ──────────────────────────────────────

def test_行为17_首次tick_无关系文件无状态文件_写出陌生人关系且摘要带关系行(rel_env):
    (rel_env["configs"] / (BOT + ".yml")).write_text(
        "id: %s\nchat_id: '12345'\nbot_channel_path: %s\n" % (BOT, rel_env["channel"]), encoding="utf-8")
    import jiwen.tick as tick
    summary = tick.tick_one_bot(BOT, {}, rel_env["state_dir"])
    rel_file = rel_env["channel"] / "relationship.json"
    assert rel_file.exists(), "首次 tick 没有写出 relationship.json"
    rel = json.loads(rel_file.read_text(encoding="utf-8"))
    assert (rel["affection"], rel["trust"], rel["desire"], rel["energy"]) == (5, 5, 0, 85)
    assert rel["stage"] == "陌生防备"
    assert any("关系 好感5/信任5/淫欲0/精力85" in a for a in summary["actions"]), summary["actions"]
