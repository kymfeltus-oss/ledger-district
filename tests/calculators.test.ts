import assert from "node:assert/strict";
import test from "node:test";
import { automationReturn, breakEvenUnits, cleanupEstimate } from "../lib/calculators.ts";

test("estimates cleanup using the entered assumptions", () => {
  assert.equal(cleanupEstimate(4, 2.5, 80), 800);
});
test("calculates first-year automation savings and handles zero cost", () => {
  assert.deepEqual(automationReturn(10, 50, 1000, 50), { net: 4400, returnPercent: 275 });
  assert.deepEqual(automationReturn(10, 50, 0, 0), { net: 6000, returnPercent: null });
});
test("rounds up break-even units using cents and rejects nonpositive margin", () => {
  assert.equal(breakEvenUnits(1, 0.3, 0.1), 5);
  assert.equal(breakEvenUnits(100, 14, 5), 12);
  assert.equal(breakEvenUnits(100, 5, 5), null);
});
