'use strict';
const assert = require('node:assert/strict');
const { once, on } = require('node:events');
const WebSocket = require('ws');

function assertGuestReady(ready, roomCode, restored = false) {
  const restoreMetadata = restored ? ['resumeFrom', 'localSourceCode'] : [];
  assert.deepEqual(Object.keys(ready).filter(key => !restoreMetadata.includes(key)).sort(),
    ['roomCode', 'roomId', 'type', 'walkEnabled']);
  assert.equal(ready.roomCode, roomCode);
}

function assertIdentity(original, returned, room = original) {
  assert.equal(returned.reconnected, true);
  for (const key of ['roomCode', 'roomId']) {
    assert.equal(returned[key], room[key], `cloud rejoin used the wrong ${key}`);
  }
  for (const key of ['clientUid', 'playerId', 'seatIndex']) {
    assert.equal(returned[key], original[key], `cloud rejoin changed ${key}`);
  }
  assert(returned.playerToken && returned.playerToken === original.playerToken, 'cloud rejoin changed player token');
  // The current host role can legitimately transfer while its original owner is offline.
}

function assertPrivateCards(view, own, other) {
  assert.equal(view.viewerSeat, own);
  assert.equal(view.seats[own].holeCards?.length, 2);
  assert.equal(view.seats[other].holeCards, null);
  assert(view.spectatorHoleCards == null, 'seated player received spectator cards');
}

// The Electron client is the room owner or the friend, according to --cloud-guest.
module.exports = async function cloudSmoke({ js, until, wc, join, getRoom, service, url }) {
  const peers = [];
  async function enterPeer(roomCode, playerToken, restored = false) {
    const ws = new WebSocket(url);
    const stream = on(ws, 'message', { signal: AbortSignal.timeout(25000), close: ['close'] });
    const inbox = [];
    const send = msg => ws.send(JSON.stringify(msg));
    ws.on('message', raw => inbox.push(JSON.parse(raw)));
    async function receive(type, accepts = () => true) {
      for (;;) {
        const { value, done } = await stream.next();
        if (done) throw Error(`cloud peer disconnected waiting for ${type}`);
        const msg = JSON.parse(value[0]);
        if (msg.type === type && accepts(msg)) return msg;
        if (msg.type === 'error' || msg.type === 'cloud_error') throw Error(`${msg.code || msg.type}: ${msg.message}`);
      }
    }
    peers.push({ ws, inbox });
    await once(ws, 'open');
    send(roomCode ? { type: 'cloud_join', roomCode, clientUid: 'HL-NET234' }
      : { type: 'cloud_create', options: { walkEnabled: false, startGame: 'poker', turnTimeLimitSec: 60 } });
    const ready = await receive('cloud_ready');
    if (roomCode) assertGuestReady(ready, roomCode, restored);
    else assert(ready.hostKey, 'cloud creator did not receive its bootstrap key');
    send({ type: 'join', clientUid: 'HL-NET234', nickname: 'CloudPeer', walk: ready.walkEnabled,
      roomCode: ready.roomCode, hostKey: ready.hostKey, playerToken, seatIndex: !restored && roomCode ? 1 : undefined });
    const welcome = await receive('welcome');
    assert.equal(welcome.roomId, ready.roomId);
    assert(welcome.playerToken, 'cloud peer did not receive its reconnect token');
    return {
      ready, welcome, send,
      state: async accepts => (await receive('state', msg => accepts(msg.view))).view,
      close: async () => {
        const closed = once(ws, 'close', { signal: AbortSignal.timeout(7500) });
        ws.close(1000);
        assert.equal((await closed)[0], 1000, 'cloud peer did not close normally');
      }
    };
  }

  const trace = index => js(`window.__cloudSmoke[${index}] ?? null`);
  async function desktopMessage(index, type, label, accepts = () => true) {
    let result;
    await until(async () => {
      const connection = await trace(index);
      const error = connection?.received.find(msg => msg.type === 'error' || msg.type === 'cloud_error');
      if (error) throw Error(`${error.code || error.type}: ${error.message}`);
      return (result = connection?.received.find(msg => msg.type === type && accepts(msg)));
    }, label);
    return result;
  }
  const desktopState = async (index, label, accepts) =>
    (await desktopMessage(index, 'state', label, msg => accepts(msg.view))).view;

  async function click(selector) {
    await until(() => js(`(()=>{
      const button = document.querySelector(${JSON.stringify(selector)});
      if (!button?.checkVisibility() || button.disabled || button.closest('[inert]')) return false;
      button.click();
      return true;
    })()`), `cloud control not clickable: ${selector}`);
  }

  const roomSettings = '#table-screen [data-room-settings]';
  const saveStatus = () => js("document.getElementById('save-status').textContent");
  async function waitSave(check, label) {
    try { await until(check, label); }
    catch (error) {
      const status = await saveStatus();
      if (!status) throw error;
      throw Error(`${label}: ${status}`, { cause: error });
    }
  }

  async function saveCloudRoom() {
    await click(roomSettings);
    let slot;
    await waitSave(async () => {
      const slots = await js(`Array.from(document.querySelectorAll('#room-saves [data-save-slot]'), button => ({
        slot: Number(button.dataset.saveSlot), empty: button.checkVisibility() && !button.disabled &&
          button.textContent.trim() === '保存'
      }))`);
      if (slots.length !== 3) return false;
      assert.deepEqual(slots.map(item => item.slot), [1, 2, 3]);
      slot = slots.find(item => item.empty)?.slot;
      return !!slot;
    }, 'cloud host did not see an empty slot among the three room saves');
    await click(`#room-saves [data-save-slot="${slot}"]`);
    await waitSave(async () => await saveStatus() === `已保存到存档 ${slot}`, 'cloud room was not saved');
    await click('#close-room');
    return slot;
  }

  async function assertNoGuestSave() {
    await click(roomSettings);
    assert(await js(`document.getElementById('room-settings').open &&
      !document.getElementById('room-saves').checkVisibility() &&
      !document.querySelector('#room-saves [data-save-slot]')`), 'cloud guest was offered a room save');
    await click('#close-room');
  }

  async function restoreCloudRoom(index, owner, slot) {
    let ready, welcome;
    await click('#lobby-saves');
    await click(`#room-saves [data-load-slot="${slot}"]`);
    await click('#save-confirm:not([hidden]) #save-confirm-apply');
    try {
      ready = await desktopMessage(index, 'cloud_ready', 'desktop did not join the restored cloud room');
      welcome = await desktopMessage(index, 'welcome', 'restored cloud room did not admit its owner');
    } catch (error) {
      const status = await saveStatus();
      if (!status) throw error;
      throw Error(`${error.message}: ${status}`, { cause: error });
    }
    assert.match(ready.roomCode, /^[A-Z0-9]{6}$/);
    assert.notEqual(ready.roomCode, owner.roomCode, 'restore reused the live source room number');
    assert.notEqual(ready.roomId, owner.roomId, 'restore reused the live source room instance');
    assertGuestReady(ready, welcome.roomCode, true);
    assert(Array.isArray(ready.resumeFrom) && ready.resumeFrom.length > 0,
      'restored owner did not receive source-room metadata');
    assertIdentity(owner, welcome, ready);
    assert.equal(welcome.isHost, true);
    assert(!getRoom(), 'default cloud restore created a local server');
    const { sent } = await trace(index);
    assert.deepEqual(sent[0], { type: 'cloud_join', roomCode: ready.roomCode, clientUid: owner.clientUid });
    assert(sent[1]?.type === 'join' && sent[1].playerToken === owner.playerToken && !Object.hasOwn(sent[1], 'hostKey'),
      'restored owner did not use its original token to join the new room');
    assert(!sent.some(msg => msg.type === 'action'), 'desktop replayed an action after loading the save');
    await until(() => js(`document.getElementById('room-code-text').textContent.trim() === ${JSON.stringify(ready.roomCode)} &&
      document.getElementById('btn-pause-toggle').checkVisibility() &&
      document.getElementById('btn-pause-toggle').classList.contains('is-paused')`),
    'restored room did not display its new number and paused hand');
    return ready;
  }

  async function submitForm(code) {
    await js(`(()=>{
      const $ = id => document.getElementById(id);
      const code = ${JSON.stringify(code)};
      if (code) {
        const invite = $('join-invite');
        if (!invite.checkVisibility()) throw Error('room number must be visible without opening settings');
        invite.value = code;
        invite.dispatchEvent(new Event('input', { bubbles: true }));
      } else {
        $('create-presentation').value = 'classic';
        $('create-presentation').dispatchEvent(new Event('change', { bubbles: true }));
        $('create-game').value = 'poker';
        $('create-game').dispatchEvent(new Event('change', { bubbles: true }));
      }
    })()`);
    await click(code ? '#btn-join' : '#btn-create');
  }

  async function leaveDesktop(index) {
    await click('#btn-leave');
    await click('#btn-leave-confirm');
    await until(() => js(`document.getElementById('lobby').checkVisibility() &&
      !document.getElementById('table-screen').checkVisibility() && window.__cloudSmoke[${index}]?.closed === true`),
    'cloud exit did not close the socket cleanly and return to the lobby');
    assert(!(await trace(index)).sent.some(msg => msg.type === 'leave_room'), 'cloud exit sent a permanent leave');
  }

  async function joinDesktop(index, code, original) {
    await submitForm(code);
    const ready = await desktopMessage(index, 'cloud_ready', 'desktop did not receive cloud_ready');
    const returned = await desktopMessage(index, 'welcome', 'desktop did not rejoin using its original room code');
    assertGuestReady(ready, code);
    assertIdentity(original, returned);
    const sent = (await trace(index)).sent;
    assert.deepEqual(sent[0], { type: 'cloud_join', roomCode: code, clientUid: original.clientUid });
    assert(sent[1]?.type === 'join' && sent[1].playerToken === original.playerToken && !Object.hasOwn(sent[1], 'hostKey'),
      'desktop did not present its own token after cloud_ready');
    assert(!sent.some(msg => msg.type === 'action'), 'desktop replayed an action upon rejoin');
  }

  async function desktopRaise(target) {
    await click('#btn-open-raise');
    const preview = await js(`(()=>{
      const input = document.getElementById('bet-input');
      input.value = ${JSON.stringify(String(target))};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return document.getElementById('preview-main').textContent;
    })()`);
    assert.equal(preview, `加注到 ${target}`);
    await click('#btn-open-raise.is-confirm-raise');
  }

  async function installTrace() {
    await js(`(()=>{
      const $ = id => document.getElementById(id);
      for (const prefix of ['join', 'create']) {
        const settings = $(prefix+'-network-settings');
        const roomMode = $(prefix+'-room-mode');
        if (!settings.contains(roomMode) || settings.open || roomMode.checkVisibility()) {
          throw Error(prefix+' room mode is not inside collapsed network settings');
        }
        if (roomMode.value !== 'cloud' || !$(prefix+'-local-network').hidden) {
          throw Error('cloud is not the default room mode');
        }
        if ($(prefix+'-cloud-address') || $(prefix+'-cloud-key')) throw Error('unexpected cloud credential fields');
      }
      // Observe real frames without replacing the transport or the server.
      const records = window.__cloudSmoke = [];
      const sockets = new WeakMap();
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (raw) {
        if (this.url === ${JSON.stringify(new URL(url).href)}) {
          let record = sockets.get(this);
          if (!record) {
            record = { sent: [], received: [], closed: false };
            records.push(record);
            sockets.set(this, record);
            this.addEventListener('message', event => {
              if (typeof event.data === 'string') record.received.push(JSON.parse(event.data));
            });
            this.addEventListener('close', event => { record.closed = event.wasClean; });
          }
          if (typeof raw === 'string') record.sent.push(JSON.parse(raw));
        }
        return send.call(this, raw);
      };
    })()`);
  }

  try {
    await installTrace();
    let peer = join ? await enterPeer() : null;
    await submitForm(peer?.welcome.roomCode);
    const ready = await desktopMessage(0, 'cloud_ready', 'desktop did not receive cloud_ready');
    let desktop = await desktopMessage(0, 'welcome', 'cloud form did not connect');
    await until(() => js(`document.getElementById('conn-ping').title.includes('平均')`), 'cloud RTT tooltip missing');
    assert(!getRoom(), 'unexpected local room');
    const code = await js(`document.getElementById('room-code-text').textContent.trim()`);
    assert.match(code, /^[A-Z0-9]{6}$/);
    assert.equal(code, desktop.roomCode);
    if (join) {
      assertGuestReady(ready, code);
      assert.deepEqual((await trace(0)).sent[0], { type: 'cloud_join', roomCode: code, clientUid: desktop.clientUid });
      assert(!(await trace(0)).sent[1]?.playerToken, 'fresh join unexpectedly sent a player token');
      await click('#opponents [data-seat-index="1"] .is-seat-pick');
      desktop = await desktopMessage(0, 'welcome', 'desktop friend did not take seat 1', msg => msg.seatIndex === 1);
    } else {
      peer = await enterPeer(code);
    }
    const originalPeer = peer.welcome;
    const desktopSeat = join ? 1 : 0;
    const peerSeat = 1 - desktopSeat;
    assert.equal(desktop.seatIndex, desktopSeat);
    assert.equal(originalPeer.seatIndex, peerSeat);
    assert.equal(desktop.roomId, originalPeer.roomId);
    assert(desktop.playerToken && desktop.playerToken !== originalPeer.playerToken, 'the two players must have distinct tokens');
    const credentialKey = { address: url, roomId: desktop.roomId, clientUid: desktop.clientUid };
    await until(async () => await js(`window.holdlab.recallCloudPlayer(${JSON.stringify(credentialKey)})`) === desktop.playerToken,
      'desktop credential store did not recall the server-issued token');

    await desktopState(0, 'desktop did not see both seated players', v => v.seats[0]?.connected && v.seats[1]?.connected);
    if (join) peer.send({ type: 'start_hand' });
    else {
      await click('#btn-start');
      await click('#save-start');
    }
    const initial = await desktopState(0, 'cloud poker hand did not start', v => v.phase === 'preflop' && v.pot === 30);
    const handId = initial.handId;
    const raise = (targetStreetBet, actionId) => ({ type: 'action', handId, actionId, actionType: 'raise', targetStreetBet });
    assertPrivateCards(initial, desktopSeat, peerSeat);
    if (join) peer.send(raise(40, 'cloud-smoke-40'));
    else await desktopRaise(40);
    const before = await desktopState(0, 'first raise to 40 did not reach the desktop', v => v.pot === 60 && v.actingSeat === 1);
    assert.equal(before.seats[1].streetBet, 20);
    if (join) await desktopRaise(80);
    else peer.send(raise(80, 'cloud-smoke-80'));
    const [committed, peerView] = await Promise.all([
      desktopState(0, 'raise to 80 did not reach the desktop', v => v.pot === 120), peer.state(v => v.pot === 120)
    ]);
    assert.equal(committed.seats[1].streetBet, 80);
    assert.equal(committed.seats[1].stack, before.seats[1].stack - 60);
    assert.equal(peerView.seats[1].stack, committed.seats[1].stack);
    assertPrivateCards(committed, desktopSeat, peerSeat);
    assertPrivateCards(peerView, peerSeat, desktopSeat);
    const actions = (await trace(0)).sent.filter(msg => msg.type === 'action');
    assert.equal(actions.length, 1, 'desktop must confirm exactly one raise');
    assert.equal(actions[0].targetStreetBet, join ? 80 : 40);

    let savedSlot;
    if (join) await assertNoGuestSave();
    else {
      assert.equal(committed.paused, false, 'source hand must be live at save time');
      // Save before the first disconnect, which can transfer the original host role to the friend.
      savedSlot = await saveCloudRoom();
    }

    function assertSameHand(view, perspective) {
      assert.equal(view.handId, handId);
      assert.equal(view.phase, committed.phase);
      assert.equal(view.buttonSeat, committed.buttonSeat);
      assert.equal(view.actingSeat, committed.actingSeat);
      assert.deepEqual(view.board, committed.board);
      assert.equal(view.pot, 120);
      assert.equal(view.seats[1].streetBet, 80);
      assert.equal(view.seats[1].stack, before.seats[1].stack - 60);
      assert.deepEqual(view.seats.slice(0, 2).map(seat => seat.totalCommitted),
        committed.seats.slice(0, 2).map(seat => seat.totalCommitted));
      assert.deepEqual(view.handActions, committed.handActions);
      assertPrivateCards(view, perspective.viewerSeat, 1 - perspective.viewerSeat);
      assert.deepEqual(view.seats[perspective.viewerSeat].holeCards, perspective.seats[perspective.viewerSeat].holeCards);
    }

    // First return while the other player stays in the room.
    await leaveDesktop(0);
    assertSameHand(await peer.state(v => v.seats[desktopSeat]?.connected === false), peerView);
    await joinDesktop(1, code, desktop);
    assertSameHand(await desktopState(1, 'desktop did not restore its hand', v => v.viewerSeat === desktopSeat), committed);
    await peer.state(v => v.seats[desktopSeat]?.connected === true);

    // Then return through the same room number with no client keeping it open.
    await leaveDesktop(1);
    await peer.state(v => v.seats[desktopSeat]?.connected === false);
    await peer.close();
    const earlierConnections = await Promise.all([0, 1].map(trace));
    // A real reload clears the renderer token cache: the form must recover the saved token via IPC.
    const loaded = once(wc, 'did-finish-load', { signal: AbortSignal.timeout(15000) });
    wc.reload();
    await loaded;
    await installTrace();
    await joinDesktop(0, code, desktop);
    const alone = await desktopState(0, 'both-offline room did not retain the peer seat',
      v => v.viewerSeat === desktopSeat && v.seats[peerSeat]?.connected === false);
    assertSameHand(alone, committed);
    peer = await enterPeer(code, originalPeer.playerToken);
    assertIdentity(originalPeer, peer.welcome);
    assertSameHand(await peer.state(v => v.seats[desktopSeat]?.connected === true), peerView);
    assertSameHand(await desktopState(0, 'desktop did not see peer return', v => v.seats[peerSeat]?.connected === true), committed);

    const latestConnection = await trace(0);
    let restoredConnection;
    if (savedSlot) {
      const item = await js(`window.holdlab.listRoomSaves({ ownerUid: ${JSON.stringify(desktop.clientUid)} })
        .then(items => items.find(item => item.slot === ${savedSlot}))`);
      assert(item && !item.empty && !item.broken && item.cloud === true, 'saved slot was not listed as a local cloud room save');
      assert.equal(item.summary.roomCode, code);

      // Leave the friend on the original room so loading must pick a new room number.
      await leaveDesktop(0);
      assertSameHand(await peer.state(v => v.seats[desktopSeat]?.connected === false), peerView);
      const restoredRoom = await restoreCloudRoom(1, desktop, savedSlot);
      const restoredOwner = await desktopState(1, 'restored hand did not retain the original offline friend seat',
        v => v.viewerSeat === desktopSeat && v.seats[peerSeat]?.connected === false);
      assertSameHand(restoredOwner, committed);
      assert.equal(restoredOwner.paused, true);

      const restoredPeer = await enterPeer(restoredRoom.roomCode, originalPeer.playerToken, true);
      assertIdentity(originalPeer, restoredPeer.welcome, restoredRoom);
      const [ownerView, friendView] = await Promise.all([
        desktopState(1, 'restored owner did not see the friend join the new room', v => v.seats[peerSeat]?.connected === true),
        restoredPeer.state(v => v.viewerSeat === peerSeat && v.seats[desktopSeat]?.connected === true)
      ]);
      assertSameHand(ownerView, committed);
      assertSameHand(friendView, peerView);
      assert.equal(ownerView.paused, true);
      assert.equal(friendView.paused, true);
      restoredConnection = await trace(1);
    }
    const desktopFrames = JSON.stringify([...earlierConnections, latestConnection, restoredConnection].filter(Boolean).map(c => c.received));
    const peerFrames = JSON.stringify(peers.map(c => c.inbox));
    assert(!desktopFrames.includes(originalPeer.playerToken), 'desktop received the peer reconnect token');
    assert(!peerFrames.includes(desktop.playerToken), 'peer received the desktop reconnect token');
    const hostKey = join ? peers[0].inbox.find(msg => msg.type === 'cloud_ready').hostKey : ready.hostKey;
    assert(hostKey && !(join ? desktopFrames : peerFrames).includes(hostKey), 'room admission disclosed the creator bootstrap key');
    assert(!latestConnection.sent.some(msg => msg.type === 'action'), 'desktop replayed an action after both players rejoined');
    if (restoredConnection) process.stdout.write('CLOUD_SAVE_RESTORE_OK\n');
    process.stdout.write(`CLOUD_${join ? 'JOIN' : 'CREATE'}_OK\n`);
  } finally {
    for (const { ws } of peers) ws.terminate();
    await service.stop();
  }
};