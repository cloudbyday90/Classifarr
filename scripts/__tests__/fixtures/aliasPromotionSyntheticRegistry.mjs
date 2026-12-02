/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createHash } from 'node:crypto';

export const time = '2026-12-02T14:00:00.000Z';
const hash = raw => `sha256:${createHash('sha256').update(raw).digest('hex')}`;
export const hub = 'docker.io/cloudbyday90/classifarr';
export const ghcr = 'ghcr.io/cloudbyday90/classifarr';
const childType = 'application/vnd.oci.image.manifest.v1+json';
const children = ['amd64', 'arm64', 'unknown'].map((arch, i) => {
  const configDigest = `sha256:${String(i).repeat(64)}`;
  const raw = JSON.stringify({ schemaVersion: 2, mediaType: childType, config: { digest: configDigest }, layers: [] });
  return { platform: i === 2 ? 'unknown/unknown' : `linux/${arch}`, manifestDigest: hash(raw), configDigest, raw };
});
const index = JSON.stringify({ schemaVersion: 2, mediaType: 'application/vnd.oci.image.index.v1+json',
  manifests: children.map(({ platform, manifestDigest }) => {
    const [os, architecture] = platform.split('/');
    return { mediaType: childType, digest: manifestDigest, platform: { os, architecture } };
  }) });
const previousIndex = index.replace('"schemaVersion":2', '"schemaVersion":2,"annotations":{"fixture":"old"}');
const nextIndex = index.replace('"schemaVersion":2', '"schemaVersion":2,"annotations":{"fixture":"next"}');
export const old = hash(previousIndex);
export const subject = { digest: hash(index), sourceRevision: 'a'.repeat(40), tag: 'v1.2.3', releaseId: 12,
  routingSubjects: children.slice(0, 2).map(({ platform, manifestDigest, configDigest }) =>
    ({ platform, manifestDigest, configDigest })) };
export const nextSubject = { ...subject, digest: hash(nextIndex), sourceRevision: 'c'.repeat(40), tag: 'v1.2.4', releaseId: 13 };

export const binding = { publisherRepository: 'cloudbyday90/classifarr', publisherRepositoryId: '9007199254740993',
  sourceRevision: subject.sourceRevision, releaseId: String(subject.releaseId), operation: 'promote_alias',
  target: { registry: 'docker.io', repository: 'cloudbyday90/classifarr', tag: 'latest' },
  requested: { index: subject.digest, amd64: children[0].manifestDigest, arm64: children[1].manifestDigest } };

export function createSyntheticAliasRegistry({ same = false, fail = () => false, onWrite = () => {}, aliasState } = {}) {
  const aliases = aliasState ?? new Map([[hub, same ? subject.digest : old], [ghcr, same ? subject.digest : old]]);
  const calls = [];
  const manifests = new Map([[subject.digest, index], [nextSubject.digest, nextIndex], [old, previousIndex],
    ...children.map(child => [child.manifestDigest, child.raw])]);
  const command = (binary, args) => {
    const call = [binary, ...args].join(' ');
    calls.push(call);
    const ref = args.at(-1);
    const repository = ref.split(/[@:]/)[0];
    if (fail(call, aliases)) throw new Error('synthetic command failure');
    if (args.includes('create')) {
      const target = args[4].replace(':latest', '');
      aliases.set(target, ref.split('@')[1]);
      onWrite(target);
      return '';
    }
    if (args.includes('{{json .Manifest}}')) return JSON.stringify({ digest: aliases.get(repository) });
    if (args.includes('{{json .Image}}')) return JSON.stringify({ config: { Labels: { 'org.opencontainers.image.revision': 'b'.repeat(40) } } });
    if (args.includes('--raw')) return manifests.get(ref.split('@')[1]);
    return '';
  };
  return { aliases, calls, command };
}
