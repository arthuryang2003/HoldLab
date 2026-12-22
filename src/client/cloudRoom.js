(function () {
  'use strict';

  const JOIN_TIMEOUT_MS = 12000;

  function normalizeAddress(input) {
    const raw = String(input ?? '').trim();
    if (!/^wss?:\/\/(?:\[[0-9a-f:.]+\]|[^\s:/\\@?#\[\]]+)(?::[0-9]{1,5})?\/?$/i.test(raw)) return '';
    let url;
    try { url = new URL(raw); } catch (_) { return ''; }
    if (!url.hostname || url.port === '0') return '';
    if (url.protocol === 'ws:' && url.hostname !== 'localhost' && url.hostname !== '[::1]' && !/^127(?:\.\d{1,3}){3}$/.test(url.hostname)) return '';
    return `${url.protocol}//${url.host}`;
  }

  function normalizeRoomCode(input) {
    const value = String(input ?? '').trim();
    return /^[a-z0-9]{6}$/i.test(value) ? value.toUpperCase() : '';
  }

  function hello({ cloud, roomCode }, clientUid) {
    return roomCode
      ? { type: 'cloud_join', roomCode, clientUid }
      : { type: 'cloud_create', options: cloud.createOptions };
  }

  function ready(message, requestedCode, expectedRoomId) {
    if (!message || message.type !== 'cloud_ready') return null;
    const roomCode = normalizeRoomCode(message.roomCode);
    const roomId = message.roomId;
    const creating = !requestedCode;
    if (!roomCode || (requestedCode && roomCode !== requestedCode) ||
        typeof roomId !== 'string' || !roomId || (expectedRoomId && roomId !== expectedRoomId) ||
        typeof message.walkEnabled !== 'boolean' ||
        (creating && (typeof message.hostKey !== 'string' || !message.hostKey))) return null;
    return { roomCode, roomId, walkEnabled: message.walkEnabled,
      ...(creating ? { hostKey: message.hostKey } : {}) };
  }

  function failureMessage(message, fallback) {
    return (typeof message === 'string' && message.trim().slice(0, 200)) || fallback;
  }

  const api = { JOIN_TIMEOUT_MS, normalizeAddress, normalizeRoomCode, hello, ready, failureMessage };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.HoldLabCloudRoom = api;
})();
