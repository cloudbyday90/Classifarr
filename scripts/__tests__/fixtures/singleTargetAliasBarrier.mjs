/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/** Hold one enrolled alias PUT at the boundary selected by the fixture. */
export function createAliasBarrier(report, { observeDisconnect = false } = {}) {
  let used = false;
  let resume;
  let timeout;
  let disconnect;

  function cancel() {
    clearTimeout(timeout);
    resume?.(false);
    resume = undefined;
    if (disconnect) {
      disconnect.response.off('close', disconnect.onClose);
      disconnect.closed.resolve(false);
      disconnect.skipped.resolve(false);
      disconnect = undefined;
    }
  }

  function release(beforeRelease) {
    if (!resume) return false;
    const finish = resume;
    resume = undefined;
    try { beforeRelease?.(); }
    catch (error) {
      finish(false);
      throw error;
    }
    finish(true);
    return true;
  }

  return {
    async wait(method, path, response) {
      if (used || method !== 'PUT' || path !== 'manifests/latest') return true;
      used = true;
      const pending = Promise.withResolvers();
      resume = pending.resolve;
      if (observeDisconnect) {
        const closed = Promise.withResolvers();
        const skipped = Promise.withResolvers();
        const onClose = () => closed.resolve(response.destroyed && !response.writableFinished);
        response.once('close', onClose);
        disconnect = { response, onClose, closed, skipped };
      }
      timeout = setTimeout(cancel, 1500);
      try {
        report({ aliasBarrierReady: true });
        return await pending.promise;
      } finally { if (!observeDisconnect) cancel(); }
    },
    async releaseAfterDisconnect() {
      const evidence = disconnect;
      if (!evidence) return false;
      try {
        if (!await evidence.closed.promise || !release()) return false;
        return await evidence.skipped.promise;
      } finally { cancel(); }
    },
    reportSkipped(response) {
      if (disconnect && disconnect.response === response) disconnect.skipped.resolve(true);
    },
    release,
    cancel,
  };
}
