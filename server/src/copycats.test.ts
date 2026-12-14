import test from "node:test";
import assert from "node:assert/strict";
import { parseDelays } from "./copycats.ts";

test("copycat delays: unset or empty means the default, not one copycat at 0 ms", () => {
  assert.deepEqual(parseDelays(undefined, [9000, 16000]), [9000, 16000]);
  assert.deepEqual(parseDelays("", [9000, 16000]), [9000, 16000]);
  assert.deepEqual(parseDelays(" 300, 1500 ", [1]), [300, 1500]);
  assert.deepEqual(parseDelays("x,-5", [7]), [7]);
});
