import assert from "node:assert/strict";
import test from "node:test";

test("audioEncodingParams: Opus fullband estéreo com bitrate que preserva a definição do áudio", async (t) => {
  const { audioEncodingParams } = await import("../src/shared/audio-params.ts");
  const params = audioEncodingParams();
  assert.equal(params.maxBitrate, 128_000);
  assert.equal(params.maxAverageBitrate, 128_000);

  t.after(() => undefined);
});
