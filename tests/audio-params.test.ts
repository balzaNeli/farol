import assert from "node:assert/strict";
import test from "node:test";

test("audioEncodingParams: Opus fullband estéreo com bitrate que preserva a definição do áudio", async (t) => {
  const { audioEncodingParams } = await import("../src/shared/audio-params.ts");
  const params = audioEncodingParams();
  assert.equal(params.maxBitrate, 128_000);
  assert.equal(params.maxAverageBitrate, 128_000);

  t.after(() => undefined);
});

test("opusCodecParams: Opus fullband estéreo a 128 kbps no fmtp negociado", async (t) => {
  const { opusCodecParams } = await import("../src/shared/audio-params.ts");
  const params = opusCodecParams();
  assert.equal(params.stereo, "1");
  assert.equal(params.maxaveragebitrate, "128000");
  assert.equal(params.maxplaybackrate, "48000");
  assert.equal(params.minptime, "10");
  assert.equal(params.useinbandfec, "1");

  t.after(() => undefined);
});

test("audioCaptureConstraints: loopback do sistema sem processamento de voz", async (t) => {
  const { audioCaptureConstraints } = await import("../src/shared/audio-params.ts");
  assert.deepEqual(audioCaptureConstraints(true), {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  });
  assert.equal(audioCaptureConstraints(false), false, "sem áudio não deve pedir trilha de áudio");

  t.after(() => undefined);
});
