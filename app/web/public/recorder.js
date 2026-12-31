'use strict';
// The computer expects 16 kHz mono, signed 16-bit little-endian samples. Average
// over each output sample at the device's actual rate (often 44.1 or 48 kHz).
class VoiceRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.phase = this.sum = this.samples = this.index = this.blocks = 0;
    this.block = new DataView(new ArrayBuffer(3200)); // 100 ms
  }
  process(inputs) {
    const channel = inputs[0][0];
    if (!channel) return true;
    for (const value of channel) {
      this.sum += value;
      this.samples++;
      this.phase += 16000;
      if (this.phase < sampleRate) continue;
      this.phase -= sampleRate;
      this.block.setInt16(this.index, Math.min(32767, Math.max(-32768, this.sum / this.samples * 32768)), true);
      this.sum = this.samples = 0;
      this.index += 2;
      if (this.index === this.block.byteLength) {
        const { buffer } = this.block;
        this.port.postMessage(buffer, [buffer]);
        if (++this.blocks === 450) return false;
        this.block = new DataView(new ArrayBuffer(3200));
        this.index = 0;
      }
    }
    return true;
  }
}
registerProcessor('voice-recorder', VoiceRecorder);
