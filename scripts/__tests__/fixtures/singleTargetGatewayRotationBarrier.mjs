/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/** Pause only the enrolled alias write, after its asynchronous admission check. */
export function createGatewayRotationBarrier(report) {
  let used = false;
  let resume;

  function cancel() {
    resume?.(false);
    resume = undefined;
  }

  return {
    async wait(method, path) {
      if (used || method !== 'PUT' || path !== 'manifests/latest') return true;
      used = true;
      const pending = Promise.withResolvers();
      resume = pending.resolve;
      const timeout = setTimeout(cancel, 1500);
      try {
        report({ writerRotationReady: true });
        return await pending.promise;
      } finally { clearTimeout(timeout); }
    },
    rotateAndResume(rotate) {
      if (!resume) return false;
      const finish = resume;
      resume = undefined;
      try { rotate(); }
      catch (error) {
        finish(false);
        throw error;
      }
      finish(true);
      return true;
    },
    cancel,
  };
}
