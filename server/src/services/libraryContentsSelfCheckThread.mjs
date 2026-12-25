/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { parentPort, workerData } from 'node:worker_threads';
import { replayLibraryContents } from './libraryContentsReplay.mjs';

if (workerData?.role !== 'library-contents-self-check') throw new Error('library_contents_self_check_thread_role');
const { requests, ...input } = workerData;
const entries = [], items = [];

async function run() {
  const replay = replayLibraryContents({ ...input, entries, current: { items, requests } });
  for (;;) {
    const { done, value } = await replay.next();
    parentPort.postMessage(done ? { result: value } : { progress: value });
    if (done) return;
  }
}

// An error ends the thread, and the client reports that. Its message could contain what a library holds.
parentPort.on('message', (message) => {
  if (message.complete) return void run();
  entries.push(...message.entries);
  items.push(...message.items);
});
