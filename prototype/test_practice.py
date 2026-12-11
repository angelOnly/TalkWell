import unittest
from unittest.mock import patch

from server import practice


class PracticeTests(unittest.TestCase):
    def test_replay_only_sees_information_available_at_the_turn(self):
        history = [
            {"role": "assistant", "content": "这次吃一会儿我就想走。"},
            {"role": "user", "content": "是担心赶不上车吗？"},
            {"role": "assistant", "content": "其实我拿到了一张临时值班单。"},
        ]
        review = {"turn": 1, "learning": "你问了原因。", "effect": "对方纠正了猜测。",
                  "transfer": "下次先核对原因。", "profile": {"id": "P1", "question": "未经同意的线索"}}
        with patch("server.model_call", side_effect=[review, {"words": "你想几点回去？"}]) as model:
            result = practice({"key": "listen-dinner", "mode": "review", "messages": history})
        review_call, retry_call = [call.args[0] for call in model.call_args_list]
        self.assertIn("临时值班单", review_call[-1]["content"])
        self.assertNotIn("临时值班单", retry_call[-1]["content"])
        self.assertNotIn("第一次带早班", retry_call[0]["content"])
        self.assertIsNone(result["review"]["profile"])

    def test_profile_clues_require_consent_and_turns_remain_in_order(self):
        history = [
            {"role": "assistant", "content": "我想先查一下退票费。"},
            {"role": "user", "content": "我们八点半再决定。"},
            {"role": "assistant", "content": "好。"},
            {"role": "user", "content": "刚收到通知，要等排班表。"},
        ]
        request = {"key": "couple-0", "mode": "reply", "messages": history}
        with patch("server.model_call", return_value="那我们等排班表出来再定。") as model:
            self.assertEqual(practice(request)["clues"], [])
            self.assertEqual(model.call_args.args[0][1:], history)
            with_consent = practice({**request, "useProfile": True})["clues"]
            self.assertEqual([v["才干"] for v in with_consent], ["专注", "审慎"])
