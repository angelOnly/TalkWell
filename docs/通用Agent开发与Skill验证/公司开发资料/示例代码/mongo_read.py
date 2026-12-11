"""MongoDB 通用只读示例；库、集合和查询条件由调用方提供。"""
from pymongo import MongoClient

from config import load_config


def find_documents(database, collection, query, *, projection=None, limit=20):
    """返回指定集合的文档；文档中的 BSON 类型保持原样。"""
    uri = load_config()["mongodb"]["uri"]
    with MongoClient(uri, serverSelectionTimeoutMS=5000) as client:
        cursor = client[database][collection].find(query, projection).limit(limit)
        return list(cursor)
