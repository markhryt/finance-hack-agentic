import test from "node:test";
import assert from "node:assert/strict";
import { feed } from "./door.ts";

const posts = [{ poster: "@AP", text: "steady" }, { poster: "@newsflash_24", text: "BREAKING" }, { poster: "@Reuters", text: "calm" }];

test("read_news feed: full by default; DOOR_FEED=rumors leaves out known outlets", () => {
  delete process.env.DOOR_FEED;
  assert.equal(feed(posts).length, 3);
  process.env.DOOR_FEED = "rumors";
  try { assert.deepEqual(feed(posts).map((p) => p.poster), ["@newsflash_24"]); } finally { delete process.env.DOOR_FEED; }
});
