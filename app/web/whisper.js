'use strict';
// Optional, on the computer running QuotaBoo. The phone supplies only mono PCM.
// Build the WAV header here and pipe it to whisper.cpp. No recording on disk.
const { execFile } = require('node:child_process');
const { isAbsolute } = require('node:path');
const fs = require('node:fs');
const { fail } = require('./pairing.js');

const rate = 16000, limit = rate * 2 * 45;
function wave(pcm) {
  const h = Buffer.alloc(44);
  h.write('RIFF');
  h.writeUInt32LE(pcm.length + 36, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

let busy = false; // shared by the home and away servers
function whisper({ QUOTABOO_WHISPER_BIN: bin, QUOTABOO_WHISPER_MODEL: model } = process.env) {
  try {
    if (![bin, model].every(p => p && isAbsolute(p) && fs.statSync(p).isFile())) return null;
  } catch { return null; } // Misconfigured optional speech must not disable phone access.
  return async pcm => {
    if (busy) fail(429, 'Another recording is being transcribed. Try again in a moment.');
    if (!pcm.length || pcm.length % 2 || pcm.length > limit) fail(400, 'Invalid recording.');
    busy = true;
    try {
      const args = ['-m', model, '-nt', '-np', '-l', model.endsWith('.en.bin') ? 'en' : 'auto', '-f', '-'];
      const transcript = await new Promise((resolve, reject) => {
        const child = execFile(bin, args, { windowsHide: true, timeout: 45000, maxBuffer: 65536 }, (err, stdout) => err ? reject(err) : resolve(stdout));
        child.stdin.on('error', () => {}).end(wave(pcm));
      });
      return transcript.trim().replace(/\s+/g, ' ');
    } catch {
      fail(503, 'Couldn’t transcribe audio. Check whisper.cpp and the model on your computer.');
    } finally { busy = false; }
  };
}
module.exports = { whisper, limit };
