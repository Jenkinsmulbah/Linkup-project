const test = require("node:test");
const assert = require("node:assert/strict");
const { isAtLeast18 } = require("../src/age-eligibility");

const today = new Date("2026-12-23T12:00:00.000Z");

test("accepts a date of birth when the person has turned 18", () => {
  assert.equal(isAtLeast18("2008-12-23", today), true);
  assert.equal(isAtLeast18("2000-01-01", today), true);
});

test("rejects a date of birth before the 18th birthday", () => {
  assert.equal(isAtLeast18("2008-12-24", today), false);
  assert.equal(isAtLeast18("2010-05-10", today), false);
});

test("rejects future, malformed and impossible dates", () => {
  assert.equal(isAtLeast18("2027-01-01", today), false);
  assert.equal(isAtLeast18("2008-02-30", today), false);
  assert.equal(isAtLeast18("23-12-2000", today), false);
  assert.equal(isAtLeast18("", today), false);
});
