import tempfile
import unittest
from pathlib import Path

from workspace import Workspace, WorkspaceConflict


class WorkspaceTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "talkwell.sqlite3"
        self.store = Workspace(self.path)

    def test_stale_write_rolls_back_record_and_example_together(self):
        record = {"id": "case", "title": "周末订票", "at": 1, "chats": []}
        example = {"id": "case", "methodId": "negotiate", "relationship": "伴侣",
                   "fact": "约好八点再决定", "spoken": "你还有什么想确认？", "version": "first"}
        initial = self.store.write({"record/case": {"revision": None, "value": record}})
        with self.assertRaises(WorkspaceConflict):
            self.store.write({
                "example/case": {"revision": None, "value": example},
                "record/case": {"revision": None, "value": {**record, "at": 2}},
            })
        self.assertEqual(self.store.read(), initial)

    def test_retry_is_idempotent_and_stale_data_cannot_revive_a_deleted_item(self):
        key = "score/2-0"
        change = {key: {"revision": None, "value": [4, 2]}}
        first = self.store.write(change)
        self.assertEqual(Workspace(self.path).write(change), first)
        removed = self.store.write({key: {"revision": first[key]["revision"], "value": None}})
        self.assertIsNone(removed[key]["value"])
        with self.assertRaises(WorkspaceConflict):
            self.store.write(change)
        self.assertEqual(Workspace(self.path).read(), removed)
