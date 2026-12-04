/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';

export const receiptInventoryPageSize = 3;
const pageLimit = 8;
export const receiptInventoryLimit = receiptInventoryPageSize * pageLimit;

function requirePageLinks(link, { origin, paths, page, lastPage }) {
  const expectedPages = new Map([['first', 1], ['prev', page - 1], ['next', page + 1], ['last', lastPage]]);
  const relations = new Set();
  if (link !== null) {
    requireReceipt(typeof link === 'string' && link.length > 0 && link.length <= 2048,
      'Invalid receipt tag pagination header.');
    for (const part of link.split(',')) {
      const match = /^\s*<([^<>]+)>;\s*rel="(first|prev|next|last)"\s*$/u.exec(part);
      requireReceipt(match && !relations.has(match[2]), 'Invalid or duplicate receipt pagination link.');
      const [, address, relation] = match;
      const target = URL.parse(address);
      requireReceipt(target?.origin === origin && !target.username && !target.password && !target.hash &&
        paths.includes(target.pathname) && target.searchParams.size === 2 &&
        target.searchParams.get('per_page') === String(receiptInventoryPageSize) &&
        expectedPages.get(relation) > 0 && target.searchParams.get('page') === String(expectedPages.get(relation)),
      'Receipt pagination link is outside the expected page sequence.');
      relations.add(relation);
    }
  }
  requireReceipt(relations.has('next') === (page < lastPage), 'Receipt tag pagination ended early or extended beyond the manifest.');
}

export async function verifyReceiptTagPages({ read, origin, repository, repositoryId, targetCommit, tags }) {
  const paths = [`/repos/${repository}/tags`, `/repositories/${repositoryId}/tags`];
  const lastPage = Math.max(1, Math.ceil(tags.size / receiptInventoryPageSize));
  const seen = new Set();
  // The additional page verifies the terminal boundary, including a full final page.
  for (let page = 1; page <= lastPage + 1; page++) {
    const { body, link } = await read(`${paths[0]}?per_page=${receiptInventoryPageSize}&page=${page}`);
    const expectedCount = Math.min(receiptInventoryPageSize, Math.max(0, tags.size - seen.size));
    requireReceipt(Array.isArray(body) && body.length === expectedCount, 'Receipt tag page does not match the pinned inventory size.');
    requirePageLinks(link, { origin, paths, page, lastPage });
    for (const entry of body) {
      requireReceipt(tags.has(entry?.name) && !seen.has(entry.name) && entry.commit?.sha === targetCommit,
        'Unexpected, repeated, or changed tag in the receipt inventory.');
      seen.add(entry.name);
    }
  }
  requireReceipt(seen.size === tags.size, 'Receipt tag inventory did not reach its pinned boundary.');
}
