/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { encodeSupervisorNotice } from '../utils/supervisorNoticeProtocol.mjs';

/** One-way: fixed frames to the application, nothing is read back. A closed channel only ends the notices. */
export function createSupervisorNoticeSender(channel) {
  let open = Boolean(channel);
  const close = () => { open = false; };
  channel?.on('error', close);
  channel?.on('close', close);
  channel?.unref?.();
  return notice => {
    if (!open) return;
    try { channel.write(encodeSupervisorNotice(notice)); } catch { close(); }
  };
}