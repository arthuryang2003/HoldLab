'use strict';

const os = require('os');
const crypto = require('crypto');

// Room code alphabet: uppercase letters + digits without confusing 0/O/1/I.
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateRoomCode(length = 6) {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += ROOM_CODE_ALPHABET[crypto.randomInt(ROOM_CODE_ALPHABET.length)];
  }
  return out;
}

function generateToken() {
  return crypto.randomUUID();
}

function generateHostKey() {
  return crypto.randomBytes(24).toString('hex');
}

function generateRoomId() {
  return `room-${crypto.randomBytes(6).toString('hex')}`;
}

/** All non-internal IPv4 addresses, in interface order. */
function getLanAddresses() {
  const result = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const addr of ifaces[name] || []) {
      const isV4 = addr.family === 'IPv4' || addr.family === 4;
      if (isV4 && !addr.internal && addr.address) result.push(addr.address);
    }
  }
  return result;
}

function getPrimaryLanAddress() {
  const list = getLanAddresses();
  return list.length ? list[0] : '127.0.0.1';
}

function formatInviteAddress(host, port) {
  return `${host}:${port}`;
}

/** 'IP:PORT/ROOMCODE' */
function formatInviteText(host, port, roomCode) {
  return `${formatInviteAddress(host, port)}/${roomCode}`;
}

/** 'IP:PORT/ROOMCODE#playerToken' */
function formatReconnectText(host, port, roomCode, playerToken) {
  return `${formatInviteText(host, port, roomCode)}#${playerToken}`;
}

/**
 * parseInvite('IP:PORT/CODE#token') -> { host, port, roomCode, playerToken }
 * Tolerates surrounding whitespace and an optional 'ws://' prefix.
 * Returns null when the text cannot be parsed.
 */
function parseInvite(text) {
  if (typeof text !== 'string') return null;
  let s = text.trim();
  if (!s) return null;
  s = s.replace(/^wss?:\/\//i, '');
  let playerToken = null;
  const hashIdx = s.indexOf('#');
  if (hashIdx >= 0) {
    playerToken = s.slice(hashIdx + 1).trim() || null;
    s = s.slice(0, hashIdx);
  }
  let roomCode = null;
  const slashIdx = s.indexOf('/');
  if (slashIdx >= 0) {
    roomCode = s.slice(slashIdx + 1).trim().replace(/\/+$/, '').toUpperCase() || null;
    s = s.slice(0, slashIdx);
  }
  const m = /^([^:\s]+):(\d{1,5})$/.exec(s.trim());
  if (!m) return null;
  const port = Number(m[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host: m[1], port, roomCode, playerToken };
}

module.exports = {
  ROOM_CODE_ALPHABET,
  generateRoomCode,
  generateToken,
  generateHostKey,
  generateRoomId,
  getLanAddresses,
  getPrimaryLanAddress,
  formatInviteAddress,
  formatInviteText,
  formatReconnectText,
  parseInvite
};
