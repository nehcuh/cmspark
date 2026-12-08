import test from "node:test"
import assert from "node:assert/strict"

import {
  claimSubmission,
  resetSubmissionClaims,
  submissionKey,
  trackedSubmissionCount,
} from "../src/ws/submission-dedupe"

test("a submission id is claimed once per thread", () => {
  resetSubmissionClaims()
  assert.equal(claimSubmission("t1", "quick-a"), true)
  assert.equal(claimSubmission("t1", "quick-a"), false, "the same user action must not run twice")
  assert.equal(claimSubmission("t1", "quick-b"), true, "a different submission is a different action")
  assert.equal(claimSubmission("t2", "quick-a"), true, "the same id on another thread is unrelated")
})

test("a missing id is never treated as a duplicate", () => {
  resetSubmissionClaims()
  assert.equal(claimSubmission("t1", ""), true)
  assert.equal(claimSubmission("", "quick-a"), true)
  assert.equal(trackedSubmissionCount(), 0)
})

test("claims are bounded and drop the oldest first", () => {
  resetSubmissionClaims()
  for (let i = 0; i < 2100; i++) claimSubmission("t1", `quick-${i}`)
  assert.ok(trackedSubmissionCount() <= 2048)
  assert.equal(claimSubmission("t1", "quick-2099"), false, "the newest claim survives")
  assert.equal(claimSubmission("t1", "quick-0"), true, "the oldest claim was dropped")
})

test("the key cannot collide across thread and submission boundaries", () => {
  assert.notEqual(submissionKey("a", "b\u0000c"), submissionKey("a\u0000b", "c"))
})
