'use strict';

const os = require('os');
const crypto = require('crypto');
const { isIPv4, isIPv6 } = require('net');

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

/** Prefer private LAN IPv4, then other IPv4, CGNAT IPv4 and global IPv6. */
function getLanAddresses() {
  const privateIpv4 = [];
  const otherIpv4 = [];
  const cgnatIpv4 = [];
  const globalIpv6 = [];
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const { address, internal, family } of addresses || []) {
      if (internal || !address) continue;

      if (family === 'IPv4' || family === 4) {
        const [first, second] = address.split('.').map(Number);
        if (first === 10 || (first === 192 && second === 168) ||
            (first === 172 && second >= 16 && second <= 31)) {
          privateIpv4.push(address);
        } else if (first === 100 && second >= 64 && second <= 127) {
          cgnatIpv4.push(address);
        } else {
          otherIpv4.push(address);
        }
      } else if ((family === 'IPv6' || family === 6) && /^[23][\da-f]{3}:/i.test(address)) {
        // Global unicast IPv6 addresses are within 2000::/3.
        globalIpv6.push(address);
      }
    }
  }
  return [...privateIpv4, ...otherIpv4, ...cgnatIpv4, ...globalIpv6];
}

function getPrimaryLanAddress() {
  return getLanAddresses().find(isIPv4) || '127.0.0.1';
}

function formatInviteAddress(host, port) {
  return `${isIPv6(host) ? `[${host}]` : host}:${port}`;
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
  const m = /^(\[[^\]\s]+\]|[^:[\]\s]+):(\d{1,5})$/.exec(s.trim());
  if (!m) return null;
  let host = m[1];
  if (host.startsWith('[')) {
    host = host.slice(1, -1);
    if (!isIPv6(host) || host.includes('%')) return null;
  }
  const port = Number(m[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port, roomCode, playerToken };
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
