"""Unit tests for the seen_items batching helpers in api/index.py.

Kept outside api/ on purpose: every .py file in api/ is deployed by Vercel as a
serverless function. Uses only the standard library (unittest) and a fake
Supabase client, so no extra dependencies are needed.

Run: python -m unittest discover -s tests -v
"""
import importlib.util
import pathlib
import sys
import types
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent


def load_index():
    # api/index.py imports `requests` and `supabase` at module level; stub them
    # if they are not installed so the pure helpers can be tested anywhere.
    # Note: the repo's own supabase/ directory can shadow the real package as an
    # empty namespace package, so check for the attribute, not just the import.
    for name, attr, value in (("requests", "post", lambda *a, **k: None), ("supabase", "create_client", lambda *a, **k: None)):
        try:
            mod = __import__(name)
            ok = hasattr(mod, attr)
        except ImportError:
            ok = False
        if not ok:
            stub = types.ModuleType(name)
            setattr(stub, attr, value)
            sys.modules[name] = stub
    spec = importlib.util.spec_from_file_location("alphacard_api_index", ROOT / "api" / "index.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


idx = load_index()


class FakeResult:
    def __init__(self, data):
        self.data = data


class FakeQuery:
    def __init__(self, db, table):
        self.db, self.table_name = db, table
        self.op = None
        self.payload = None
        self.ids = None

    def select(self, _cols):
        self.op = "select"
        return self

    def in_(self, _col, ids):
        self.ids = list(ids)
        return self

    def insert(self, payload):
        self.op = "insert"
        self.payload = payload
        return self

    def execute(self):
        if self.op == "select":
            self.db.selects.append(self.ids)
            return FakeResult([{"item_id": i} for i in self.ids if i in self.db.rows])
        rows = self.payload if isinstance(self.payload, list) else [self.payload]
        self.db.inserts.append(rows)
        if self.db.fail_batch_inserts and isinstance(self.payload, list):
            raise RuntimeError("batch insert failed")
        for r in rows:
            if r["item_id"] in self.db.rows or r["item_id"] in self.db.fail_ids:
                raise RuntimeError("duplicate key")
            self.db.rows.add(r["item_id"])
        return FakeResult(rows)


class FakeSupabase:
    def __init__(self, existing=(), fail_batch_inserts=False, fail_ids=()):
        self.rows = set(existing)
        self.selects = []
        self.inserts = []
        self.fail_batch_inserts = fail_batch_inserts
        self.fail_ids = set(fail_ids)

    def table(self, name):
        assert name == "seen_items"
        return FakeQuery(self, name)


def item(i, price="2.00"):
    return {"itemId": f"v1|{i}|0", "title": f"Card {i}", "price": {"value": price}}


class ChunkAndDedupe(unittest.TestCase):
    def test_chunked_sizes(self):
        self.assertEqual([len(c) for c in idx.chunked(list(range(250)), 100)], [100, 100, 50])
        self.assertEqual(list(idx.chunked([], 100)), [])

    def test_dedupe_keeps_order_and_drops_missing_ids(self):
        items = [item(1), item(2), item(1), {"title": "no id"}, {"itemId": None}, item(3)]
        self.assertEqual([i["itemId"] for i in idx.dedupe_items(items)], [item(1)["itemId"], item(2)["itemId"], item(3)["itemId"]])


class FindNewItems(unittest.TestCase):
    def test_single_lookup_for_a_result_set(self):
        db = FakeSupabase(existing={item(2)["itemId"]})
        new = idx.find_new_items(db, [item(1), item(2), item(3), item(4), item(5)], set())
        self.assertEqual(len(db.selects), 1)  # not one query per item
        self.assertEqual([i["itemId"] for i in new], [item(n)["itemId"] for n in (1, 3, 4, 5)])

    def test_chunks_lookups_at_100_ids(self):
        db = FakeSupabase()
        idx.find_new_items(db, [item(n) for n in range(230)], set())
        self.assertEqual([len(s) for s in db.selects], [100, 100, 30])

    def test_duplicates_within_result_set_are_one_item(self):
        db = FakeSupabase()
        new = idx.find_new_items(db, [item(1), item(1), item(1)], set())
        self.assertEqual(len(new), 1)
        self.assertEqual(db.selects, [[item(1)["itemId"]]])

    def test_item_seen_earlier_in_same_run_is_skipped_without_a_query(self):
        db = FakeSupabase()
        seen = set()
        first = idx.find_new_items(db, [item(1), item(2)], seen)
        second = idx.find_new_items(db, [item(2), item(1)], seen)
        self.assertEqual(len(first), 2)
        self.assertEqual(second, [])
        self.assertEqual(len(db.selects), 1)

    def test_empty_results_make_no_queries(self):
        db = FakeSupabase()
        self.assertEqual(idx.find_new_items(db, [], set()), [])
        self.assertEqual(db.selects, [])


class RecordNewItems(unittest.TestCase):
    def test_one_batch_insert(self):
        db = FakeSupabase()
        recorded = idx.record_new_items(db, [item(1), item(2), item(3)])
        self.assertEqual(len(db.inserts), 1)
        self.assertEqual(len(db.inserts[0]), 3)
        self.assertEqual(len(recorded), 3)
        self.assertEqual(db.inserts[0][0], {"item_id": item(1)["itemId"], "title": "Card 1", "price": "2.00"})

    def test_nothing_to_insert_makes_no_call(self):
        db = FakeSupabase()
        self.assertEqual(idx.record_new_items(db, []), [])
        self.assertEqual(db.inserts, [])

    def test_batch_failure_falls_back_to_rows_and_skips_only_failures(self):
        db = FakeSupabase(fail_batch_inserts=True, fail_ids={item(2)["itemId"]})
        recorded = idx.record_new_items(db, [item(1), item(2), item(3)])
        self.assertEqual([i["itemId"] for i in recorded], [item(1)["itemId"], item(3)["itemId"]])

    def test_missing_price_is_stored_like_before(self):
        db = FakeSupabase()
        idx.record_new_items(db, [{"itemId": "x", "title": "t"}])
        self.assertEqual(db.inserts[0][0]["price"], "N/A")


if __name__ == "__main__":
    unittest.main()
