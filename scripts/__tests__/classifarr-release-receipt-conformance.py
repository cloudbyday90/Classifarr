# Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0
"""Independent offline v1 conformance checks using Python and OpenSSL."""

import base64
from datetime import datetime
import hashlib
import json
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch


SCHEMA = "classifarr.release-receipt.v1"
BINDING = ("publisherRepository", "publisherRepositoryId", "releaseId",
           "sourceRevision", "operation", "target", "requested")
IDENTITY = ("publisherRepositoryId", "releaseId", "operation", "target")
COMMON = (*BINDING, "schema", "phase", "attemptId", "operationId", "issuedAt", "predecessor")
EXTRA = {
    "intent": (),
    "write_started": ("beforeDigest", "before"),
    "result": ("outcome", "reason", "observedDigest", "after"),
}
DIGEST = r"sha256:[a-f0-9]{64}"
UINT_MAX = 18446744073709551615
ED25519_SPKI_PREFIX = bytes.fromhex("302a300506032b6570032100")


def require(condition):
    if not condition:
        raise ValueError("Receipt failed v1 conformance")


def matches(pattern, value):
    return isinstance(value, str) and re.fullmatch(pattern, value) is not None


def fields(value, names):
    return isinstance(value, dict) and value.keys() == set(names)


def canonical(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=True, separators=(",", ":")).encode("ascii")


def digest(value):
    return "sha256:" + hashlib.sha256(value).hexdigest()


def decode64(value):
    require(matches(r"[A-Za-z0-9_-]+", value))
    decoded = base64.b64decode(value + "=" * (-len(value) % 4), altchars=b"-_", validate=True)
    require(base64.urlsafe_b64encode(decoded).rstrip(b"=").decode("ascii") == value)
    return decoded


def timestamp(value):
    require(matches(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z", value))
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    require(parsed.isoformat(timespec="milliseconds").replace("+00:00", "Z") == value)
    return parsed


def uint64(value, minimum):
    return matches(r"0|[1-9][0-9]{0,19}", value) and minimum <= int(value) <= UINT_MAX


def observation(value):
    if value is not None:
        require(fields(value, ("count", "observedAt")) and uint64(value["count"], 0))
        timestamp(value["observedAt"])


def check_binding(payload):
    target, requested = payload["target"], payload["requested"]
    publisher = r"[a-z0-9][a-z0-9_.-]{0,99}"
    hub = r"[a-z0-9](?:[a-z0-9_.-]{0,98}[a-z0-9])?"
    require(matches(publisher + "/" + publisher, payload["publisherRepository"])
            and uint64(payload["publisherRepositoryId"], 1) and uint64(payload["releaseId"], 1)
            and matches(r"[a-f0-9]{40}", payload["sourceRevision"])
            and payload["operation"] in ("promote_alias", "publish_version_tag")
            and fields(target, ("registry", "repository", "tag")) and target["registry"] == "docker.io"
            and matches(hub + "/" + hub, target["repository"])
            and matches(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}", target["tag"])
            and fields(requested, ("index", "amd64", "arm64"))
            and all(matches(DIGEST, value) for value in requested.values()))


def check_payload(payload, phase):
    require(fields(payload, (*COMMON, *EXTRA[phase])) and payload["phase"] == phase and payload["schema"] == SCHEMA)
    check_binding(payload)
    require(matches(r"[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}",
                    payload["attemptId"]))
    identity = canonical({name: payload[name] for name in IDENTITY})
    require(payload["operationId"] == digest(b"classifarr.release-receipt.operation.v1\0" + identity))
    if phase == "write_started":
        require(payload["beforeDigest"] == "absent" or matches(DIGEST, payload["beforeDigest"]))
        observation(payload["before"])
    if phase == "result":
        if payload["outcome"] == "unconfirmed":
            require(payload["reason"] == "verification_unavailable"
                    and payload["observedDigest"] is None and payload["after"] is None)
        else:
            require((payload["outcome"], payload["reason"]) in (("verified", None), ("unchanged", "no_digest_change"))
                    and payload["observedDigest"] == payload["requested"]["index"])
            observation(payload["after"])


def check_signature(signature, message, public_key):
    # OpenSSL verifies pure Ed25519. Inputs use only a disposable directory.
    with TemporaryDirectory() as scratch:
        work = Path(scratch)
        for name, content in (("public.der", public_key), ("message", message), ("signature", signature)):
            (work / name).write_bytes(content)
        result = subprocess.run(("openssl", "pkeyutl", "-verify", "-pubin", "-keyform", "DER",
                                 "-inkey", "public.der", "-rawin", "-in", "message", "-sigfile", "signature"),
                                cwd=work, timeout=5, capture_output=True, check=False)
        require(result.returncode == 0)


def check_record(raw, phase, trust, public_key):
    require(0 < len(raw) <= 8192)
    envelope = json.loads(raw.decode("ascii"))
    require(fields(envelope, ("keyId", "payload", "signature")))
    payload = envelope["payload"]
    check_payload(payload, phase)
    require(canonical(envelope) == raw and envelope["keyId"] == digest(public_key))
    signature = decode64(envelope["signature"])
    require(len(signature) == 64)
    signable = canonical({"keyId": envelope["keyId"], "payload": payload})
    check_signature(signature, SCHEMA.encode("ascii") + b"\0" + signable, public_key)
    issued_at = timestamp(payload["issuedAt"])
    require(timestamp(trust["notBefore"]) <= issued_at <= min(timestamp(trust["notAfter"]), timestamp(trust["now"])))
    require({name: payload[name] for name in BINDING} == trust["expectedBinding"])
    return payload


def check_observation_window(value, previous, current):
    if value is not None:
        require(previous["issuedAt"] <= value["observedAt"] <= current["issuedAt"])


def verify_sequence(wires, trust):
    require(1 <= len(wires) <= 3)
    public_key = decode64(trust["publicKeySpki"])
    require(len(public_key) == len(ED25519_SPKI_PREFIX) + 32
            and public_key.startswith(ED25519_SPKI_PREFIX) and digest(public_key) == trust["keyId"])
    payloads, hashes = [], []
    for raw, phase in zip(wires, EXTRA):
        payload = check_record(raw, phase, trust, public_key)
        require(payload["predecessor"] == (hashes[-1] if hashes else None))
        if payloads:
            previous = payloads[-1]
            require(previous["attemptId"] == payload["attemptId"] and previous["issuedAt"] <= payload["issuedAt"])
        payloads.append(payload)
        hashes.append(digest(raw))
    disposition = "intent_only"
    if len(payloads) > 1:
        intent, started = payloads[:2]
        check_observation_window(started["before"], intent, started)
        disposition = "unknown"
    if len(payloads) == 3 and payloads[2]["outcome"] != "unconfirmed":
        result = payloads[2]
        check_observation_window(result["after"], started, result)
        changed = started["beforeDigest"] != result["observedDigest"]
        require(changed == (result["outcome"] == "verified"))
        disposition = "unchanged"
        if changed:
            disposition = "measured_transition" if started["before"] and result["after"] else "measurement_gap"
    return payloads[0]["operationId"], hashes, disposition


class ClassifarrReleaseReceiptConformance(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        path = Path(__file__).parent.parent / "fixtures/classifarr-release-receipt-v1.json"
        cls.fixture = json.loads(path.read_bytes())

    def test_shared_corpus(self):
        fixture = self.fixture
        records = fixture["envelopes"]
        wires = {}
        for name, record in records.items():
            wires[name] = (b" " * record["repeatSpace"] if "repeatSpace" in record else decode64(record["wire"]))
            self.assertEqual(digest(wires[name]), record["hash"], name)
        for case in fixture["cases"]:
            with self.subTest(case=case["name"]):
                sequence = [wires[name] for name in case["records"]]
                expected = fixture["bindings"][case["binding"]] if "binding" in case else {
                    "expectedBinding": fixture["trust"]["expectedBinding"], "operationId": fixture["operationId"],
                }
                trust = {**fixture["trust"], "expectedBinding": expected["expectedBinding"]}
                if case["disposition"] is None:
                    with self.assertRaises(ValueError):
                        verify_sequence(sequence, trust)
                else:
                    self.assertEqual(verify_sequence(sequence, trust), (
                        expected["operationId"], [records[name]["hash"] for name in case["records"]], case["disposition"],
                    ))

    def test_wrong_key_algorithm(self):
        # RFC 8032 Ed448 public test key in DER SubjectPublicKeyInfo.
        ed448 = bytes.fromhex("3043300506032b6571033a00"
                              "5fd7449b59b461fd2ce787ec616ad46a1da1342485a70e1f8a0ea75d80e96778"
                              "edf124769b46c7061bd6783df1e50f6cd1fa1abeafe8256180")
        encoded = base64.urlsafe_b64encode(ed448).rstrip(b"=").decode("ascii")
        raw = decode64(self.fixture["envelopes"]["intent"]["wire"])
        # Supply a matching key ID in the input and trust. Reject the algorithm
        # before checking the signature made with the original fixture key.
        envelope = json.loads(raw)
        envelope["keyId"] = digest(ed448)
        trust = {**self.fixture["trust"], "publicKeySpki": encoded, "keyId": digest(ed448)}
        with patch(f"{__name__}.check_signature", side_effect=AssertionError("Algorithm checked too late")):
            with self.assertRaises(ValueError):
                verify_sequence([canonical(envelope)], trust)

    def test_repeat_verification(self):
        envelopes = self.fixture["envelopes"]
        sequence = [decode64(envelopes[name]["wire"]) for name in ("intent", "started", "result")]
        first = verify_sequence(sequence, self.fixture["trust"])
        self.assertEqual(verify_sequence(sequence, self.fixture["trust"]), first)

    def test_noncanonical_member_and_invalid_utf8(self):
        raw = decode64(self.fixture["envelopes"]["intent"]["wire"])
        trust = self.fixture["trust"]
        marker = b'"phase":"intent"'
        duplicate = raw.replace(marker, b'"phase":"intent","ph\\u0061se":"intent"', 1)
        malformed = raw.replace(marker, b'"phase":"\xffntent"', 1)
        self.assertNotEqual(duplicate, raw)
        self.assertNotEqual(malformed, raw)
        self.assertEqual(json.loads(duplicate), json.loads(raw))
        for envelope in (duplicate, malformed):
            with self.assertRaises(ValueError):
                verify_sequence([envelope], trust)
        self.assertEqual(verify_sequence([raw], trust)[1], [self.fixture["envelopes"]["intent"]["hash"]])


if __name__ == "__main__":
    unittest.main()
