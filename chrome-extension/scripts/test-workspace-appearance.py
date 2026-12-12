"""Exercise the production extension UI with an isolated, seeded Companion fixture.

Build companion first. Run from chrome-extension via
uv run --no-project --with playwright python scripts/test-workspace-appearance.py
Pass --screenshots DIR to save workspace and conversation previews.
"""
import argparse
import subprocess
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


project = Path(__file__).resolve().parent.parent
parser = argparse.ArgumentParser()
parser.add_argument("--screenshots", type=Path)
screenshots = parser.parse_args().screenshots
if screenshots:
    screenshots.mkdir(parents=True, exist_ok=True)


def shot(page, name):
    if screenshots:
        page.screenshot(path=str(screenshots / (name + ".png")))


def message(role, key, content):
    return dict(role=role, id=key, thread_id="demo-0",
                created_at="2026-11-27T10:00:00Z", content=content)


def reject_returns_to_composer(page, field):
    field.focus()
    page.evaluate(
        """request => window.dispatchUI({type:'ADD_SECURITY_CONFIRMATION', request})""",
        {"confirmation_id": "focus-1", "tool_name": "evaluate", "dangerous_apis": [], "code_preview": "虚构确认"},
    )
    deny = page.get_by_role("button", name="拒绝", exact=True)
    expect(deny).to_be_focused()
    page.keyboard.press("Escape")
    page.evaluate("() => window.dispatchUI({type:'REMOVE_SECURITY_CONFIRMATION', confirmationId:'focus-1'})")
    expect(field).to_be_focused()
    page.keyboard.press("Tab")
    assert page.evaluate("() => document.activeElement?.getAttribute('aria-label')") != "复制"


with tempfile.TemporaryDirectory(prefix="cmspark-extension-theme-") as directory:
    subprocess.run(["node", "scripts/render-workspace-fixture.cjs", directory], cwd=project, check=True)
    server = subprocess.Popen(["node", "scripts/personal-workspace-ui-fixture.cjs", directory],
                              cwd=project, stdout=subprocess.PIPE, text=True)
    try:
        url = server.stdout.readline().strip()
        if not url.startswith("http://127.0.0.1:"):
            raise RuntimeError("Local workspace fixture failed to start")
        with sync_playwright() as pw:
            browser = pw.chromium.launch(channel="chrome", headless=True)
            page = browser.new_page(viewport={"width":1000, "height":740}, locale="zh-CN",
                                    color_scheme="light", reduced_motion="reduce")
            page.set_default_timeout(6000)
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.goto(url)
            expect(page.get_by_role("heading", name="今天及已逾期")).to_be_visible()
            expect(page.get_by_role("banner", name="状态栏")).to_contain_text("个人工作台")
            expect(page.get_by_role("region", name="最近会议")).to_contain_text("暂无会议记录")
            shot(page, "extension-workspace")
            for width, theme in [(1440, "light"), (1000, "dark"), (760, "light"), (390, "dark"), (320, "light")]:
                page.set_viewport_size({"width": width, "height": 800})
                page.emulate_media(color_scheme=theme)
                today = page.get_by_role("region", name="今日工作区")
                expect(today.get_by_role("button", name="开始会议")).to_be_visible()
                expect(today.locator(".cm-personal-section-title h2 svg")).to_have_count(3)
                assert today.evaluate("el => el.scrollWidth <= el.clientWidth"), (width, theme)
                more = today.locator(".cm-workbench-more summary")
                more.focus()
                page.keyboard.press("Enter")
                tools = today.locator(".cm-workbench-more[open] > div")
                expect(tools).to_be_visible()
                assert tools.evaluate("el => el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= innerWidth")
                page.keyboard.press("Enter")
                expect(tools).to_have_count(0)
                shot(page, f"today-{width}-{theme}")
            page.set_viewport_size({"width": 1000, "height": 740})
            nav = page.get_by_role("navigation", name="主要功能")
            nav.get_by_role("button", name="会议", exact=True).click()
            history = page.get_by_role("region", name="历史会议")
            expect(history).to_contain_text("暂无会议记录")
            def create_meeting(title):
                result = page.request.post(url.split("/tabs/")[0] + "/fixture",
                                           data={"type":"meeting.create", "v":1, "title":title})
                assert result.json()["type"] == "meeting.created"
            create_meeting("窗口外新建的会议")
            page.evaluate("window.emitRuntime({type:'meeting.list_changed',v:1})")
            expect(history).to_contain_text("窗口外新建的会议")
            nav.get_by_role("button", name="今日", exact=True).click()
            create_meeting("返回会议栏目时刷新")
            nav.get_by_role("button", name="会议", exact=True).click()
            expect(history).to_contain_text("返回会议栏目时刷新")
            nav.get_by_role("button", name="对话", exact=True).click()
            work_field = page.get_by_role("textbox", name="消息内容")
            # Startup may keep the fixture thread or clear it. Drive both states.
            page.evaluate("() => window.dispatchUI({type:'SET_ACTIVE_THREAD', threadId:null})")
            expect(work_field).to_have_attribute("placeholder", "输入第一条消息…")
            page.get_by_role("navigation", name="工作区").get_by_role("region", name="最近对话").get_by_role("button", name="发布 v2.8", exact=False).click()
            expect(work_field).to_have_attribute("placeholder", "描述任务，或粘贴截图…")
            reject_returns_to_composer(page, work_field)
            page.get_by_role("navigation", name="工作区").get_by_role("button", name="设置", exact=True).click()
            expect(page.get_by_role("dialog", name="设置")).to_be_visible()
            page.get_by_role("button", name="关闭设置").click()
            expect(page.get_by_role("navigation", name="工作区").get_by_role("button", name="设置", exact=True)).to_be_focused()
            page.goto(url.split("/tabs/")[0] + "/sidepanel.html")
            page.set_viewport_size({"width":390, "height":720})
            field = page.get_by_role("textbox", name="消息内容")
            expect(field).to_be_enabled()
            page.evaluate("() => window.dispatchUI({type:'SET_ACTIVE_THREAD', threadId:null})")
            expect(field).to_have_attribute("placeholder", "输入第一条消息…")
            page.get_by_role("button", name="打开工作区导航").click()
            page.get_by_role("region", name="最近对话").get_by_role("button", name="发布 v2.8", exact=False).click()
            expect(page.get_by_role("banner", name="状态栏")).to_have_attribute("data-active-thread-id", "demo-0")
            expect(field).to_have_attribute("placeholder", "描述任务，或粘贴截图…")
            page.evaluate("() => new Promise(resolve => setTimeout(resolve, 0))")
            messages = [
                message("user","u","帮我梳理周五上线评审前的安排。"),
                message("assistant","a","### 周五上线评审\n\n需要在会议前确认两件事。\n\n- 林宁在周四下班前汇总数据库变更。\n- 周航在评审前复核回滚步骤，并把结果发到项目群。"),
            ]
            update = "msgs=>window.dispatchUI({type:'SET_MESSAGES',messages:msgs})"
            page.evaluate(update, messages)
            expect(page.get_by_role("heading", name="周五上线评审")).to_be_visible()
            user_text = page.locator('.cmspark-msg-row[data-role="user"] .markdown-body')
            assert user_text.evaluate("el => el.offsetHeight <= el.querySelector('p').offsetHeight + 1"), "extra line in single-paragraph user bubble"
            reject_returns_to_composer(page, field)
            menu = page.get_by_role("button", name="更多工具与设置")
            menu.focus()
            page.keyboard.press("Enter")
            popout = page.get_by_role("menuitem", name="弹出对话框")
            expect(popout).to_be_focused()
            page.keyboard.press("ArrowDown")
            expect(page.get_by_role("menuitem", name="提取技能")).to_be_focused()
            page.keyboard.press("Escape")
            expect(menu).to_be_focused()
            page.get_by_role("button", name="打开工作区导航").click()
            page.get_by_role("navigation", name="工作区").get_by_role("button", name="设置", exact=True).click()
            expect(page.get_by_role("dialog", name="设置")).to_be_visible()
            page.get_by_role("button", name="关闭设置").click()
            expect(page.get_by_role("button", name="打开工作区导航")).to_be_focused()
            field.fill("再把时间和负责人列出来。")
            field.dispatch_event("keydown", {"key":"Enter", "isComposing":True})
            expect(field).to_have_value("再把时间和负责人列出来。")
            assert not page.evaluate("window.sent.some(m=>m.type==='chat.create')")
            for mode, background in [("light", "rgb(248, 249, 252)"), ("dark", "rgb(22, 24, 30)")]:
                page.emulate_media(color_scheme=mode, reduced_motion="reduce")
                expect(page.locator(".cm-workspace")).to_have_css("background-color", background)
                shot(page, "extension-chat-" + mode)
            rows = [dict(messages[i % 2], id=f"row-{i}") for i in range(24)]
            page.evaluate(update, rows)
            scroller = page.get_by_role("region", name="对话记录")
            expect(scroller.locator(".cmspark-msg-row")).to_have_count(len(rows))
            page.wait_for_function("()=>{const el=document.querySelector('.cm-chat-scroll');return el.scrollTop>0}")
            scroller.hover()
            page.mouse.wheel(0, -10000)
            jump = page.get_by_role("button", name="回到最新")
            expect(jump).to_be_visible()
            page.evaluate("m=>window.dispatchUI({type:'ADD_MESSAGE',message:m})",dict(messages[0],id="last"))
            assert scroller.evaluate("el=>el.scrollTop") < 25
            jump.click()
            expect(jump).to_be_hidden()
            assert scroller.evaluate("el=>el.scrollHeight-el.scrollTop-el.clientHeight") < 5
            for w,h in [(320,480),(375,540),(800,420),(760,740),(1440,900)]:
                page.set_viewport_size({"width":w,"height":h})
                box = field.bounding_box()
                assert box and box["y"] + box["height"] <= h
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            assert not errors, errors
            browser.close()
    finally:
        server.terminate()
        server.wait(10)
print("PASS workspace, sidebar, system themes, menu/IME, history position and responsive composer")
