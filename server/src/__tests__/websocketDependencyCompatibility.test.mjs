/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, test } from '@jest/globals';
import { once } from 'node:events';
import { get } from 'node:http';
import zlib from 'node:zlib';
import { PerMessageDeflate, Receiver, Sender, WebSocket, WebSocketServer } from 'ws';

const event = (target, name) => once(target, name, { signal: AbortSignal.timeout(3000) });

async function withConnection(run, options = {}) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, ...options });
  let client;
  try {
    await event(server, 'listening');
    const connected = event(server, 'connection');
    client = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
    const opened = event(client, 'open');
    const [peer] = await connected;
    await opened;
    await run(client, peer);
  } finally {
    client?.terminate();
    for (const peer of server.clients) peer.terminate();
    await new Promise(resolve => { server.close(resolve); });
  }
}

test.each([
  ['client', 1005, 'invalid code'], ['server', 1005, 'invalid code'],
  ['client', 1000, 'x'.repeat(124)], ['server', 1000, 'x'.repeat(124)],
])('%s remains usable after invalid close arguments (%i)', async (side, code, reason) => {
  await withConnection(async (client, peer) => {
    const sender = side === 'client' ? client : peer;
    const receiver = side === 'client' ? peer : client;
    expect(() => sender.close(code, reason)).toThrow();
    expect(sender.readyState).toBe(WebSocket.OPEN);
    const received = event(receiver, 'message');
    sender.send(Buffer.from([0, 127, 255]));
    const [payload, binary] = await received;
    expect(payload).toEqual(Buffer.from([0, 127, 255]));
    expect(binary).toBe(true);
    const closed = event(receiver, 'close');
    sender.close(1000, 'done');
    expect(await closed).toEqual([1000, Buffer.from('done')]);
  });
});

test('fragmented messages cannot bypass the configured payload limit', async () => {
  await withConnection(async (client, peer) => {
    const failure = event(peer, 'error');
    const closed = event(client, 'close');
    client.send(Buffer.alloc(8), { fin: false });
    client.send(Buffer.alloc(9), { fin: true });
    expect((await failure)[0].code).toBe('WS_ERR_UNSUPPORTED_MESSAGE_LENGTH');
    expect((await closed)[0]).toBe(1009);
  }, { maxPayload: 16 });
});

test('compression negotiation rejects a window below the server requirement', async () => {
  // Compression is enabled only in this fixture, never in production configuration.
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0,
    perMessageDeflate: { clientMaxWindowBits: 10 } });
  try {
    await event(server, 'listening');
    const status = await new Promise((resolve, reject) => {
      const req = get(`http://127.0.0.1:${server.address().port}/`, {
        signal: AbortSignal.timeout(3000), headers: {
          Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
          'Sec-WebSocket-Extensions': 'permessage-deflate; client_max_window_bits=8',
        },
      }, res => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject);
      req.on('upgrade', (res, socket) => { socket.destroy(); resolve(res.statusCode); });
    });
    expect(status).toBe(400);
  } finally {
    for (const peer of server.clients) peer.terminate();
    await new Promise(resolve => { server.close(resolve); });
  }
});

// The cases below feed the parser directly, so no network timing is involved.
const frame = (data, options) => Buffer.concat(Sender.frame(data, {
  fin: true, mask: false, opcode: 2, readOnly: true, rsv1: false, ...options }));
const deflate = data => zlib.deflateRawSync(data, { finishFlush: zlib.constants.Z_SYNC_FLUSH });

function compressedReceiver(maxPayload) {
  const extension = new PerMessageDeflate({ isServer: false, maxPayload });
  extension.accept([{}]);
  const receiver = new Receiver({ extensions: { [PerMessageDeflate.extensionName]: extension }, maxPayload });
  return { extension, receiver };
}

test('an unfinished message does not keep the network buffers it arrived in', () => {
  // GHSA-rx28-c24h-x234: one counted byte kept a whole 64 KiB buffer alive.
  const receiver = new Receiver({ maxPayload: 1024 });
  for (let part = 0; part < 4; part++) {
    const packet = Buffer.concat([frame(Buffer.from([part]), { fin: false, opcode: part ? 0 : 2 }),
      frame(Buffer.alloc(0), { opcode: 10 })]);
    const network = Buffer.alloc(65536);
    packet.copy(network);
    receiver.write(network.subarray(0, packet.length));
  }
  expect(receiver._fragments.map(part => [...part])).toEqual([[0], [1], [2], [3]]);
  expect(receiver._fragments.map(part => part.buffer.byteLength)).toEqual([1, 1, 1, 1]);
});

test('data that follows a protocol error is ignored', async () => {
  // GHSA-w7p6-25gg-jppr: the parser went on with a half-read message.
  const { receiver } = compressedReceiver(1024 * 1024);
  const seen = [];
  receiver.on('message', () => seen.push('message'));
  receiver.on('error', error => seen.push(error.code));
  const closed = new Promise(resolve => { receiver.once('close', resolve); });
  receiver.write(frame(deflate(Buffer.alloc(65536, 'a')).subarray(0, -4), { opcode: 1, rsv1: true }));
  receiver.write(frame(Buffer.from([0xf8]), { opcode: 1 }));
  receiver.write('a');
  await closed;
  expect(seen).toEqual(['message', 'WS_ERR_INVALID_UTF8']);
});

test('decompression stops once a message exceeds the payload limit', async () => {
  // GHSA-8862-65x6-997w: the rest of the frame was still decompressed. The first
  // block ends exactly at the limit; the second hides a block start that a
  // restarted decompressor accepts, followed by 64 MiB of further output.
  const limit = 1024 * 1024;
  const stored = Buffer.concat([Buffer.alloc(16384, 0xff), deflate(Buffer.alloc(1024, 'b'))]);
  const header = Buffer.alloc(5);
  header.writeUInt16LE(stored.length, 1);
  header.writeUInt16LE(stored.length ^ 0xffff, 3);
  const payload = Buffer.concat([deflate(Buffer.alloc(limit, 'a')), header, stored,
    deflate(Buffer.alloc(64 * limit, 'c'))]);
  const { extension, receiver } = compressedReceiver(limit);
  const failure = event(receiver, 'error');
  receiver.write(frame(payload, { rsv1: true }));
  const decompressor = extension._inflate;
  expect((await failure)[0].code).toBe('WS_ERR_UNSUPPORTED_MESSAGE_LENGTH');
  expect(decompressor.bytesWritten).toBeGreaterThan(0);
  expect(decompressor.bytesWritten).toBeLessThan(payload.length / 2);
});

test('a message in many tiny pieces does not block the process', async () => {
  // GHSA-25qv-j4h4-x525: 200,000 pieces took about 17 seconds before the fix
  // and about 10 milliseconds after it, so the budget leaves room for slow hosts.
  const pieces = 200000;
  const receiver = new Receiver({ maxPayload: 1024 * 1024 });
  const whole = frame(Buffer.alloc(pieces, 1));
  const header = whole.length - pieces;
  receiver.write(whole.subarray(0, header));
  for (let at = header; at < whole.length - 1; at++) receiver.write(whole.subarray(at, at + 1));
  const received = event(receiver, 'message');
  const started = performance.now();
  receiver.write(whole.subarray(-1));
  const elapsed = performance.now() - started;
  expect((await received)[0]).toHaveLength(pieces);
  expect(elapsed).toBeLessThan(3000);
}, 60000);
