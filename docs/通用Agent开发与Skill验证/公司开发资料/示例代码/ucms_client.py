"""UCMS 和 custom KV 调用示例；导入模块不会自动发送请求。"""
import base64
import hashlib
import hmac
import json
import time
import uuid
from urllib.parse import quote

import requests

from config import load_config


class Rejected(Exception):
    """下游明确拒绝请求。"""


class Uncertain(Exception):
    """写请求是否已执行无法确认。"""


def _get_json(url, **kwargs):
    response = requests.get(url, timeout=20, **kwargs)
    response.raise_for_status()
    return response.json()


def read_topic(topic_id):
    """读取 UCMS 专题的原始响应。"""
    ucms = load_config()["ucms"]
    return _get_json(ucms["base_url"] + ucms["topic_path"], params={"id": topic_id})


def read_document(document_id):
    """读取文章详情 KV 的原始响应。"""
    kv = load_config()["kv读取"]
    return _get_json(kv["base_url"] + kv["path"] + quote(document_id, safe=""))


def get_general_id():
    """从 UCMS 获取分配 ID 的原始响应。"""
    ucms = load_config()["ucms"]
    return _get_json(ucms["base_url"] + ucms["id_path"])


def read_custom_kv(key):
    """读取 custom KV；空响应返回 None，其他 JSON 按原样返回。"""
    kv = load_config()["kv读取"]
    response = requests.get(kv["base_url"] + kv["custom_kv_path"] + quote(key, safe=""),
                            headers={"Cache-Control": "no-cache"}, timeout=10)
    response.raise_for_status()
    return response.json() if response.text.strip() else None


def _encoded_query(query):
    # 先按 RFC 3986 编码，再按编码后的键和值排序；签名和实际 URL 使用同一字符串。
    pairs = query.items() if isinstance(query, dict) else query
    encoded = sorted((quote(str(key), safe="-_.~"), quote(str(value), safe="-_.~"))
                     for key, value in pairs)
    return "&".join(key + "=" + value for key, value in encoded)


def signed_post(path, payload, *, query=()):
    """对最终请求体签名并写入；不会自动重试不确定的写操作。"""
    ucms = load_config()["ucms"]
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    timestamp = str(int(time.time() * 1000))
    nonce = str(uuid.uuid4())
    encoded_query = _encoded_query(query)
    canonical = "\n".join([
        "UCMS-API-SIGN-V1", "POST", path, encoded_query,
        hashlib.sha256(body).hexdigest(), ucms["key_id"], timestamp, nonce,
    ])
    signature = base64.b64encode(hmac.new(
        base64.b64decode(ucms["secret"]), canonical.encode("utf-8"), hashlib.sha256
    ).digest()).decode("ascii")
    url = ucms["base_url"] + path + ("?" + encoded_query if encoded_query else "")
    try:
        response = requests.post(url, data=body, timeout=20, allow_redirects=False, headers={
            "Content-Type": "application/json", "X-Ucms-Key-Id": ucms["key_id"],
            "X-Ucms-Timestamp": timestamp, "X-Ucms-Nonce": nonce, "X-Ucms-Signature": signature,
        })
    except requests.RequestException as exc:
        raise Uncertain("请求超时或连接中断，写入结果无法确认。") from exc
    if response.status_code >= 500:
        raise Uncertain(f"接口返回 HTTP {response.status_code}，写入结果无法确认。")
    if not 200 <= response.status_code < 300:
        raise Rejected(f"接口拒绝请求：HTTP {response.status_code}。")
    try:
        result = response.json()
    except ValueError as exc:
        raise Uncertain("接口响应不是有效 JSON，写入结果无法确认。") from exc
    code = result.get("code") if isinstance(result, dict) else None
    if type(code) is not int:
        raise Uncertain("接口未返回明确业务码，写入结果无法确认。")
    if code != 0:
        raise Rejected(f"接口返回业务码 {code}：{result.get('message') or '失败'}。")
    return result


def publish_article(article, *, operator, from_source):
    """提交文章对象；字段和内容按具体业务与 UCMS 接口方的约定提供。"""
    path = load_config()["ucms"]["publication_path"]
    return signed_post(path, article, query={"from": from_source, "operator": operator})


def write_custom_kv(key, value):
    """写 custom KV；接口要求 data 是字符串。"""
    path = load_config()["ucms"]["custom_kv_path"]
    data = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    return signed_post(path, {"key": key, "data": data})
