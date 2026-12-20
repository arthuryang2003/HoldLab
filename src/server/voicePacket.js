'use strict';

const MAX_VOICE_BACKLOG = 4096;
const PCM_FRAME = /^[A-Za-z0-9+/]{853}[AQgw]==$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

// The negotiated wire format is a single 20 ms, mono Opus frame (RFC 6716 §3).
// Bound native decoding work before forwarding: reject packets with excess
// duration, multiple frames, stereo, or out-of-range / noncanonical encoding.
function validVoiceFrame(audio, codec) {
  if (typeof audio !== 'string') return false;
  if (codec === undefined) return audio.length === 856 && PCM_FRAME.test(audio);
  if (codec !== 'opus' || audio.length < 4 || audio.length > 344 || !BASE64.test(audio)) return false;
  const packet = Buffer.from(audio, 'base64');
  if (packet.length < 2 || packet.length > 256 || packet.toString('base64') !== audio) return false;
  const toc = packet[0], config = toc >> 3;
  return (toc & 7) === 0 && (config < 12 ? config % 4 === 1 : config < 16 ? config % 2 === 1 : config % 4 === 3);
}

module.exports = { MAX_VOICE_BACKLOG, validVoiceFrame };
