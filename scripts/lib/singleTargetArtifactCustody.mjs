/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { KeyObject } from 'node:crypto';
import { canonicalV2, hasV2Fields, isV2Digest } from './classifarrReleaseReceiptV2Contract.mjs';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { decodeCopyJson, digestBytes } from './localStagingRegistry.mjs';
import { openPublisherSqliteCustody } from './publisherSqliteCustody.mjs';
import { verifyStagedPublisherArtifact } from './releaseStagingCopy.mjs';

const bundleSchema = 'classifarr.synthetic-oci-bundle.v1';
const maxBundle = 1024 * 1024;
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/u;
const exact = (value, pattern) => typeof value === 'string' && pattern.exec(value)?.[0] === value;
const stageKey = ({ source, buildAttemptId, build }) => digestBytes(canonicalV2({ source, buildAttemptId, build }));
const schema = `CREATE TABLE staged (
  id TEXT PRIMARY KEY, bundle BLOB, reason TEXT CHECK (reason IN ('artifact_unavailable', 'artifact_unverified')),
  CHECK (bundle IS NOT NULL OR reason IS NOT NULL)
) STRICT`;

function archiveBytes(bytes, digest) {
  requireReceipt(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= maxBundle &&
    digestBytes(bytes) === digest, 'The synthetic transport digest differs.');
  return Buffer.from(bytes);
}

function decodeArchive(bytes, { build, root, sourceProof, sourceKey }) {
  const bundle = decodeCopyJson(bytes);
  requireReceipt(hasV2Fields(bundle, ['schema', 'blobs']) && bundle.schema === bundleSchema && Array.isArray(bundle.blobs) &&
    bundle.blobs.length > 0 && bundle.blobs.length <= 64, 'Invalid synthetic OCI transport bundle.');
  const blobs = new Map();
  for (const blob of bundle.blobs) {
    requireReceipt(hasV2Fields(blob, ['digest', 'bytes']) && isV2Digest(blob.digest) &&
      !blobs.has(blob.digest) && typeof blob.bytes === 'string', 'Invalid synthetic OCI transport entry.');
    const body = Buffer.from(blob.bytes, 'base64');
    requireReceipt(body.length > 0 && body.toString('base64') === blob.bytes && digestBytes(body) === blob.digest,
      'Synthetic OCI bundle contains inexact bytes.');
    blobs.set(blob.digest, body);
  }
  function read(digest) {
    const body = blobs.get(digest);
    requireReceipt(body, 'The synthetic OCI bundle is incomplete.');
    return Buffer.from(body);
  }
  return { root, sourceProof, sourceKey, registry: {
    name: build.stagingRepository,
    manifest: async digest => ({ bytes: read(digest) }),
    blob: async descriptor => read(descriptor.digest),
    referrers: async digest => digest === root.digest ? [sourceProof] : [],
  } };
}

function indexedPins(pins) {
  requireReceipt(Array.isArray(pins) && pins.length > 0 && pins.length <= 50, 'Expected bounded synthetic artifact pins.');
  const entries = new Map();
  for (const { locator, build, root, sourceProof, sourceKey } of pins) {
    requireReceipt(hasV2Fields(locator, ['source', 'buildAttemptId', 'runId', 'runAttempt', 'artifactId', 'transportDigest']) &&
      [locator.buildAttemptId, locator.runId, locator.runAttempt, locator.artifactId].every(id => exact(id, idPattern)) &&
      isV2Digest(locator.transportDigest) && root?.digest === build?.requested?.index &&
      sourceProof?.digest === build?.attestationDigest && sourceKey instanceof KeyObject &&
      sourceKey.type === 'public' && sourceKey.asymmetricKeyType === 'ed25519', 'Invalid staged artifact pin.');
    const key = stageKey({ ...locator, build });
    requireReceipt(!entries.has(key), 'Duplicate staged artifact pin.');
    const publicDer = sourceKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const binding = digestBytes(canonicalV2({ key, locator, root, sourceProof, publicDer }));
    entries.set(key, { ...structuredClone({ locator, build, root, sourceProof }), sourceKey, binding });
  }
  return entries;
}

/** Private, local custody for synthetic artifact bytes. The provider sees only enrolled locators. */
export function openSingleTargetArtifactCustody({ path, witnessPath, pins, provider, initialize = false }) {
  requireReceipt(typeof provider?.read === 'function', 'Expected synthetic artifact custody.');
  const entries = indexedPins(pins);
  const fingerprint = digestBytes(canonicalV2({ schema: bundleSchema, pins: [...entries.values()].map(pin => pin.binding).sort() }));
  const { db, transaction, record, close } = openPublisherSqliteCustody({
    queuePath: path, witnessPath, initialize, fingerprint, schema,
  });

  const read = key => db.prepare('SELECT bundle, reason FROM staged WHERE id = ?').get(key);
  function unavailable(reason) {
    throw Object.assign(new Error('Synthetic artifact custody is held.'), { code: reason });
  }
  function held(key, reason, invalidate = false) {
    transaction(current => {
      const changed = db.prepare(`INSERT INTO staged VALUES (?, NULL, ?)
        ON CONFLICT (id) DO UPDATE SET reason = excluded.reason WHERE staged.reason IS NULL AND ? = 1`)
        .run(key, reason, Number(invalidate));
      if (changed.changes === 1) record(current, { artifact: key, held: reason });
    });
    return unavailable(reason);
  }
  function pinFor({ request: { source, subject }, build }) {
    return entries.get(stageKey({ source, buildAttemptId: subject.buildAttemptId, build }));
  }

  return {
    status(approval) {
      const pin = pinFor(approval);
      if (!pin) return { state: 'held', reason: 'artifact_unenrolled' };
      return transaction(() => {
        const row = db.prepare('SELECT bundle IS NOT NULL AS present, reason FROM staged WHERE id = ?').get(pin.binding);
        if (row?.reason) return { state: 'held', reason: row.reason };
        return { state: row?.present ? 'staged' : 'waiting' };
      }, { write: false });
    },
    async get(name, approval) {
      const pin = pinFor(approval);
      requireReceipt(pin, 'There is no independently enrolled synthetic artifact.');
      requireReceipt(name === `${pin.build.stagingRepository}@${pin.build.requested.index}`,
        'The synthetic staged artifact address differs.');
      const { binding } = pin;
      const saved = transaction(() => read(binding), { write: false });
      if (saved?.reason) return unavailable(saved.reason);
      let bytes;
      if (saved?.bundle) {
        bytes = Buffer.from(saved.bundle);
      } else {
        let supplied;
        try {
          supplied = await provider.read(structuredClone(pin.locator));
        } catch {
          return held(binding, 'artifact_unavailable');
        }
        if (supplied === null) return held(binding, 'artifact_unavailable');
        try {
          requireReceipt(hasV2Fields(supplied, ['locator', 'bytes']) &&
            canonicalV2(supplied.locator) === canonicalV2(pin.locator), 'The provider resolved a different artifact.');
          bytes = archiveBytes(supplied.bytes, pin.locator.transportDigest);
        } catch {
          return held(binding, 'artifact_unverified');
        }
      }
      let stage;
      try {
        stage = decodeArchive(archiveBytes(bytes, pin.locator.transportDigest), pin);
        await verifyStagedPublisherArtifact(pin.build, stage);
      } catch {
        return held(binding, 'artifact_unverified', Boolean(saved?.bundle));
      }
      transaction(current => {
        if (!saved) {
          const result = db.prepare('INSERT INTO staged VALUES (?, ?, NULL) ON CONFLICT (id) DO NOTHING').run(binding, bytes);
          if (result.changes === 1) record(current, { staged: binding, digest: pin.locator.transportDigest });
        }
        const committed = read(binding);
        requireReceipt(committed?.bundle && !committed.reason && bytes.equals(Buffer.from(committed.bundle)),
          'The verified artifact was not durably staged.');
      }, { write: !saved });
      return stage;
    },
    close,
  };
}
