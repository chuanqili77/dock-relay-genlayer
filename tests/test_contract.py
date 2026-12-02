import importlib.util
import json
import sys
import types
import unittest


class FakeTree(dict):
    @classmethod
    def __class_getitem__(cls, _):
        return cls


write = lambda fn: fn
gl = types.SimpleNamespace(
    Contract=object, public=types.SimpleNamespace(write=write, view=write),
    message=types.SimpleNamespace(sender_address=""),
    vm=types.SimpleNamespace(UserError=RuntimeError),
    eq_principle=types.SimpleNamespace(strict_eq=lambda fn: fn()),
    nondet=types.SimpleNamespace(web=types.SimpleNamespace(get=None)),
)
sys.modules["genlayer"] = types.SimpleNamespace(gl=gl, TreeMap=FakeTree, u256=int, Address=str.lower)
spec = importlib.util.spec_from_file_location("dock_relay", "contracts/dock_relay.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class DispatchTests(unittest.TestCase):
    def setUp(self):
        self.owner, self.nominee = "0x" + "a"*40, "0x" + "b"*40
        gl.message.sender_address = self.owner
        gl.eq_principle.strict_eq = lambda fn: fn()
        self.app = module.DockRelay()
        self.app.dispatches, self.app.references = {}, {}
        self.app.open_dispatch("Morning ride", self.nominee, "one,two", 4, "1"*32)

    def feed(self, stations, status=200):
        gl.nondet.web.get = lambda _: types.SimpleNamespace(
            status=status, body=json.dumps({"data":{"stations": stations}})
        )

    def station(self, station_id, count, renting=1):
        return dict(station_id=station_id, num_bikes_available=count, is_installed=1, is_renting=renting)

    def get(self):
        return json.loads(self.app.get_dispatch(1))

    def test_handoff_with_fallback(self):
        self.feed([self.station("one", 3), self.station("two", 5)])
        self.app.resolve(1)
        self.assertEqual(self.get()["selected"],"two")
        gl.message.sender_address = self.nominee
        self.app.accept(1)
        self.assertEqual(self.get()["accepted_by"],self.nominee)
        with self.assertRaisesRegex(RuntimeError, "NO_OPEN_ASSIGNMENT"):
            self.app.accept(1)

    def test_paused_route(self):
        self.feed([self.station("one", 4, 0), self.station("two", 3)])
        self.app.resolve(1)
        self.assertEqual(self.get()["status"],"HELD")
        self.assertEqual(self.get()["findings"],["UNAVAILABLE","INSUFFICIENT"])

    def test_owner_and_recipient_boundaries(self):
        with self.assertRaisesRegex(RuntimeError,"RECIPIENT_ONLY"):
            self.app.accept(1)
        gl.message.sender_address=self.nominee
        with self.assertRaisesRegex(RuntimeError,"LEADER_ONLY"):
            self.app.resolve(1)
        with self.assertRaisesRegex(RuntimeError,"NO_OPEN_ASSIGNMENT"):
            self.app.accept(1)
        self.assertEqual(self.get()["status"],"PENDING")

    def test_missing_or_unavailable_source(self):
        for status, reason in ((200,"FEED_INCOMPLETE_OR_INVALID"), (503,"FEED_UNAVAILABLE")):
            self.feed([],status)
            with self.assertRaisesRegex(RuntimeError, reason):
                self.app.resolve(1)
            self.assertEqual(self.get()["status"],"PENDING")

    def test_consensus_disagreement_keeps_pending(self):
        def no_consensus(_):
            raise RuntimeError("simulated dissent")
        gl.eq_principle.strict_eq = no_consensus
        with self.assertRaisesRegex(RuntimeError,"dissent"):
            self.app.resolve(1)
        self.assertEqual(self.get()["status"],"PENDING")

    def test_reference_is_idempotent(self):
        with self.assertRaisesRegex(RuntimeError, "DISPATCH_ALREADY_OPEN"):
            self.app.open_dispatch("Morning ride",self.nominee,"one,two",4,"1"*32)
        self.assertEqual(self.app.count(),1)
        self.assertEqual(self.app.lookup(self.owner,"1"*32),1)
