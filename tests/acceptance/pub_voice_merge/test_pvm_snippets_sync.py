# -*- coding: utf-8 -*-
"""行为 25：两份语音提示词模板的措辞同步（只读文本，不 import 任何模块）。

被测文件：
  persona-sync/snippets/voice-reply.md
  voice-bridge/persona-snippet.md

约定：双语模式一节「段落数必须和 `text` 一致」开头的行、「注意」一节含「各段语音合计」的行、
含「亲吻声」的行、「何时省略 voice_text」开头的行，去掉 `**` 与行首空白后两份逐字相同；
两份都不再含三个旧短语。
（接口文件第 72 行：若用户决定不改「此时只发语音（无文字气泡）」，删去 OLD_PHRASES 最后一项。）
"""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
FILES = {
    "persona-sync": ROOT / "persona-sync" / "snippets" / "voice-reply.md",
    "voice-bridge": ROOT / "voice-bridge" / "persona-snippet.md",
}

OLD_PHRASES = [
    "每段发一个文字气泡 + 一个语音气泡",
    "< 200 字",
    "此时只发语音（无文字气泡）",
]


def _norm(line: str) -> str:
    return line.replace("**", "").lstrip()


def _section(text: str, heading_contains: str) -> list:
    """取标题行含 heading_contains 的 ### 小节正文行（到下一个 ### 或文件尾），已规整。"""
    lines = text.splitlines()
    start = None
    for i, ln in enumerate(lines):
        if ln.lstrip().startswith("###") and heading_contains in ln:
            start = i + 1
            break
    if start is None:
        return []
    out = []
    for ln in lines[start:]:
        if ln.lstrip().startswith("###"):
            break
        out.append(_norm(ln))
    return out


def _key_lines(text: str) -> dict:
    all_lines = [_norm(ln) for ln in text.splitlines()]
    return {
        "双语一节·段落数必须和text一致": [ln for ln in _section(text, "双语") if ln.startswith("段落数必须和 `text` 一致")],
        "注意一节·各段语音合计": [ln for ln in _section(text, "注意") if "各段语音合计" in ln],
        "含亲吻声的行": [ln for ln in all_lines if "亲吻声" in ln],
        "何时省略voice_text": [ln for ln in all_lines if ln.startswith("何时省略 voice_text")],
    }


def test_两份语音模板_四处关键行逐字相同且各出现一次_三个旧短语已删():
    texts = {k: p.read_text(encoding="utf-8") for k, p in FILES.items()}
    keys = {k: _key_lines(t) for k, t in texts.items()}

    # 每个关键点在每份里恰好一行（缺行时断言信息直接指出缺哪份哪项）
    counts = {k: {name: len(v) for name, v in d.items()} for k, d in keys.items()}
    expected_counts = {k: {name: 1 for name in d} for k, d in keys.items()}
    assert counts == expected_counts

    # 去掉 ** 与行首空白后两份逐字相同
    assert keys["persona-sync"] == keys["voice-bridge"]

    # 旧短语两份都不再出现
    leftovers = {k: [p for p in OLD_PHRASES if p in t] for k, t in texts.items()}
    assert leftovers == {"persona-sync": [], "voice-bridge": []}
