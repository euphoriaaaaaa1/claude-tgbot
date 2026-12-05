# -*- coding: utf-8 -*-
"""行为 21、22：语音桥发给 Fish 的 chunk_length。

POST /send_voice 为 300，POST /synthesize_voice 仍为 100。
只经 FastAPI TestClient 走真实路由与鉴权中间件；被测文件拷到临时目录再导入（它导入时会在旁边建 logs/）。
Fish 由 httpx.MockTransport 顶替；ormsgpack 用假模块（只记下 packb 收到的字典，CI 没装真的）；
ffmpeg 换成假函数；Telegram 上传（_tg_post_multipart）换成假函数。不连网、不花钱。
"""
import copy
import importlib.util
import json
import shutil
import subprocess
import sys
import types
from pathlib import Path

import pytest

httpx = pytest.importorskip("httpx")
pytest.importorskip("fastapi")
from fastapi.testclient import TestClient  # noqa: E402

SRC = Path(__file__).resolve().parents[3] / "voice-bridge" / "server_http.py"

BRIDGE_TOKEN = "pvm-test-token-" + "a" * 32          # 令牌形状的假值
FAKE_TG_MESSAGE_ID = 4321
TEXT_600 = "零一二三四五六七八九" * 60                  # 600 字
assert len(TEXT_600) == 600


@pytest.fixture
def bridge(tmp_path, monkeypatch):
    # 假 ormsgpack：记下 packb 收到的字典，返回 JSON 字节
    packed = []
    fake_mp = types.ModuleType("ormsgpack")

    def packb(obj, *a, **k):
        packed.append(copy.deepcopy(obj))
        return json.dumps(obj, ensure_ascii=False).encode("utf-8")

    fake_mp.packb = packb
    monkeypatch.setitem(sys.modules, "ormsgpack", fake_mp)

    for py in SRC.parent.glob("*.py"):
        shutil.copy(py, tmp_path / py.name)
    monkeypatch.syspath_prepend(str(tmp_path))
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("FISH_AUDIO_API_KEY", "test-key-not-real")
    monkeypatch.setenv("VOICE_BRIDGE_TOKEN", BRIDGE_TOKEN)
    monkeypatch.setenv("VOICE_BRIDGE_TOKEN_FILE", str(tmp_path / "no-such-token-file"))
    monkeypatch.delenv("VOICE_BRIDGE_ALLOW_INSECURE", raising=False)

    spec = importlib.util.spec_from_file_location("vb_server_http_pvm_under_test", tmp_path / "server_http.py")
    srv = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(srv)

    # ffmpeg 换假函数
    monkeypatch.setattr(srv.subprocess, "run",
                        lambda *a, **k: subprocess.CompletedProcess(a, 0, stdout=b"OggS-fake", stderr=b""))
    # Fish 换 MockTransport
    srv._fish_client = httpx.AsyncClient(
        transport=httpx.MockTransport(lambda r: httpx.Response(200, content=b"ID3-fake-mp3")), timeout=5.0)
    srv._fish_active_model = None

    # Telegram 上传换假函数
    tg_calls = []

    async def fake_tg_post(*a, **k):
        tg_calls.append((a, k))
        return httpx.Response(
            200, json={"ok": True, "result": {"message_id": FAKE_TG_MESSAGE_ID}},
            request=httpx.Request("POST", "https://telegram.invalid/sendVoice"))

    monkeypatch.setattr(srv, "_tg_post_multipart", fake_tg_post)

    client = TestClient(srv.app)   # 不进 with：不触发启动预热
    yield client, packed, tg_calls
    import asyncio
    asyncio.run(srv._fish_client.aclose())


AUTH = {"Authorization": f"Bearer {BRIDGE_TOKEN}"}

EXPECTED_FISH_COMMON = {
    "text": TEXT_600,
    "format": "mp3",
    "mp3_bitrate": 128,
    "normalize": True,
    "latency": "low",
    "reference_id": "v-test",
}


def _fish_bodies(packed):
    return [p for p in packed if p.get("reference_id") == "v-test"]


def test_send_voice_600字_发给Fish的chunk_length为300_其余字段不变(bridge):
    client, packed, tg_calls = bridge
    resp = client.post("/send_voice", headers=AUTH, json={
        "bot_token": "123456:TEST-FAKE-TOKEN", "chat_id": "123456789",
        "text": TEXT_600, "voice_id": "v-test", "emotion": "NEUTRAL", "instruct": "",
    })
    fish = _fish_bodies(packed)
    assert len(fish) == 1
    got = {k: fish[0].get(k) for k in [*EXPECTED_FISH_COMMON, "chunk_length"]}
    assert got == {**EXPECTED_FISH_COMMON, "chunk_length": 300}
    assert (resp.status_code, resp.json()) == (200, {"message_id": FAKE_TG_MESSAGE_ID})
    assert len(tg_calls) == 1


def test_synthesize_voice_600字_发给Fish的chunk_length仍为100(bridge):
    client, packed, _tg = bridge
    resp = client.post("/synthesize_voice", headers=AUTH, json={
        "text": TEXT_600, "voice_id": "v-test", "emotion": "NEUTRAL", "instruct": "",
    })
    fish = _fish_bodies(packed)
    assert len(fish) == 1
    got = {k: fish[0].get(k) for k in [*EXPECTED_FISH_COMMON, "chunk_length"]}
    assert got == {**EXPECTED_FISH_COMMON, "chunk_length": 100}
    assert (resp.status_code, resp.content) == (200, b"OggS-fake")
