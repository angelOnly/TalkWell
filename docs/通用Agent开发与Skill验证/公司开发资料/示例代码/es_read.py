"""ES 查询示例；索引和查询语句由调用方决定。"""
import requests

from config import load_config


def search(index, query_body):
    es = load_config()["elasticsearch"]
    response = requests.post(
        es["url"].rstrip("/") + "/" + index + "/_search",
        auth=(es["username"], es["password"]), json=query_body, timeout=15,
    )
    response.raise_for_status()
    return response.json()


def media_names(doc_ids):
    """示例：根据文章 ID 从 recom_news_all 读取媒体名称。"""
    result = {}
    ids = list(dict.fromkeys(doc_ids))
    for start in range(0, len(ids), 500):
        data = search("recom_news_all", {
            "query": {"ids": {"values": ids[start:start + 500]}},
            "_source": ["mediaName"], "size": 500,
        })
        for hit in data["hits"]["hits"]:
            result[hit["_id"]] = hit.get("_source", {}).get("mediaName") or ""
    return result
