"""#857: 全部 / 某个项目 / 项目外。真实导航和对话管理入口，虚构项目与会话。

cd chrome-extension && uv run --no-project --with playwright python scripts/test-outside-project-filter.py
"""
import json
import subprocess
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

root = Path(__file__).resolve().parent.parent
LIST_KEY = "cmspark.project.list.v1"
ALPHA = "11111111-1111-4111-8111-111111111111"
EMPTY = "22222222-2222-4222-8222-222222222222"
alpha = {"id": ALPHA, "name": "Alpha", "created_at": "t", "updated_at": "t", "archived_at": None}
empty_named = {"id": EMPTY, "name": "空项目", "created_at": "t", "updated_at": "t", "archived_at": None}

def thread(tid, alias, project_id):
    return {
        "id": tid, "alias": alias, "project_id": project_id, "trashed_at": None,
        "created_at": "2026-12-07T08:00:00.000Z", "updated_at": "2026-12-07T08:00:00.000Z",
        "config_override": {}, "tool_whitelist": None, "pinned_tabs": [], "active_skill_ids": [],
    }

def release_latest(page, key, seed):
    page.wait_for_function("(key) => window.storageWaiters.some(item => item.key === key)", arg=key)
    generation = page.evaluate("(key) => window.storageWaiters.filter(item => item.key === key).at(-1).generation", key)
    released = page.evaluate(
        """(arg) => {
          const index = window.storageWaiters.findIndex(item => item.key === arg.key && item.generation === arg.generation)
          if (index < 0) return false
          const item = window.storageWaiters.splice(index, 1)[0]
          item.callback(arg.seed)
          return true
        }""",
        {"key": key, "generation": generation, "seed": seed},
    )
    assert released

def titles(scope):
    return [text.strip() for text in scope.get_by_role("button").all_inner_texts()]

def launch(playwright, directory, width):
    subprocess.run(["node", "scripts/render-project-navigation-fixture.cjs", directory, "--thread-manager"], cwd=root, check=True)
    browser = playwright.chromium.launch(channel="chrome", headless=True, args=["--no-sandbox", "--disable-dev-shm-usage"])
    page = browser.new_page(viewport={"width": width, "height": 900})
    page.set_default_timeout(8000)
    page.goto((Path(directory) / "index.html").as_uri())
    cache = {LIST_KEY: json.dumps({"format": 1, "revision": 3, "fetchedAt": "t", "projects": [alpha, empty_named]})}
    release_latest(page, LIST_KEY, cache)
    page.evaluate(
        "(rows) => window.dispatchUI({type:'SET_THREADS', threads: rows})",
        [thread("in-1", "项目内笔记", ALPHA), thread("out-1", "项目外备忘", None)],
    )
    return browser, page

def show_navigation(page):
    nav = page.get_by_role("navigation", name="工作区")
    if not nav.is_visible():
        page.get_by_role("button", name="打开工作区导航").click()
    return nav

def recent(nav):
    return nav.get_by_role("region", name="最近对话")

def assert_filters(nav):
    group = nav.get_by_role("group", name="最近对话的项目筛选")
    expect(group.get_by_role("button", name="全部")).to_have_attribute("aria-pressed", "true")
    body = recent(nav)
    assert "项目内笔记" in titles(body) and "项目外备忘" in titles(body)
    nav.get_by_role("button", name="Alpha", exact=True).click()
    shown = titles(body)
    assert "项目内笔记" in shown and "项目外备忘" not in shown
    nav.get_by_role("button", name="空项目", exact=True).click()
    shown = titles(body)
    assert "项目内笔记" not in shown and "项目外备忘" not in shown
    group.get_by_role("button", name="项目外").click()
    expect(body.get_by_role("status")).to_contain_text("只显示项目外的对话")
    shown = titles(body)
    assert shown.count("项目外备忘") == 1 and "项目内笔记" not in shown
    assert page_sent_no_membership_change(nav)
    group.get_by_role("button", name="全部").click()
    shown = titles(body)
    assert "项目内笔记" in shown and "项目外备忘" in shown

def page_sent_no_membership_change(nav):
    return nav.page.evaluate("!window.sent.some(m => m.type==='thread.project.set' || m.type==='project.create')")

def assert_manager(page):
    page.get_by_role("button", name="管理对话", exact=True).click()
    dialog = page.get_by_role("dialog", name="对话管理")
    expect(dialog).to_be_visible()
    group = dialog.get_by_role("group", name="对话的项目筛选")
    assert "项目内笔记" in dialog.inner_text() and "项目外备忘" in dialog.inner_text()
    group.get_by_role("button", name="项目外").click()
    expect(dialog.get_by_role("status")).to_contain_text("只显示项目外的对话")
    text = dialog.inner_text()
    assert "项目外备忘" in text and "项目内笔记" not in text
    group.get_by_role("button", name="全部").click()
    text = dialog.inner_text()
    assert "项目外备忘" in text and "项目内笔记" in text
    dialog.get_by_role("button", name="关闭历史对话").click()
    expect(dialog).to_be_hidden()

with tempfile.TemporaryDirectory(prefix="cmspark-outside-project-") as directory:
    with sync_playwright() as playwright:
        browser, page = launch(playwright, directory, 1000)
        nav = show_navigation(page)
        nav.locator("summary").filter(has_text="项目").first.click()
        page.get_by_role("button", name="Alpha", exact=True).wait_for()
        assert_filters(nav)
        assert_manager(page)
        browser.close()
        browser, page = launch(playwright, directory, 390)
        nav = show_navigation(page)
        nav.locator("summary").filter(has_text="项目").first.click()
        page.get_by_role("button", name="空项目", exact=True).wait_for()
        assert_filters(nav)
        browser.close()
print("outside project filter ok")
