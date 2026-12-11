"""使用真实 ID 验证专题、文章和 ES；只读外部服务，不写入数据。"""
import unittest

from es_read import media_names
from ucms_client import read_document, read_topic


TOPIC_ID = "8xe7RbUSkF6"
ARTICLE_ID = "8yXxW7GoTlR"


def first_text(content):
    """在嵌套内容中找到首段文本，供查看数据时使用。"""
    if isinstance(content, list):
        for part in content:
            text = first_text(part)
            if text:
                return text
    elif isinstance(content, dict) and content.get("type") == "text":
        text = content.get("data")
        if isinstance(text, str):
            return text
    return ""


class LiveReadTest(unittest.TestCase):
    def test_topic_contains_article(self):
        response = read_topic(TOPIC_ID)
        self.assertEqual(response.get("code"), 0, "专题接口未返回业务成功")
        data = response.get("data")
        self.assertIsInstance(data, dict)
        found = None
        for module in data.get("modules", []):
            if module.get("type") != "flow" or module.get("display") != 1:
                continue
            source_map = module.get("sourceDocMap", {})
            for row in module.get("data", {}).get("articleList", []):
                if not isinstance(row, dict) or row.get("type") != "article":
                    continue
                source = source_map.get(str(row.get("id") or ""), {})
                if source.get("commentUrl") == "ucms_" + ARTICLE_ID:
                    found = {"专题条目ID": str(row["id"]), "条目标题": source.get("title")}
                    break
            if found:
                break
        self.assertIsNotNone(found, "专题中未找到该文章；内容可能已调整")
        print(f"\n专题 {TOPIC_ID}：{data.get('title') or data.get('name') or '未提供标题'}；{found}")

    def test_article_document(self):
        document = read_document(ARTICLE_ID)
        self.assertEqual(document.get("base62Id"), ARTICLE_ID)
        self.assertTrue(document.get("title"), "文章未返回标题")
        self.assertIsInstance(document.get("contentList"), list)
        self.assertTrue(document["contentList"], "文章未返回内容")
        snippet = first_text(document["contentList"])[:300]
        print(f"\n文章 {ARTICLE_ID}：{document['title']}；正文片段（HTML）：{snippet}")

    def test_es_media_name(self):
        names = media_names([ARTICLE_ID])
        self.assertTrue(names.get(ARTICLE_ID), "ES 未返回该文章的媒体账号名")
        print(f"\nES 媒体账号：{names[ARTICLE_ID]}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
