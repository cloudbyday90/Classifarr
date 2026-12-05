/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { digestBytes, openLocalRegistryExchange } from '../../lib/localStagingRegistry.mjs';
import { publisherFixtureRepository } from './loopbackPublisherRegistry.mjs';

const maxBytes = 1024 * 1024;
const secret = () => `Bearer ${randomBytes(32).toString('base64url')}`;

function sameCredential(left, right) {
  return left?.length === 1 && left[0].length === right.length &&
    /^[\x20-\x7e]+$/u.test(left[0]) && timingSafeEqual(Buffer.from(left[0]), Buffer.from(right));
}

async function readManifest(request, length) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > length) return null;
    chunks.push(chunk);
  }
  return request.complete && size === length ? Buffer.concat(chunks) : null;
}

/** Closed loopback rehearsal. Native authentication protects the only upstream route. */
export async function startSingleTargetCredentialGateway({ origin, upstreamAuthorization, manifests, subject,
  beforeIndexDispatch, beforeManifestDispatch, afterIndexPut, indexTag, port = 0, admits = () => true,
  authorizeForwarding, onDisconnectedBeforeDispatch, afterAliasPut, onDisconnectedBeforeReply }) {
  const { exchange } = openLocalRegistryExchange(origin, publisherFixtureRepository);
  const indexPath = `manifests/${indexTag}`;
  const manifestRoutes = new Map(manifests.map(({ reference, digest, mediaType }) =>
    [`/v2/${publisherFixtureRepository}/manifests/${reference}`, { digest, mediaType }]));
  const referrersRoute = `/v2/${publisherFixtureRepository}/referrers/${subject}`;
  const reader = secret();
  let writer = secret();
  let putAttempts = 0;

  function check(request) {
    const { authorization } = request.headersDistinct;
    if (sameCredential(authorization, writer)) return 200;
    if (sameCredential(authorization, reader)) return request.method === 'GET' ? 200 : 403;
    return 401;
  }

  const server = createServer({ maxHeaderSize: 8192, requestTimeout: 4000, headersTimeout: 3000,
    connectionsCheckingInterval: 100, keepAliveTimeout: 1000 }, async (request, response) => {
    const { method, url } = request;
    if (method === 'PUT') putAttempts++;
    response.setHeader('Connection', 'close');
    const end = status => {
      if (status === 401) response.setHeader('WWW-Authenticate', 'Bearer realm="classifarr-fixture"');
      response.writeHead(status);
      response.end();
    };
    try {
      const route = manifestRoutes.get(url);
      const path = url.slice(`/v2/${publisherFixtureRepository}/`.length);
      if (method !== 'GET' && method !== 'PUT') return end(405);
      if (!route && (method !== 'GET' || url !== referrersRoute)) return end(404);
      const checkBeforeBody = check(request);
      if (checkBeforeBody !== 200) return end(checkBeforeBody);
      if (!admits(method, path)) return end(503);
      const headers = { Authorization: upstreamAuthorization };
      let bytes;
      if (method === 'PUT') {
        const length = Number(request.headers['content-length']);
        if (!Number.isSafeInteger(length) || length < 1 || length > maxBytes ||
          request.headersDistinct['content-type']?.length !== 1 || request.headers['content-type'] !== route.mediaType) return end(400);
        bytes = await readManifest(request, length);
        if (!bytes || digestBytes(bytes) !== route.digest) return end(400);
        headers['Content-Length'] = bytes.length;
        headers['Content-Type'] = route.mediaType;
        if (path === indexPath) await beforeIndexDispatch?.();
        if (beforeManifestDispatch) await beforeManifestDispatch(path);
      } else if (request.headers.accept) headers.Accept = request.headers.accept;

      if (authorizeForwarding && await authorizeForwarding(method, path, response) !== true) return end(503);
      if (response.destroyed) {
        onDisconnectedBeforeDispatch?.(response);
        return;
      }
      const checkBeforeDispatch = check(request);
      if (checkBeforeDispatch !== 200) return end(checkBeforeDispatch);
      if (!admits(method, path, true)) return end(503);
      const result = await exchange(path, method, headers, bytes);
      if (method === 'PUT' && path === indexPath && result.status === 201 && afterIndexPut && !await afterIndexPut()) {
        response.destroy();
        return;
      }
      if (method === 'PUT' && path === 'manifests/latest' && result.status === 201 && afterAliasPut) {
        if (!await afterAliasPut(result, response, route.digest)) {
          response.destroy();
          return;
        }
        if (response.destroyed) {
          onDisconnectedBeforeReply?.(response);
          return;
        }
      }
      for (const header of ['content-type', 'docker-content-digest', 'link', 'oci-filters-applied']) {
        if (result.headers[header]) response.setHeader(header, result.headers[header]);
      }
      response.writeHead(result.status);
      response.end(result.bytes);
    } catch {
      if (!response.headersSent) end(502);
      else response.destroy();
    }
  });
  server.maxConnections = 12;
  function close() {
    return new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    });
  }
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return { origin: `http://127.0.0.1:${server.address().port}`, reader, writer, close, putAttempts: () => putAttempts,
    rotateWriter() { writer = secret(); return writer; } };
}

export async function openSingleTargetCredentialGateway(t, options) {
  const gateway = await startSingleTargetCredentialGateway(options);
  t.after(gateway.close);
  return gateway;
}
