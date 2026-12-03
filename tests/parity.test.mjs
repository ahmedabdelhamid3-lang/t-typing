// Keeps browser helpers and the server helpers identical, and the server scenarios in sync with scenarios.js.
import test from "node:test";
import assert from "node:assert/strict";
import { scoreTurn, normalizeText } from "../supabase/functions/app-api/logic.ts";
import { BUILTIN_SCENARIOS } from "../supabase/functions/app-api/builtin_scenarios.ts";
import { loadClientScenarios } from "../scripts/gen-scenarios.mjs";

await import("../textutil.js"); // classic script: attaches TextUtil to globalThis
const TextUtil = globalThis.TextUtil;
const samples = [
  ["أهلاً بك", "اهلا بك"], ["يا فندم ١٢٣", "يا فندم 123"], ["مدرسة", "مدرسه"], ["على", "علي"],
  ["Hello  World", "hello world"], ["كـــلام", "كلام"], ["", "abc"], ["abc", ""], ["مساء الخير", "مساء  الخيرر"]
];

test("textutil.js matches logic.ts", () => {
  for (const [target, typed] of samples) {
    assert.equal(TextUtil.normalize(typed), normalizeText(typed));
    assert.deepEqual(TextUtil.scoreTurn(target, typed), scoreTurn(target, typed));
  }
});

test("builtin_scenarios.ts is generated from the current scenarios.js", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(BUILTIN_SCENARIOS)), JSON.parse(JSON.stringify(loadClientScenarios())),
    "Run: node scripts/gen-scenarios.mjs");
});
