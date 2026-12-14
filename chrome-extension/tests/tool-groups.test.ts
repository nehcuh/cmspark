import test from "node:test"
import assert from "node:assert/strict"
import { CONTEXT_PANEL_TABS } from "../src/sidepanel/components/ContextPanelHost"
import { contextBarOverflowTabsForLevel, contextBarTabsForLevel } from "../src/sidepanel/mode/mode-controller"
import { COMPOSE_SECTIONS } from "../src/sidepanel/composer/meta-slash"
import { resourceDirectory, toolGroups } from "../src/sidepanel/navigation/tool-groups"

test("tool groups keep the existing primary order", () => {
  assert.deepEqual(toolGroups("chat")[0].ids, ["skills", "knowledge", "history"])
  assert.deepEqual(toolGroups("browser")[0].ids, ["tabs", "skills"])
  for (const level of ["chat", "browser", "computer"] as const) {
    assert.deepEqual(toolGroups(level)[0].ids, contextBarTabsForLevel(level))
    assert.deepEqual(toolGroups(level)[1].ids, contextBarOverflowTabsForLevel(level))
    const ids = toolGroups(level).flatMap(group => group.ids)
    assert.deepEqual([...ids].sort(), CONTEXT_PANEL_TABS.map(tab => tab.id).sort())
    assert.equal((ids as string[]).includes("shell"), false)
  }
})

test("#1092: all tools appear once, with identical names and scope across surfaces", () => {
  const all = resourceDirectory("").flatMap(group => group.ids)
  assert.deepEqual([...all].sort(), CONTEXT_PANEL_TABS.map(tab => tab.id).sort())
  for (const item of COMPOSE_SECTIONS) {
    const tab = CONTEXT_PANEL_TABS.find(t => t.id === item.panelId)!
    assert.equal(item.titleZh, tab.label)
    assert.equal(item.hint, tab.hint)
  }
  for (const [query, id] of [["专家", "packs"], ["日志", "history"], ["纪要", "meeting"], [" /MCP  ", "mcp"], ["技能 步骤", "skills"]]) {
    assert.deepEqual(resourceDirectory(query).flatMap(group => group.ids), [id])
  }
  assert.deepEqual(resourceDirectory("未知入口"), [])
  assert.deepEqual(resourceDirectory("执行").flatMap(group => group.ids), ["board", "history"])
})
