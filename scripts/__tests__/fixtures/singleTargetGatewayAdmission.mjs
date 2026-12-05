/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { realpathSync, statSync } from 'node:fs';
import { canonicalV2 } from '../../lib/classifarrReleaseReceiptV2Contract.mjs';
import { publisherHash } from '../../lib/releasePublisherRequest.mjs';

export function gatewayRouteFingerprint({ origin, manifests, subject, indexTag }) {
  return publisherHash(canonicalV2({ origin, manifests, subject, indexTag }));
}

export function gatewayCustodyFiles({ queuePath, witnessPath }) {
  return [queuePath, witnessPath].map(location => {
    const path = realpathSync(location);
    const info = statSync(path, { bigint: true });
    if (!info.isFile()) throw new Error('The gateway custody file is unavailable.');
    return { path, device: String(info.dev), inode: String(info.ino) };
  });
}

/** Scope the startup decision independently from jobs the newly admitted writer starts later. */
export function assessGatewayAdmission({ configuration, grant, route, inspect, custodyFiles, authorizes = () => true }) {
  const denied = status => ({ status, admits: () => false });
  function isCurrent() {
    try { return authorizes(grant); } catch { return false; }
  }
  if (!configuration || !grant?.configuration || !grant.checkpoint || !Array.isArray(grant.files) ||
    canonicalV2(configuration) !== canonicalV2(grant.configuration) ||
    configuration.route !== route || configuration.registry !== grant.checkpoint.registry || !isCurrent()) {
    return denied('stale_authorization');
  }

  const files = canonicalV2(grant.files);
  function inspectOriginal() {
    if (canonicalV2(custodyFiles()) !== files) throw new Error('The gateway custody files differ from the grant.');
    return inspect();
  }
  let initial;
  try { initial = inspectOriginal(); } catch { return denied('invalid_custody'); }
  if (canonicalV2(initial) !== canonicalV2(grant.checkpoint)) return denied('invalid_custody');
  const status = initial.active ? 'target_held' : initial.paused ? 'paused' : 'ready';
  const dispatched = new Set();

  return {
    status,
    admits(method, path, dispatch = false) {
      try {
        if (!isCurrent()) return false;
        const current = inspectOriginal();
        if (current.registry !== initial.registry || current.lineage !== initial.lineage || current.config !== initial.config) return false;
        if (method === 'GET') return true;
        if (method !== 'PUT' || status !== 'ready' || current.paused || !current.permit ||
          path !== `manifests/${current.permit.reference}`) return false;
        const binding = canonicalV2(current.permit);
        if (dispatched.has(binding)) return false;
        if (dispatch) dispatched.add(binding);
        return true;
      } catch { return false; }
    },
  };
}
