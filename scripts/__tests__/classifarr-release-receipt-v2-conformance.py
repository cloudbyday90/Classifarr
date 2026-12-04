# Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0
"""Independent offline v2 conformance checks using Python and OpenSSL."""

import json
from pathlib import Path
from runpy import run_path
import unittest


directory = Path(__file__).parent
v1 = run_path(str(directory / "classifarr-release-receipt-conformance.py"))
decode64, digest, check_signature = (v1[name] for name in ("decode64", "digest", "check_signature"))
fields, matches, instant, observation = (v1[name] for name in ("fields", "matches", "timestamp", "observation"))
SCHEMA = "classifarr.release-receipt.v2"
BINDING = ("publisher", "releaseId", "purpose", "sourceRevision", "operation", "target", "requested")
IDENTITY = ("publisher", "releaseId", "operation", "target")
COMMON = (*BINDING, "schema", "phase", "attemptId", "operationId", "issuedAt", "predecessor")
EXTRA = {"intent": (), "write_started": ("beforeDigest", "before"),
         "result": ("outcome", "reason", "observedDigest", "after")}
LABEL = r"[a-z][a-z0-9_-]{0,63}"
DIGEST = r"sha256:[a-f0-9]{64}"
HOST_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
REPO_PART = r"[a-z0-9]+(?:(?:[.]|_{1,2}|-+)[a-z0-9]+)*"


def require(condition):
    if not condition:
        raise ValueError("Receipt failed v2 conformance")


def distinct_pairs(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result)
        result[key] = value
    return result


def decode(raw):
    require(isinstance(raw, bytes) and 0 < len(raw) <= 8192)
    return json.loads(raw.decode("utf-8"), object_pairs_hook=distinct_pairs)


def canonical(value):
    # Called only on the validated profile with fixed ASCII member names.
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def opaque(value):
    if not isinstance(value, str) or not value or len(value) > 256:
        return False
    for char in value:
        point = ord(char)
        if (point < 0x20 or 0x7f <= point <= 0x9f or 0xd800 <= point <= 0xdfff
                or 0xfdd0 <= point <= 0xfdef or (point & 0xffff) >= 0xfffe):
            return False
    return len(value.encode("utf-8")) <= 256


def authority(value):
    if not isinstance(value, str) or len(value) > 259:
        return False
    host, separator, port = value.partition(":")
    labels = host.split(".")
    return (len(host) <= 253 and matches(r"[a-z].*", labels[-1])
            and all(matches(HOST_LABEL, label) for label in labels)
            and (not separator or (matches(r"[1-9][0-9]{0,4}", port) and int(port) <= 65535 and port != "443")))


def validate_binding(binding):
    require(fields(binding, BINDING))
    publisher, target, requested = binding["publisher"], binding["target"], binding["requested"]
    require(fields(publisher, ("instance", "repositoryId")) and matches(LABEL, publisher["instance"])
            and opaque(publisher["repositoryId"]) and opaque(binding["releaseId"]) and opaque(binding["sourceRevision"])
            and matches(LABEL, binding["purpose"]) and binding["operation"] in ("promote_alias", "publish_version_tag"))
    require(fields(target, ("authority", "repository", "tag")) and authority(target["authority"])
            and isinstance(target["repository"], str) and len(target["repository"]) <= 255
            and all(matches(REPO_PART, part) for part in target["repository"].split("/"))
            and matches(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}", target["tag"]))
    require(fields(requested, ("index", "amd64", "arm64")) and all(matches(DIGEST, value) for value in requested.values()))


def signed_payload(raw, phase, trust):
    env = decode(raw)
    require(fields(env, ("issuer", "keyId", "payload", "signature")) and matches(LABEL, env["issuer"])
            and matches(DIGEST, env["keyId"]) and matches(r"[A-Za-z0-9_-]{86}", env["signature"]))
    value = env["payload"]
    require(fields(value, (*COMMON, *EXTRA[phase])) and value["schema"] == SCHEMA and value["phase"] == phase)
    binding = {key: value[key] for key in BINDING}
    validate_binding(binding)
    identity = canonical({name: value[name] for name in IDENTITY})
    require(value["operationId"] == digest(b"classifarr.release-receipt.operation.v2\0" + identity))
    require(matches(r"[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}", value["attemptId"]))
    require(value["predecessor"] is None if phase == "intent" else matches(DIGEST, value["predecessor"]))
    if phase == "write_started":
        require(value["beforeDigest"] == "absent" or matches(DIGEST, value["beforeDigest"]))
        observation(value["before"])
    if phase == "result":
        if value["outcome"] == "unconfirmed":
            require(value["reason"] == "verification_unavailable" and value["observedDigest"] is None and value["after"] is None)
        else:
            require((value["outcome"], value["reason"]) in (("verified", None), ("unchanged", "no_digest_change"))
                    and value["observedDigest"] == value["requested"]["index"])
            observation(value["after"])

    require(canonical(env) == raw)
    require(trust["expectedBinding"] == binding)
    require(trust["enrollment"] == {"issuer": env["issuer"], **{name: value[name] for name in ("publisher", "target", "purpose")}})
    issued = instant(value["issuedAt"])
    require(instant(trust["notBefore"]) <= issued <= min(instant(trust["notAfter"]), instant(trust["now"])))
    public_key = decode64(trust["publicKeySpki"])
    prefix = v1["ED25519_SPKI_PREFIX"]
    require(public_key.startswith(prefix) and len(public_key) == len(prefix) + 32 and digest(public_key) == env["keyId"])
    signature = decode64(env["signature"])
    require(len(signature) == 64)
    signable = canonical({name: env[name] for name in ("issuer", "keyId", "payload")})
    check_signature(signature, SCHEMA.encode("ascii") + b"\0" + signable, public_key)
    return value


def verify_v2(wires, trust):
    require(1 <= len(wires) <= 3)
    values, hashes = [], []
    for raw, phase in zip(wires, EXTRA):
        value = signed_payload(raw, phase, trust)
        require(value["predecessor"] == (hashes[-1] if hashes else None))
        if values:
            previous = values[-1]
            require(value["attemptId"] == previous["attemptId"] and previous["issuedAt"] <= value["issuedAt"])
        values.append(value)
        hashes.append(digest(raw))
    disposition = "intent_only"
    if len(values) > 1:
        disposition = "unknown"
        v1["check_observation_window"](values[1]["before"], values[0], values[1])
    if len(values) == 3 and values[2]["outcome"] != "unconfirmed":
        started, result = values[1:]
        v1["check_observation_window"](result["after"], started, result)
        changed = started["beforeDigest"] != result["observedDigest"]
        require(changed == (result["outcome"] == "verified"))
        disposition = "unchanged" if not changed else "measured_transition" if started["before"] and result["after"] else "measurement_gap"
    return values[0]["operationId"], hashes, disposition


def verify_versioned(wires, v1_trust=None, v2_trust=None):
    require(1 <= len(wires) <= 3)
    env = decode(wires[0])
    require(isinstance(env, dict) and isinstance(env.get("payload"), dict))
    schema = env["payload"].get("schema")
    if schema == v1["SCHEMA"]:
        require(v1_trust is not None)
        return v1["verify_sequence"](wires, v1_trust)
    require(schema == SCHEMA and v2_trust is not None)
    return verify_v2(wires, v2_trust)


class ReceiptV2Conformance(unittest.TestCase):
    def setUp(self):
        self.raw = (directory.parent / "fixtures/classifarr-release-receipt-v2.json").read_bytes()
        self.corpus = json.loads(self.raw)

    def wire(self, name):
        return decode64(self.corpus["envelopes"][name]["wire"])

    def trust(self, subject="primary", case=None):
        fixture = self.corpus
        selected = fixture["subjects"][subject]
        case = case or {}
        return {**{name: fixture[name] for name in ("publicKeySpki", "notBefore", "notAfter", "now")},
                "expectedBinding": selected["expectedBinding"], "now": case.get("now", fixture["now"]),
                "enrollment": {**selected["enrollment"], **case.get("enrollmentOverride", {})}}

    def test_pinned_corpus(self):
        self.assertEqual(digest(self.raw), "sha256:cf3e7778f44ead5e45b1cfe7a3fe0b28d4a660a9bbb9b2c86a07d756e905266a")
        self.assertEqual(digest(decode64(self.corpus["publicKeySpki"])), self.corpus["keyId"])
        for name, record in self.corpus["envelopes"].items():
            self.assertEqual(digest(self.wire(name)), record["hash"], name)

        for case in self.corpus["cases"]:
            with self.subTest(name=case["name"]):
                wires = [self.wire(name) for name in case["records"]]
                trust = self.trust(case["subject"], case)
                if case["disposition"] is None:
                    with self.assertRaises(ValueError):
                        verify_versioned(wires, v2_trust=trust)
                else:
                    self.assertEqual(verify_versioned(wires, v2_trust=trust), (
                        self.corpus["subjects"][case["subject"]]["operationId"],
                        [self.corpus["envelopes"][name]["hash"] for name in case["records"]], case["disposition"],
                    ))

    def test_v1_control_and_mixed_versions(self):
        old = json.loads((directory.parent / "fixtures/classifarr-release-receipt-v1.json").read_bytes())
        names = ("intent", "started", "result")
        legacy = [decode64(old["envelopes"][name]["wire"]) for name in names]
        self.assertEqual(verify_versioned(legacy, v1_trust=old["trust"], v2_trust=self.trust()), (
            old["operationId"], [old["envelopes"][name]["hash"] for name in names], "measured_transition",
        ))
        for mixed in ([legacy[0], self.wire("started")], [self.wire("intent"), legacy[1]]):
            with self.assertRaises(ValueError):
                verify_versioned(mixed, v1_trust=old["trust"], v2_trust=self.trust())
        with self.assertRaises(ValueError):
            verify_v2([self.wire(name) for name in (*names, "result")], self.trust())


if __name__ == "__main__":
    unittest.main()
