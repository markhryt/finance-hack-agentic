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

test("DEPOSITOR_UNINSURED=on: Max and Zoe hold more than the insured limit; Ava stays insured", async () => {
  const { personaBalance } = await import("./door.ts");
  const ava = { id: "ai-ava", balance: 20_000 }, max = { id: "ai-max", balance: 20_000 }, zoe = { id: "ai-zoe", balance: 20_000 };
  assert.equal(personaBalance(max), 20_000);
  process.env.DEPOSITOR_UNINSURED = "on";
  try {
    assert.deepEqual([ava, max, zoe].map(personaBalance), [20_000, 300_000, 400_000]);
  } finally { delete process.env.DEPOSITOR_UNINSURED; }
});
