'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const WebSocket = require('ws');
const { RoomServer } = require('../src/server/roomServer');
const { CLIENT_MSG, SERVER_MSG, GIFT_TYPES } = require('../src/shared/protocol');

test('v0.30 gift protocol exposes the supported gift types', () => {
  assert.equal(CLIENT_MSG.SEND_GIFT, 'send_gift');
  assert.equal(SERVER_MSG.GIFT_EVENT, 'gift_event');
  assert.deepEqual(GIFT_TYPES, ['rose', 'tomato']);
  assert.ok(Object.isFrozen(GIFT_TYPES));
});

test('v0.30 gifts reach joined clients and enforce recipient and sender rules', async (t) => {
  const room = new RoomServer({ host: '127.0.0.1', port: 0, maxSeats: 4, aiCount: 1 });
  const sockets = [];
  t.after(async () => {
    for (const ws of sockets) ws.terminate();
    await room.stop();
  });
  const info = await room.start();

  async function connect(joinFields) {
    const ws = new WebSocket(info.localUrl);
    sockets.push(ws);
    const messages = [];
    let cursor = 0;
    ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
    await once(ws, 'open');

    function send(type, fields = {}) {
      ws.send(JSON.stringify({ type, ...fields }));
    }

    async function receive(type) {
      const signal = AbortSignal.timeout(3000);
      for (;;) {
        while (cursor < messages.length) {
          const message = messages[cursor++];
          assert.notEqual(message.type, SERVER_MSG.ERROR, JSON.stringify(message));
          if (message.type === type) return message;
        }
        await once(ws, 'message', { signal });
      }
    }

    const client = {
      send,
      receive,
      gifts: () => messages.filter((message) => message.type === SERVER_MSG.GIFT_EVENT),
      async flush() {
        send(CLIENT_MSG.PING);
        await receive(SERVER_MSG.PONG);
      }
    };
    if (joinFields) {
      send(CLIENT_MSG.JOIN, { roomCode: info.roomCode, ...joinFields });
      client.welcome = await receive(SERVER_MSG.WELCOME);
    }
    return client;
  }

  const host = await connect({ hostKey: info.hostKey });
  const friend = await connect({ seatIndex: 2 });
  const spectator = await connect({ chooseSeat: true });
  const outsider = await connect();
  const joined = [host, friend, spectator];
  assert.equal(host.welcome.seatIndex, 0);
  assert.equal(friend.welcome.seatIndex, 2);
  assert.equal(spectator.welcome.seatIndex, null);

  let now = 10_000;
  t.mock.method(Date, 'now', () => now);
  for (const fields of [
    { toSeat: 0, giftType: 'rose' },
    { toSeat: 3, giftType: 'rose' },
    { toSeat: '2', giftType: 'rose' },
    { toSeat: 2, giftType: 'other' }
  ]) {
    host.send(CLIENT_MSG.SEND_GIFT, fields);
  }
  await host.flush();
  for (const observer of [spectator, outsider]) {
    observer.send(CLIENT_MSG.SEND_GIFT, { toSeat: 0, giftType: 'rose' });
    await observer.flush();
  }

  async function sendGift(sender, fromSeat, toSeat, giftType) {
    sender.send(CLIENT_MSG.SEND_GIFT, { fromSeat: 7, toSeat, giftType, id: 'forged', timestamp: 0 });
    const [event, ...copies] = await Promise.all(joined.map((client) => client.receive(SERVER_MSG.GIFT_EVENT)));
    assert.equal(typeof event.id, 'string');
    assert.ok(event.id && event.id !== 'forged');
    assert.deepEqual(event, { type: SERVER_MSG.GIFT_EVENT, id: event.id, fromSeat, toSeat, giftType, timestamp: now });
    for (const copy of copies) assert.deepEqual(copy, event);
    return event.id;
  }

  const rose = await sendGift(host, 0, 2, 'rose');
  now += 449;
  host.send(CLIENT_MSG.SEND_GIFT, { toSeat: 1, giftType: 'tomato' });
  await host.flush();
  const returnGift = await sendGift(friend, 2, 0, 'tomato');
  now += 1;
  const aiGift = await sendGift(host, 0, 1, 'tomato');

  assert.equal(new Set([rose, returnGift, aiGift]).size, 3);
  await Promise.all([...joined, outsider].map((client) => client.flush()));
  for (const client of joined) assert.deepEqual(client.gifts().map(({ id }) => id), [rose, returnGift, aiGift]);
  assert.deepEqual(outsider.gifts(), []);
});
