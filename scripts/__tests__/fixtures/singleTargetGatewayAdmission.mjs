/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { realpathSync, statSync } from 'node:fs';
import { gatewayCustodyJson } from '../../lib/gatewayCustodyEncoding.mjs';
import { publisherHash } from '../../lib/releasePublisherRequest.mjs';

export function gatewayRouteFingerprint({ origin, manifests, subject, indexTag }) {
  return publisherHash(gatewayCustodyJson({ origin, manifests, subject, indexTag }));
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
export function assessGatewayAdmission({ configuration, grant, route, inspect, custodyFiles, writeJobId, authorizes = () => true }) {
  const denied = status => ({ status, admits: () => false });
  function isCurrent() {
    try { return authorizes(grant); } catch { return false; }
  }
  if (!configuration || !grant?.configuration || !grant.checkpoint || !Array.isArray(grant.files) ||
    gatewayCustodyJson(configuration) !== gatewayCustodyJson(grant.configuration) ||
    configuration.route !== route || configuration.registry !== grant.checkpoint.registry || !isCurrent()) {
    return denied('stale_authorization');
  }

  const files = gatewayCustodyJson(grant.files);
  function inspectOriginal() {
    if (gatewayCustodyJson(custodyFiles()) !== files) throw new Error('The gateway custody files differ from the grant.');
    return inspect();
  }
  let initial;
  try { initial = inspectOriginal(); } catch { return denied('invalid_custody'); }
  if (gatewayCustodyJson(initial) !== gatewayCustodyJson(grant.checkpoint)) return denied('invalid_custody');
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
          (writeJobId !== undefined && current.permit.id !== writeJobId) ||
          path !== `manifests/${current.permit.reference}`) return false;
        const binding = gatewayCustodyJson(current.permit);
        if (dispatched.has(binding)) return false;
        if (dispatch) dispatched.add(binding);
        return true;
      } catch { return false; }
    },
  };
}
