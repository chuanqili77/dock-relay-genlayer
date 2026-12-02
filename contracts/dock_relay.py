# { "Depends": "py-genlayer:1jb45aa8ynh2a9c9xn3b7qqh8sm5q93hwfp7jqmwsfhh8jpz09h6" }
from genlayer import *
import json
import re

SOURCE = "https://gbfs.citibikenyc.com/gbfs/en/station_status.json"
STATION_ID = r"[a-zA-Z0-9-]{1,64}"


def classify(source, ids, minimum):
    records = {}
    for item in source["data"]["stations"]:
        key = item["station_id"]
        if key in ids:
            if key in records:
                raise ValueError("duplicate station")
            count = item["num_bikes_available"]
            renting = item["is_renting"]
            installed = item["is_installed"]
            if type(count) is not int or count < 0 or renting not in (0, 1) or installed not in (0, 1):
                raise ValueError("invalid station")
            records[key] = "UNAVAILABLE" if not renting or not installed else (
                "READY" if count >= minimum else "INSUFFICIENT"
            )
    if len(records) != len(ids):
        raise ValueError("missing station")
    return json.dumps([records[key] for key in ids])


class DockRelay(gl.Contract):
    sequence: u256
    dispatches: TreeMap[u256, str]
    references: TreeMap[str, u256]

    def __init__(self):
        self.sequence = u256(0)

    @gl.public.view
    def count(self) -> int:
        return int(self.sequence)

    @gl.public.view
    def get_dispatch(self, ticket: int) -> str:
        return self.dispatches.get(u256(ticket), "") if ticket >= 0 else ""

    @gl.public.view
    def lookup(self, owner: str, reference: str) -> int:
        return int(self.references.get(owner.lower() + ":" + reference, u256(0)))

    @gl.public.write
    def open_dispatch(self, label: str, recipient: str, stations: str, minimum: int, reference: str) -> None:
        ids = stations.split(",")
        owner = gl.message.sender_address
        if not re.fullmatch(r"[0-9a-f]{32}", reference):
            raise gl.vm.UserError("INVALID_REFERENCE")
        key = str(owner).lower() + ":" + reference
        if key in self.references:
            raise gl.vm.UserError("DISPATCH_ALREADY_OPEN")
        if not 2 <= len(ids) <= 4 or len(set(ids)) != len(ids) or any(not re.fullmatch(STATION_ID, id_) for id_ in ids):
            raise gl.vm.UserError("INVALID_STATIONS")
        if not 1 <= minimum <= 20 or not 3 <= len(label.strip()) <= 64:
            raise gl.vm.UserError("INVALID_DISPATCH")
        if not re.fullmatch(r"0x[0-9a-fA-F]{40}", recipient) or int(recipient, 16) == 0 or Address(recipient) == owner:
            raise gl.vm.UserError("INVALID_RECIPIENT")
        record = {"label": label.strip(), "owner": str(owner), "recipient": recipient.lower(),
                  "stations": ids, "minimum": minimum, "status": "PENDING",
                  "findings": [], "selected": "", "accepted_by": ""}
        self.sequence = u256(int(self.sequence) + 1)
        self.dispatches[self.sequence] = json.dumps(record)
        self.references[key] = self.sequence

    @gl.public.write
    def resolve(self, ticket: int) -> None:
        record = self._load(ticket)
        if Address(record["owner"]) != gl.message.sender_address:
            raise gl.vm.UserError("LEADER_ONLY")
        if record["status"] != "PENDING":
            raise gl.vm.UserError("ALREADY_RESOLVED")
        ids = record["stations"]
        minimum = record["minimum"]

        def observe():
            response = gl.nondet.web.get(SOURCE)
            if response.status != 200:
                raise gl.vm.UserError("FEED_UNAVAILABLE")
            try:
                return classify(json.loads(response.body), ids, minimum)
            except (ValueError, KeyError, TypeError):
                raise gl.vm.UserError("FEED_INCOMPLETE_OR_INVALID")

        result = gl.eq_principle.strict_eq(observe)
        findings = json.loads(result)
        record["findings"] = findings
        for index, outcome in enumerate(findings):
            if outcome == "READY":
                record["selected"] = ids[index]
                break
        record["status"] = "ASSIGNED" if record["selected"] else "HELD"
        self.dispatches[u256(ticket)] = json.dumps(record)

    @gl.public.write
    def accept(self, ticket: int) -> None:
        record = self._load(ticket)
        sender = gl.message.sender_address
        if Address(record["recipient"]) != sender:
            raise gl.vm.UserError("RECIPIENT_ONLY")
        if record["status"] != "ASSIGNED":
            raise gl.vm.UserError("NO_OPEN_ASSIGNMENT")
        record["status"] = "ACCEPTED"
        record["accepted_by"] = str(sender)
        self.dispatches[u256(ticket)] = json.dumps(record)

    def _load(self, ticket: int):
        if ticket < 1 or u256(ticket) not in self.dispatches:
            raise gl.vm.UserError("UNKNOWN_DISPATCH")
        return json.loads(self.dispatches[u256(ticket)])
