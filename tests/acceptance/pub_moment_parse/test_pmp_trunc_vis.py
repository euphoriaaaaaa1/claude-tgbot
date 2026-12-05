# -*- coding: utf-8 -*-
"""pub-moment-parse 验收：可见性取值被截断（接口文件「12-05 补充」第 17 条）。

只依据 .devflow/pub-moment-parse-接口.md 写，不读实现代码。
只通过公开函数 moments.post._parse_moment_output 调用；本文件自带夹具，不依赖 conftest。
"""
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[3]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

PROXY_VARS = ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy")
TRUNCATED_VISIBILITY = '{"text": "下午去公园散步了", "visibility": "pri'


@pytest.fixture(autouse=True)
def _isolated_env(tmp_path, monkeypatch):
    for k in PROXY_VARS:
        monkeypatch.delenv(k, raising=False)
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))


def test_17_可见性取值被截断且无右花括号_正文为空不当正文_留一行失败日志(capsys):
    from moments.post import _parse_moment_output

    result = _parse_moment_output(TRUNCATED_VISIBILITY)
    err = capsys.readouterr().err
    assert result == ("", "public")
    marked = [ln for ln in err.splitlines() if "moment_parse_failed" in ln]
    assert len(marked) == 1, err
