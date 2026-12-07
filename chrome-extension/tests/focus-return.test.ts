import test from "node:test"
import assert from "node:assert/strict"
import { chooseFocusTarget } from "../src/sidepanel/navigation/focus-return"

test("#919 focus returns to a still-visible opener, else the fallback, else nowhere", () => {
  assert.equal(chooseFocusTarget({ openerVisible: true, fallbackVisible: true }), "opener")
  assert.equal(chooseFocusTarget({ openerVisible: true, fallbackVisible: false }), "opener")
  assert.equal(chooseFocusTarget({ openerVisible: false, fallbackVisible: true }), "fallback")
  assert.equal(chooseFocusTarget({ openerVisible: false, fallbackVisible: false }), "none")
})
