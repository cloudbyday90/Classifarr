/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { promisify } from 'node:util';
import { exportGitHubReceiptNamespace } from '../lib/githubReceiptNamespaceInventory.mjs';
import { fixturePrefixPath, fixtureTagsPath, serveGitHubReceiptInventory } from './fixtures/githubReceiptNamespaceFixture.mjs';
import { signedCustodyFixture } from './fixtures/releaseReceiptCustodySynthetic.mjs';

const digest = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const firstPage = url => url.pathname === fixtureTagsPath && url.searchParams.get('page') === '1';
const pageNumber = url => url.pathname === fixtureTagsPath && Number(url.searchParams.get('page'));
const tagObject = url => url.pathname.includes('/git/tags/');

test('exports the exact signed bytes across real HTTP pages and retains the unresolved disposition', async t => {
  const { inputs, calls, records } = await serveGitHubReceiptInventory(t);
  const result = await exportGitHubReceiptNamespace(inputs);
  assert.deepEqual(result.records, records);
  assert.deepEqual(result.summary, { schema: 'classifarr.provider-receipt-inventory-summary.v1', status: 'complete',
    receiptCount: 8, operationCount: 3, unresolvedCount: 1 });
  assert.deepEqual(calls.filter(call => call.path === fixtureTagsPath).map(call => call.page), ['1', '2', '3', '4']);
  assert.equal(calls.filter(call => call.path === fixturePrefixPath).length, 2);
  assert.equal(calls.filter(call => call.path.includes('/git/ref/tags/') && call.method === 'GET').length, 8);
  assert.ok(calls.every(call => call.method === 'GET' && call.authorization === undefined));
});

test('a full last page still requires an empty terminal probe', async t => {
  const { inputs, calls } = await serveGitHubReceiptInventory(t, { counts: [3, 3], edit({ url, reply }) {
    if (pageNumber(url) === 3) return { body: [{ name: 'unexpected-after-last-page' }] };
    return reply;
  } });
  await assert.rejects(exportGitHubReceiptNamespace(inputs), /pinned inventory size/u);
  assert.deepEqual(calls.filter(call => call.path === fixtureTagsPath).map(call => call.page), ['1', '2', '3']);
});

for (const [fault, editPage, failure] of [
  ['missing page', ({ url, reply }) => pageNumber(url) === 2 ? { status: 404, body: [] } : reply, /JSON success/u],
  ['early terminal', ({ url, reply }) => firstPage(url) ? { ...reply, headers: {} } : reply, /ended early/u],
  ['skipped page', ({ url, reply }) => firstPage(url) ? { ...reply, headers: { Link: reply.headers.Link.replace('page=2>', 'page=3>') } } : reply,
    /outside the expected page sequence/u],
  ['repeated page', ({ url, reply }) => firstPage(url) ? { ...reply, headers: { Link: reply.headers.Link.replace('page=2>', 'page=1>') } } : reply,
    /outside the expected page sequence/u],
  ['non-namespace tag in the dedicated repository', ({ url, reply }) => firstPage(url)
    ? { ...reply, body: [{ ...reply.body[0], name: 'unrelated-tag' }, ...reply.body.slice(1)] } : reply, /Unexpected, repeated, or changed tag/u],
  ['duplicate continuation', ({ url, reply }) => firstPage(url) ? { ...reply, headers: { Link: `${reply.headers.Link}, ${reply.headers.Link}` } } : reply,
    /duplicate receipt pagination/u],
  ['external continuation', ({ url, reply }) => firstPage(url) ? { ...reply, headers: { Link: reply.headers.Link.replace('http://', 'https://') } } : reply,
    /outside the expected page sequence/u],
  ['duplicate tag across pages', (() => {
    let firstTag;
    return ({ url, reply }) => {
      if (pageNumber(url) === 1) firstTag = reply.body[0];
      if (pageNumber(url) === 2) return { ...reply, body: [firstTag, ...reply.body.slice(1)] };
      return reply;
    };
  })(), /repeated, or changed tag/u],
]) {
  test(`refuses ${fault} before reading any annotated objects`, async t => {
    const { inputs, calls } = await serveGitHubReceiptInventory(t, { edit: editPage });
    await assert.rejects(exportGitHubReceiptNamespace(inputs), failure);
    assert.ok(!calls.some(call => call.path.includes('/git/tags/')));
  });
}

test('refuses an extra namespace ref and a same-count ref substitution', async t => {
  const sha = 'b'.repeat(40);
  for (const replace of [false, true]) {
    const { inputs, calls } = await serveGitHubReceiptInventory(t, { edit({ url, reply }) {
      if (url.pathname !== fixturePrefixPath) return reply;
      const unknown = { ref: `refs/tags/${reply.body[0].ref.split('/').at(-1)}-unexpected`, object: { type: 'tag', sha } };
      return { ...reply, body: [...reply.body.slice(replace ? 1 : 0), unknown] };
    } });
    await assert.rejects(exportGitHubReceiptNamespace(inputs), replace ? /changed ref/u : /differs from the sealed set/u);
    assert.ok(!calls.some(call => call.path === fixtureTagsPath));
  }
});

test('refuses an annotated ref that changes during export while its name and commit stay the same', async t => {
  let changed = false;
  const { inputs, calls } = await serveGitHubReceiptInventory(t, { edit({ url, reply, refs }) {
    if (tagObject(url) && !changed) { refs.set(reply.body.tag, 'b'.repeat(40)); changed = true; }
    return reply;
  } });
  await assert.rejects(exportGitHubReceiptNamespace(inputs), /changed ref in the receipt namespace/u);
  assert.equal(calls.filter(call => call.path === fixturePrefixPath).length, 2);
});

test('refuses a changed exact ref even when the prefix listing looked complete', async t => {
  const { inputs } = await serveGitHubReceiptInventory(t, { edit({ url, reply }) {
    if (url.pathname.includes('/git/ref/tags/')) return { body: { ...reply.body, object: { type: 'tag', sha: 'c'.repeat(40) } } };
    return reply;
  } });
  await assert.rejects(exportGitHubReceiptNamespace(inputs), /Exact receipt ref changed/u);
});

test('rejects a sealed receipt signed for another operation and verifies the object metadata separately', async t => {
  const wrong = signedCustodyFixture('v1', { releaseId: '19' }).intent;
  const signed = await serveGitHubReceiptInventory(t, { replaceEnvelope: (bytes, phase) => phase === 'intent' ? wrong : bytes });
  await assert.rejects(exportGitHubReceiptNamespace(signed.inputs), /binding/u);
  const changed = await serveGitHubReceiptInventory(t, { edit({ url, reply }) {
    if (tagObject(url)) return { body: { ...reply.body, object: { type: 'commit', sha: 'b'.repeat(40) } } };
    return reply;
  } });
  await assert.rejects(exportGitHubReceiptNamespace(changed.inputs), /tag object differs/u);
});

test('refuses changed envelope bytes when the provider repeats the expected object ID', async t => {
  const { inputs } = await serveGitHubReceiptInventory(t, { edit({ url, reply }) {
    if (!tagObject(url)) return reply;
    const message = `classifarr-release-receipt-v1:${Buffer.from('different receipt').toString('base64url')}`;
    return { body: { ...reply.body, message } };
  } });
  await assert.rejects(exportGitHubReceiptNamespace(inputs), /bytes differ/u);
});

test('an archived export requires independent archive readback at both ends of the inventory', async t => {
  for (const archiveAtFirstRead of [false, true]) {
    let reads = 0;
    const { inputs, calls } = await serveGitHubReceiptInventory(t, { edit({ reply }) {
      if (!reply.body?.full_name) return reply;
      return { body: { ...reply.body, archived: ++reads === 1 && archiveAtFirstRead } };
    } });
    await assert.rejects(exportGitHubReceiptNamespace({ ...inputs, requireArchive: true }), /not verified as archived/u);
    assert.equal(reads, archiveAtFirstRead ? 2 : 1);
    assert.equal(calls.filter(call => call.path.includes('/git/tags/')).length, archiveAtFirstRead ? 8 : 0);
  }
});

test('bounds the manifest before reading and rejects redirects and oversized response bodies', async t => {
  const { inputs, calls } = await serveGitHubReceiptInventory(t);
  await assert.rejects(exportGitHubReceiptNamespace({ ...inputs, expectedDigest: digest('changed') }), /seal/u);
  const parsed = JSON.parse(inputs.manifest);
  const manifest = Buffer.from(JSON.stringify({ ...parsed, slots: Array(25).fill(parsed.slots[0]) }));
  await assert.rejects(exportGitHubReceiptNamespace({ ...inputs, manifest, expectedDigest: digest(manifest) }), /Invalid receipt inventory manifest/u);
  await assert.rejects(exportGitHubReceiptNamespace({ ...inputs, origin: 'https://api.github.com' }), /loopback origin/u);
  await assert.rejects(exportGitHubReceiptNamespace({ ...inputs, origin: undefined }), /loopback origin/u);
  assert.deepEqual(calls, []);
  const redirected = await serveGitHubReceiptInventory(t, { edit({ url, reply }) {
    if (firstPage(url)) return { status: 302, headers: { Location: '/unapproved' }, body: {} };
    return reply;
  } });
  await assert.rejects(exportGitHubReceiptNamespace(redirected.inputs), /JSON success/u);
  assert.ok(!redirected.calls.some(call => call.path === '/unapproved'));
  const oversized = await serveGitHubReceiptInventory(t, { edit({ url, reply }) {
    if (firstPage(url)) return { raw: `"${'x'.repeat(64 * 1024)}"` };
    return reply;
  } });
  await assert.rejects(exportGitHubReceiptNamespace(oversized.inputs), /byte bound/u);
});

test('the reader connects directly when the Node process has an active proxy', async t => {
  const { inputs, calls } = await serveGitHubReceiptInventory(t);
  let proxyCalls = 0;
  const proxy = createServer((_, response) => { proxyCalls++; response.writeHead(418).end(); });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  t.after(() => new Promise(resolve => proxy.close(resolve)));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^(?:http_proxy|https_proxy|all_proxy|no_proxy|node_use_env_proxy)$/iu.test(name)));
  const path = new URL('../lib/githubReceiptHttpReader.mjs', import.meta.url).href;
  await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    import { get } from 'node:http';
    import { createGitHubReceiptLoopbackReader } from ${JSON.stringify(path)};
    const origin = ${JSON.stringify(inputs.origin)};
    const status = await new Promise((resolve, reject) => get(origin, response => {
      response.resume();
      response.once('end', () => resolve(response.statusCode));
    }).once('error', reject));
    assert.equal(status, 418);
    const { body } = await createGitHubReceiptLoopbackReader(origin)(${JSON.stringify(fixturePrefixPath)});
    assert.equal(body.length, 8);
  `], { env: { ...env, NODE_USE_ENV_PROXY: '1', HTTP_PROXY: `http://127.0.0.1:${proxy.address().port}`, NO_PROXY: '' }, timeout: 8000 });
  assert.equal(proxyCalls, 1);
  assert.deepEqual(calls.map(call => call.path), [fixturePrefixPath]);
  assert.equal(calls[0].authorization, undefined);
});
