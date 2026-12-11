"""读取本资料目录的连接配置；示例不依赖业务项目。"""
import json
from pathlib import Path

CONFIG_PATH = Path(__file__).resolve().parents[1] / "配置" / "连接配置.json"


def load_config():
    return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
