import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const text = await readFile(new URL("../src/playback-checkpoint.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(text, { compilerOptions: {
  module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022,
}});
const { createPlaybackCheckpoint, isPlaybackBusy } =
  await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

test("frequent position updates schedule one full save and keep the latest position", () => {
  let next = 0;
  let time = 0;
  const scheduled = new Map();
  const saved = [];
  const checkpoint = createPlaybackCheckpoint(() => saved.push(time), {
    schedule(fn, ms) { assert.equal(ms, 5000); scheduled.set(++next, fn); return next; },
    cancel(id) { scheduled.delete(id); },
  });
  for (time = 0; time < 300; time++) checkpoint.mark();
  assert.equal(scheduled.size, 1);
  assert.equal(saved.length, 0);
  scheduled.get(1)();
  assert.deepEqual(saved, [300]);
  time = 345;
  checkpoint.mark();
  checkpoint.flush();
  checkpoint.flush();
  assert.equal(scheduled.size, 0);
  assert.deepEqual(saved, [300, 345]);
});

test("background work yields to playing, buffering (not paused), and paused seeking", () => {
  const video = (paused, seeking = false, ended = false) => ({ paused, seeking, ended });
  assert.equal(isPlaybackBusy(video(false)), true);
  assert.equal(isPlaybackBusy(video(true, true)), true);
  assert.equal(isPlaybackBusy(video(true)), false);
  assert.equal(isPlaybackBusy(video(false, false, true)), false);
});
