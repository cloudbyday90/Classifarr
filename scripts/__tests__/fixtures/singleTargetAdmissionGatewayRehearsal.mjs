/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createSingleTargetRequestVerifier } from '../../lib/singleTargetPublisherRequest.mjs';
import { enrollAliasAdmission, pinAliasAdmission } from './singleTargetAdmissionAuthority.mjs';
import { authorityReader, authoritySubmitter, provisionAdmissionAuthority } from './singleTargetAdmissionAuthoritySchema.mjs';
import { decodeCustodyCommitInput } from './singleTargetCustodyCommitEvidence.mjs';
import { admissionReaderUid, admissionSubmitterUid, coordinatorUid, gatewayUid, localForkOptions, receive,
  supervisorDirectory } from './singleTargetSupervisorIdentity.mjs';

function actor(name, uid) {
  const child = fork(new URL(`./${name}.mjs`, import.meta.url), [], { ...localForkOptions, uid, gid: gatewayUid });
  return { child, exited: once(child, 'close') };
}

export async function prepareAdmissionGateway({ root, details, checkpoint, password, allowReadBarrier = false }) {
  const { Client } = createRequire(new URL('../../../server/package.json', import.meta.url))('pg');
  const { enrollments, wire } = decodeCustodyCommitInput(details.completionRequests, details.promotionWire);
  const verifier = createSingleTargetRequestVerifier(enrollments);
  const pin = pinAliasAdmission({ authority: randomUUID(), verifier, wire, previousHead: checkpoint.head });
  assert.equal(pin.scope.registry, checkpoint.registry);
  assert.equal(pin.scope.enrollment, checkpoint.config);
  const socketPath = join(supervisorDirectory(root, 'admission-reader', admissionReaderUid, gatewayUid, 0o2750), 'read.sock');
  const projectionPath = join(supervisorDirectory(root, 'admission-projection', coordinatorUid, gatewayUid, 0o2750), 'queue.sqlite');
  const admission = { socketPath, projectionPath, pin: { ...pin, wire: pin.wire.toString('base64') } };
  const connection = { host: '127.0.0.1', port: 5432, database: 'alias_fixture', connectionTimeoutMillis: 900,
    query_timeout: 1100, options: '-c statement_timeout=900 -c lock_timeout=700' };
  const admin = new Client({ ...connection, user: 'alias_fixture', password });
  const submitter = { ...connection, user: authoritySubmitter, password: randomUUID() };
  const reader = { ...connection, user: authorityReader, password: randomUUID() };
  await admin.connect();
  try {
    await provisionAdmissionAuthority(admin, submitter.password, reader.password);
    await Promise.all(['alias_fixture', authoritySubmitter, authorityReader].map(async user => {
      const untrusted = new Client({ ...connection, user, password: randomUUID() });
      try { await assert.rejects(untrusted.connect(), { code: '28P01' }); }
      finally { await untrusted.end(); }
    }));
    await enrollAliasAdmission(admin, pin);
    const broker = actor('singleTargetAdmissionReaderProcess', admissionReaderUid);
    assert.deepEqual(await receive(broker.child, { socketPath, connection: reader, pin: admission.pin, allowReadBarrier }), { listening: true });

    async function project(action) {
      const projector = actor('singleTargetAdmissionProjectorProcess', coordinatorUid);
      assert.deepEqual(await receive(projector.child, { action, admission }), { completed: action });
      assert.deepEqual(await projector.exited, [0, null]);
    }

    async function commitAfterReplyLoss() {
      const writer = actor('singleTargetAdmissionAuthorityProcess', admissionSubmitterUid);
      const replies = [];
      writer.child.on('message', value => replies.push(value));
      const { authority, previous_head: previousHead } = pin.scope;
      assert.deepEqual(await receive(writer.child, { connection: submitter, authority, previousHead,
        wire: admission.pin.wire, stopAt: 'after-commit' }), { boundary: 'after-commit' });
      assert.ok(writer.child.kill('SIGKILL'));
      assert.deepEqual(await writer.exited, [null, 'SIGKILL']);
      assert.deepEqual(replies, [{ boundary: 'after-commit' }]);
    }

    async function changeDuringRead(request, change) {
      assert.deepEqual(await receive(broker.child, 'arm-read'), { armed: true });
      const barrier = receive(broker.child);
      const pending = request();
      let release = false;
      try {
        const report = await Promise.race([barrier, pending.then(() => assert.fail('The PUT bypassed the admission broker.'))]);
        assert.deepEqual(report, { atReadBarrier: true });
        await change();
        release = true;
      } finally { broker.child.send(release ? 'release-read' : 'cancel-read'); }
      return pending;
    }

    return { admission, commitAfterReplyLoss, project, changeDuringRead, async verify(probes) {
      await probes.assertDenied();
      await commitAfterReplyLoss();
      await probes.assertDenied();
      await project('initialize');
      await project('apply');
      await probes.assertAvailable();
      await admin.query(`ALTER ROLE ${authorityReader} NOLOGIN`);
      try { await probes.assertDenied(); }
      finally { await admin.query(`ALTER ROLE ${authorityReader} LOGIN`); }
      await probes.assertAvailable();

      await project('conflict');
      await probes.assertDenied();
      await project('verify-conflict');
      await project('restore');
      await probes.assertDenied();
      await project('apply');
      await probes.assertAvailable();
    }, async close() {
      try {
        broker.child.send('shutdown');
        assert.deepEqual(await broker.exited, [0, null]);
      } finally { await admin.end(); }
    } };
  } catch (error) {
    await admin.end();
    throw error;
  }
}
