/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { accessSync, constants } from 'node:fs';
import { connect } from 'node:net';
import { dirname } from 'node:path';
import { expectedAliasAdmission } from './singleTargetAdmissionAuthority.mjs';
import { openAliasAdmissionProjection } from './singleTargetAdmissionProjection.mjs';

export function decodeAdmissionPin(pin) {
  return { ...pin, wire: Buffer.from(pin.wire, 'base64') };
}

export async function readAdmissionFromSocket(path, pin) {
  const socket = connect(path);
  const timeout = setTimeout(() => socket.destroy(new Error('Admission read timed out.')), 2500);
  const parts = [];
  let size = 0;
  try {
    for await (const part of socket) {
      size += part.length;
      if (size > 64) return null;
      parts.push(part);
    }
    return Buffer.concat(parts).equals(Buffer.from(pin.transition_id)) ? expectedAliasAdmission(pin) : null;
  } catch { return null; }
  finally {
    clearTimeout(timeout);
    socket.destroy();
  }
}

export function checkGatewayAdmission({ socketPath, projectionPath, pin: encodedPin }) {
  for (const path of [socketPath, projectionPath]) {
    assert.throws(() => accessSync(dirname(path), constants.W_OK), { code: 'EACCES' });
  }
  const pin = decodeAdmissionPin(encodedPin);
  return async () => {
    if (!await readAdmissionFromSocket(socketPath, pin)) return false;
    try {
      const projection = openAliasAdmissionProjection({ path: projectionPath, pin, readOnly: true });
      try { return projection.matches(); }
      finally { projection.close(); }
    } catch { return false; }
  };
}
