/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { parentPort, workerData } from 'node:worker_threads';
import { learnForRequests } from './libraryContentsRequestLearning.mjs';

const entries = [];
parentPort.on('message', (message) => {
  if (message.entries) entries.push(...message.entries);
  else parentPort.postMessage({ learned: learnForRequests({ ...workerData, entries }) });
});
