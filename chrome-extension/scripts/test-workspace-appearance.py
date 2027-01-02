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


def check_directory(page):
    """Only the existing fixture transport is synthetic. Exercise the mounted workspace."""
    page.set_viewport_size({"width": 1180, "height": 840})
    page.emulate_media(color_scheme="light")
    nav = page.get_by_role("navigation", name="主要功能")
    nav.get_by_role("button", name="资料与工具").click()
    directory = page.get_by_role("region", name="资料与工具工作区")
    search = directory.get_by_role("searchbox")
    expect(directory.locator(".cm-personal-material button")).to_have_count(9)
    page.mouse.move(0, 0)
    expect(page.get_by_text("已升级至网页", exact=False)).to_have_count(0)
    shot(page, "directory")
    page.locator(".cm-nav-settings").click()
    page.get_by_role("button", name="关闭设置").click()
    expect(directory).to_be_visible()
    search.fill("纪要")
    search.press("Enter")
    expect(page.get_by_role("region", name="历史会议")).to_be_visible()
    nav.get_by_role("button", name="资料与工具").click()
    expect(search).to_have_value("纪要")
    search.fill("专家")
    expect(directory.locator(".cm-personal-material button")).to_have_count(1)
    page.evaluate("""() => {
      window.dispatchUI({type:'SET_ACTIVE_THREAD', threadId:'demo-0'})
      window.dispatchUI({type:'UPSERT_THREAD', thread:{...demoThreads[0],mission_pack_id:'project-brief'}})
    }""")
    page.evaluate("""() => window.dispatchUI({type:'SET_MESSAGES',messages:[
      {role:'user',id:'u-review',thread_id:'demo-0',content:'把这份周报改得更简洁。',created_at:'2026-11-27T10:00:00Z'}
    ]})""")
    search.press("Enter")
    panel = page.get_by_test_id("context-panel-host")
    expect(panel).to_be_visible()
    page.evaluate("""() => {
      const packs=[
        {id:'project-brief',name:'项目周报',description:'从进度记录中提炼本周结果、风险和下一步。'},
        {id:'meeting-minutes',name:'会议纪要',description:'整理讨论要点、决策与待办事项。'},
        {id:'research',name:'资料调研',description:'对照多个来源，梳理关键差异并列出出处。'},
        {id:'reviewer',kind:'expert',name:'文稿编辑',description:'检查逻辑、用词与结构，保留原文语气。'},
        {id:'design',kind:'expert',name:'体验设计师',description:'检查任务路径和操作反馈，指出困惑点。',origin:'user'},
        {id:'disabled',kind:'expert',name:'旧模板',disabled:true},
        {id:'blocked',kind:'expert',name:'受限专家',apply_blocked:'需先配置本机能力'},
        {id:'trust',name:'自定义模板',origin:'user',has_trust:true},
      ]
      window.emitRuntime({type:'pack.list',packs:packs.map(p=>({channel:'local',version:'1.0',origin:'builtin',...p}))})
    }""")
    expect(panel.get_by_test_id("pack-current")).to_contain_text("项目周报")
    expect(panel.get_by_role("button", name="打开会议工作台")).to_have_count(1)
    page.mouse.move(0, 0)
    shot(page, "scenes")
    panel.get_by_role("button", name="专家 ·").click()
    expect(panel.get_by_test_id("pack-current")).to_contain_text("项目周报")
    expert = panel.get_by_role("listitem").filter(has_text="文稿编辑")
    apply = expert.get_by_role("button", name="用于本对话")
    expect(apply).to_be_enabled()
    expect(panel.get_by_text("即将推出", exact=False)).to_have_count(0)
    expect(panel.get_by_role("listitem").filter(has_text="旧模板").get_by_role("button", name="用于本对话")).to_have_count(0)
    expect(panel.get_by_role("listitem").filter(has_text="受限专家").get_by_role("button", name="用于本对话")).to_be_disabled()
    old_id = page.evaluate("window.sent.filter(m=>m.type==='pack.expert_panel').at(-1).id")
    page.evaluate("id=>window.emitRuntime({type:'pack.expert_panel',id,experts:[{id:'reviewer',effective_tools:['read_text']}]})", old_id)
    expect(panel.get_by_test_id("expert-effective-reviewer")).to_contain_text("read_text")
    page.mouse.move(0, 0)
    shot(page, "experts")
    apply.click()
    confirm = page.get_by_role("dialog", name="确认用于本对话")
    expect(confirm).to_contain_text("替换「项目周报」")
    shot(page, "switch")
    # A -> B -> A in one render must also invalidate an open confirmation.
    page.evaluate("""() => ['demo-1','demo-0'].forEach(threadId=>window.dispatchUI({type:'SET_ACTIVE_THREAD',threadId}))""")
    expect(confirm).to_have_count(0)
    page.evaluate("id=>window.emitRuntime({type:'pack.expert_panel',id,experts:[{id:'reviewer',effective_tools:['wrong_parent']}]})", old_id)
    panel.get_by_role("button", name="专家 ·").click()
    expect(panel.get_by_test_id("expert-effective-reviewer")).not_to_contain_text("wrong_parent")
    panel.get_by_role("button", name="场景 ·").click()
    panel.get_by_role("listitem").filter(has_text="自定义模板").get_by_role("button", name="用于本对话").click()
    expect(confirm).to_contain_text("全局安全配置")
    expect(confirm.get_by_role("button", name="用于本对话")).to_be_disabled()
    expect(confirm).to_be_visible()
    confirm.get_by_role("button", name="取消").click()
    assert not page.evaluate("window.sent.some(m=>['pack.apply','pack.save_user','modules.set_enabled'].includes(m.type))")
    panel.get_by_role("button", name="专家 ·").click()
    for width, height in [(390, 810), (320, 480), (760, 760)]:
        page.set_viewport_size({"width": width, "height": height})
        page.emulate_media(color_scheme="dark")
        assert panel.evaluate("el=>el.scrollWidth<=el.clientWidth"), width
        assert page.get_by_role("textbox", name="消息内容").bounding_box()["y"] < height
        if width == 390:
            panel.evaluate("el=>el.scrollTop=0")
            shot(page, "expert-narrow")
    apply.click()
    confirm.get_by_role("button", name="用于本对话").click()
    applied, = page.evaluate("window.sent.filter(m=>m.type==='pack.apply')")
    request_id = applied.pop("id")
    assert applied == {"type":"pack.apply","thread_id":"demo-0","pack_id":"reviewer","user_gesture":True}
    page.evaluate("id => window.emitRuntime({type:'pack.applied',id,thread:{...demoThreads[0],mission_pack_id:'reviewer'}})", request_id)
    expect(panel.get_by_test_id("pack-current")).to_contain_text("当前专家")
    # Another panel's broadcast must never open an editor here or change the requested target.
    own = panel.get_by_role("listitem").filter(has_text="体验设计师")
    edit_button = own.get_by_role("button", name="编辑")
    # Simulate an unrelated module update, then a lost reply, with no wall-clock wait.
    page.evaluate("""() => {
      const timeout = window.setTimeout
      window.setTimeout = (fn, ms, ...args) => {
        if (ms === 20000) { window.lostReply = fn; return 0 }
        return timeout(fn, ms, ...args)
      }
      window.restoreTimeout = () => { window.setTimeout = timeout }
    }""")
    edit_button.click()
    lost = page.evaluate("window.sent.filter(m=>m.type==='pack.get').at(-1).id")
    page.evaluate("() => window.emitRuntime({type:'modules.updated',modules:{}})")
    expect(edit_button).to_be_disabled(timeout=1200)
    page.evaluate("() => { window.restoreTimeout(); window.lostReply() }")
    expect(edit_button).to_be_enabled()
    expect(panel).to_contain_text("请求未确认")
    edit_button.click()
    get_id = page.evaluate("window.sent.filter(m=>m.type==='pack.get').at(-1).id")
    editor = page.get_by_role("dialog", name="编辑", exact=True)
    for received, pack in [(lost, "design"), ("other", "design"), (get_id, "other"), (get_id, "design")]:
        page.evaluate("""([id, pack])=>window.emitRuntime({type:'pack.get',id,pack:{id:pack,kind:'expert',name:'体验设计师',system_prompt_append:'检查操作反馈。'}})""", [received, pack])
        if received != get_id or pack != "design":
            expect(editor).to_have_count(0)
    expect(editor).to_be_visible()
    # Another window's AI draft and count must not replace an unsaved edit.
    page.evaluate("""() => {
      window.emitRuntime({type:'pack.distill_preview',id:'foreign',draft:{name:'別窗草稿',system_prompt_append:'不要替换编辑内容'}})
      window.emitRuntime({type:'pack.distill_all_count',id:'foreign',eligible:7})
    }""")
    expect(panel.get_by_role("dialog")).to_have_count(1)
    expect(editor.get_by_placeholder("例如：投研助手")).to_have_value("体验设计师")
    editor.get_by_role("button", name="保存", exact=True).click()
    save = page.evaluate("window.sent.filter(m=>m.type==='pack.save_user').at(-1)")
    assert save["id"] == "design" and save["request_id"] != get_id and save.get("apply_thread_id") is None, save
    page.evaluate("() => window.emitRuntime({type:'pack.saved_user',request_id:'foreign',pack_id:'design',id:'design'})")
    expect(editor).to_be_visible()
    page.evaluate("id => window.emitRuntime({type:'pack.saved_user',request_id:id,pack_id:'design',id:'design'})", save["request_id"])
    expect(editor).to_have_count(0)
    assert page.evaluate("window.sent.filter(m=>m.type==='pack.apply').length") == 1
    page.evaluate("""() => window.dispatchUI({type:'UPSERT_THREAD',thread:{...demoThreads[0],mission_pack_id:'reviewer',workspace_root:'/demo'}})""")
    panel.locator("summary").filter(has_text="/demo").click()
    panel.get_by_role("button", name="解除目录绑定").click()
    clear = page.evaluate("window.sent.filter(m=>m.type==='workspace.clear').at(-1)")
    assert clear["thread_id"] == "demo-0"
    page.evaluate("id => window.emitRuntime({type:'workspace.clear_result',id,thread:{...demoThreads[0],mission_pack_id:'reviewer',workspace_root:null}})", clear["id"])
    picker = panel.get_by_role("button", name="选择工作区")
    expect(picker).to_be_enabled()
    picker.click()
    pick = page.evaluate("window.sent.filter(m=>m.type==='workspace.pick').at(-1)")
    assert pick["id"].startswith("packs-picker:") and "request_id" not in pick
    page.evaluate("() => window.emitRuntime({type:'workspace.pick_result',id:'packs-picker:foreign',cancelled:true})")
    expect(picker).to_be_disabled()
    page.evaluate("id => window.emitRuntime({type:'workspace.pick_result',id,cancelled:true})", pick["id"])
    expect(picker).to_be_enabled()
    expect(panel).to_contain_text("未选择工作目录")
    panel.get_by_role("button", name="收起面板").click()
    page.set_viewport_size({"width": 390, "height": 810})
    page.get_by_test_id("composer-chip-compose").click()
    expect(page.get_by_test_id("compose-section-packs")).to_be_visible()
    page.mouse.move(0, 0)
    shot(page, "drawer")
    page.get_by_test_id("compose-section-packs").click()
    expect(panel).to_be_visible()
    panel.get_by_role("button", name="收起面板").click()
    page.set_viewport_size({"width": 1000, "height": 740})
    page.emulate_media(color_scheme="light")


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
                expect(today.locator(".cm-today-calendar")).to_be_visible()
                expect(today.locator("time.cm-today-deadline")).to_be_visible()
                assert today.locator("time.cm-today-deadline").first.get_attribute("datetime")
                if width >= 760:
                    expect(page.locator(".cm-nav-brand img").first).to_have_js_property("naturalWidth", 256)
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
            check_directory(page)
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
            for mode, background in [("light", "rgb(251, 250, 252)"), ("dark", "rgb(25, 24, 31)")]:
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
