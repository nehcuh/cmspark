"""Exercise real App, WebSocket hook, draft and confirmation controls in Chrome.
All messages terminate in the in-document transport fixture. No live server.
"""
from pathlib import Path
import subprocess
import tempfile
from playwright.sync_api import sync_playwright, expect

project = Path(__file__).resolve().parents[1]
shots = Path(tempfile.gettempdir()) / "cmspark-acp-shots"
shots.mkdir(exist_ok=True)

with tempfile.TemporaryDirectory() as out, sync_playwright() as p:
    subprocess.run(["node", "scripts/render-workspace-fixture.cjs", out, "--real-hook"], cwd=project, check=True)
    browser = p.chromium.launch(channel="chrome", headless=True)
    page = browser.new_page(viewport={"width": 390, "height": 840}, locale="zh-CN", reduced_motion="reduce")
    page.set_default_timeout(6000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route("https://**/*", lambda route: route.abort())
    page.route("http://**/*", lambda route: route.abort())
    page.goto((Path(out) / "index.html").as_uri())
    page.wait_for_function("window.dispatchUI && window.runtimeListeners.size>0")
    page.evaluate("""() => {
      window.owner = {...demoThreads[0],workspace_root:'/examples/payments'}
      window.other = {...demoThreads[1],workspace_root:'/examples/store'}
      window.fixtureServerThreads=[owner,other]
      window.agent={id:'kimi',display_name:'Kimi Code',enabled:true,command:'kimi',source:'config'}
      window.enable=()=>emitRuntime({type:'acp.list',enabled:true,agents:[agent,{...agent,id:'opencode',display_name:'OpenCode'}]})
      window.showPanel=()=>window.dispatchEvent(new CustomEvent('cmspark:open-coding-handoff'))
      window.ask=(id,p={})=>emitRuntime({type:'acp.session.event',thread_id:owner.id,session_id:id,agent_id:'kimi',
        display_name:'Kimi Code',mode:'review_readonly',transport:'acp',workspace_root:owner.workspace_root,
        state:'running',execution_phase:'running',goal:'检查退款流程的重试逻辑，列出需要修改的地方。',...p})
      window.finish=(id,p={})=>ask(id,{state:'closed',execution_phase:'released',terminal_kind:'closed',
        handback:'退款成功后的通知缺少幂等检查。建议用退款单号去重，再补一条重复通知的测试。',
        timeline:[{kind:'tool',id:'1',path:'src/payments/refund.ts',label:'读取退款处理逻辑',status:'done'}],
        partial:false,resume_available:true,stop_reason:'end_turn',...p})
      window.sentOf=t=>sent.filter(m=>m.type===t)
      window.accept=(m,id,overrides={})=>emitRuntime({type:m.type+'.accepted',thread_id:owner.id,agent_id:'kimi',session_id:id,
        state:'running',request_id:m.request_id,continuation:m.continuation,parent_session_id:m.session_id,...overrides})
      window.reject=m=>emitRuntime({type:m.type+'.denied',session_id:m.session_id||'refused',thread_id:m.thread_id,request_id:m.request_id,error:'user_denied'})
      window.switchTo=t=>{dispatchUI({type:'SET_ACTIVE_THREAD',threadId:t.id});dispatchUI({type:'SET_MESSAGES',messages:[]})}
      dispatchUI({type:'SET_CONNECTION',state:'connected'})
      dispatchUI({type:'SET_THREADS',threads:fixtureServerThreads})
      switchTo(owner)
      enable()
    }""")
    page.wait_for_function("fixtureState.activeThreadId==='demo-0' && fixtureState.acpEnabled")
    panel = page.locator("[data-acp-panel]")
    def show():
        page.evaluate("showPanel()")
        expect(panel).to_be_visible()
    def capture(name, width=390, height=840, mode="light", end=False):
        page.set_viewport_size({"width": width, "height": height})
        page.emulate_media(color_scheme=mode)
        panel.evaluate("(root,end)=>root.firstElementChild.scrollTop=end?root.firstElementChild.scrollHeight:0", end)
        page.wait_for_timeout(60)
        assert panel.evaluate("root=>root.firstElementChild.scrollWidth<=root.firstElementChild.clientWidth+1")
        page.screenshot(path=shots / f"{name}-{width}-{mode}.png", animations="disabled")

    # The native picker resolves later than the send click. Editing while
    # waiting must preserve the new draft without sending either revision.
    for index, edit in enumerate(["changed", "restored", "unchanged"], start=2):
        page.evaluate("""i=>{
          window.pickThread={...demoThreads[0],id:'pick-'+i,workspace_root:null}
          window.fixtureServerThreads=[owner,other,pickThread]
          dispatchUI({type:'SET_THREADS',threads:fixtureServerThreads})
          switchTo(pickThread)
          window.finishPick=(id)=>emitRuntime({type:'workspace.pick_result',id,thread_id:pickThread.id,
            path:'/examples/picked',thread:{...pickThread,workspace_root:'/examples/picked'},bound:true})
        }""", index)
        show()
        draft = panel.locator("[data-acp-setup] textarea")
        draft.fill("点击时的内容")
        panel.get_by_role("checkbox", name="我了解助手").check()
        action = panel.get_by_role("button", name="在本面板启动 · 审查", exact=True)
        before = page.evaluate("sentOf('acp.ui_start').length")
        action.click()
        expect(panel.get_by_role("button", name="启动中…")).to_be_visible()
        if edit != "unchanged":
            draft.fill("后来输入的内容")
            if edit == "restored":
                draft.fill("点击时的内容")
        page.evaluate("window.pick=sentOf('workspace.pick').at(-1);finishPick(pick.id)")
        if edit == "unchanged":
            page.wait_for_function("n=>sentOf('acp.ui_start').length===n+1", arg=before)
            wire = page.evaluate("sentOf('acp.ui_start').at(-1)")
            assert wire["workspace_root"] == "/examples/picked" and wire["goal"] == "点击时的内容"
            page.evaluate("reject(sentOf('acp.ui_start').at(-1))")
        else:
            expect(action).to_be_enabled()
            expect(draft).to_have_value("后来输入的内容" if edit == "changed" else "点击时的内容")
            assert page.evaluate("sentOf('acp.ui_start').length") == before
        assert page.evaluate("typeof pick.id==='string' && pick.id.startsWith('coding-picker:')")
        panel.get_by_role("button", name="关闭", exact=True).click()
        expect(panel).to_be_hidden()
    page.evaluate("window.fixtureServerThreads=[owner,other];switchTo(owner);enable()")
    show()
    close = panel.get_by_role("button", name="关闭", exact=True)
    expect(close).to_be_focused()
    page.keyboard.press("Shift+Tab")
    assert panel.evaluate("root=>root.contains(document.activeElement) && document.activeElement.tagName==='BUTTON'")
    page.keyboard.press("Tab")
    expect(close).to_be_focused()
    task = panel.locator("[data-acp-setup] textarea")
    goal = "检查退款流程的重试逻辑，列出需要修改的地方。"
    task.fill(goal)
    page.keyboard.press("Escape")
    expect(panel).to_be_hidden()
    show()
    expect(task).to_have_value(goal)
    include = panel.get_by_role("checkbox", name="附带当前页标题和链接")
    expect(include).not_to_be_checked()
    disclosure = panel.get_by_role("checkbox", name="我了解助手")
    disclosure.check()
    include.check()
    expect(disclosure).not_to_be_checked()
    disclosure.check()
    capture("start")
    panel.locator("[data-acp-setup] select").first.select_option("opencode")
    expect(disclosure).not_to_be_checked()
    expect(include).not_to_be_checked()
    panel.locator("[data-acp-setup] select").first.select_option("kimi")
    disclosure.check()
    start = panel.get_by_role("button", name="在本面板启动 · 审查", exact=True)
    start.click()
    first = page.evaluate("window.first=sentOf('acp.ui_start').at(-1)")
    assert first["user_gesture"] and first["request_id"] and first["goal"] == goal
    assert not set(first) & {"page_title", "page_url", "page_context", "repo_hint", "revision", "original", "draft"}
    expect(panel.locator('[data-acp-delivery="forwarded"]')).to_be_visible()
    page.evaluate("accept(first,'wrong',{request_id:'stale'})")
    expect(task).to_have_value(goal)
    page.evaluate("reject(first)")
    expect(task).to_have_value(goal)
    expect(panel).to_contain_text("未获批准")
    include.check()
    disclosure.check()
    start.click()
    second = page.evaluate("window.second=sentOf('acp.ui_start').at(-1)")
    assert "devops.example.test/releases/2.8" in second["page_context"]
    assert second["request_id"] != first["request_id"]
    page.evaluate("""() => {ask('a');accept(second,'a')}""")
    question = panel.locator("[data-acp-followup] textarea")
    choose = panel.get_by_role("combobox", name="追问方式")
    send = panel.get_by_role("button", name="发送追问")
    select = panel.get_by_role("combobox", name="选择本对话编程提案")
    expect(question).to_be_editable()
    question.fill("请举一个会重复通知的例子。")
    expect(send).to_be_disabled()
    expect(panel).to_contain_text("本轮结束后请手动发送")
    page.evaluate("finish('a')")
    expect(question).to_have_value("请举一个会重复通知的例子。")
    choose.select_option("resume")
    expect(send).to_be_enabled()
    question.evaluate("""el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,isComposing:true}))""")
    assert page.evaluate("sentOf('acp.session.prompt').length===0")
    capture("resume")
    capture("resume", 320, 520, "dark", end=True)
    capture("resume", 1130, 925, "light")
    question.press("Enter")
    follow = page.evaluate("window.follow=sentOf('acp.session.prompt').at(-1)")
    assert follow["continuation"] == "resume" and follow["session_id"] == "a" and follow["thread_id"] == "demo-0"
    expect(send).to_be_disabled()
    question.fill("再查一下通知失败的重试次数。")
    page.evaluate("""() => {
      ask('b',{parent_session_id:'a',continuation:'resume'})
      accept(follow,'b',{parent_session_id:'foreign'})
    }""")
    expect(panel.locator('[data-acp-delivery="forwarded"]')).to_be_visible()
    page.evaluate("accept(follow,'b')")
    expect(question).to_have_value("再查一下通知失败的重试次数。")
    expect(select).to_have_value("a")
    page.evaluate("finish('b',{parent_session_id:'a',continuation:'resume'})")
    expect(question).to_have_value("再查一下通知失败的重试次数。")
    select.select_option("b")
    expect(question).to_have_value("")
    question.fill("找出最小的回归测试。")
    page.evaluate("switchTo(other)")
    expect(panel).to_be_hidden()
    show()
    expect(task).to_have_value("")
    expect(panel).not_to_contain_text("回归测试")
    page.evaluate("switchTo(owner)")
    expect(panel).to_be_hidden()
    show()
    expect(question).to_have_value("找出最小的回归测试。")
    choose.select_option("excerpt")
    send.click()
    page.evaluate("window.third=sentOf('acp.session.prompt').at(-1);reject(third)")
    expect(question).to_have_value("找出最小的回归测试。")
    expect(panel).to_contain_text("未获批准")
    choose.select_option("fresh")
    send.click()
    page.evaluate("""() => {window.last=sentOf('acp.session.prompt').at(-1)
      emitRuntime({type:'thread.mutation.connection',state:'disconnected'})
      emitRuntime({type:'thread.mutation.connection',state:'connected'})
      accept(last,'late')
    }""")
    expect(panel).to_contain_text("送达情况未知")
    expect(send).to_be_disabled()
    assert page.evaluate("sentOf('acp.session.prompt').length===3")
    panel.get_by_role("button",name="已核对，保留草稿并允许重试").click()
    expect(question).to_have_value("找出最小的回归测试。")
    expect(send).to_be_enabled()
    send.click()
    page.evaluate("""() => {const m=sentOf('acp.session.prompt').at(-1)
      ask('c',{parent_session_id:'b',continuation:'fresh'});accept(m,'c')
      finish('c',{continuation:'fresh',parent_session_id:'b',terminal_kind:'failed',stop_reason:'max_tokens',
        partial:true,resume_available:false,error:'达到输出长度上限，回答不完整',handback:''})
    }""")
    expect(select).to_have_value("c")
    expect(panel).to_contain_text("已达上限")
    expect(panel.get_by_role("button",name="返回原草稿")).to_be_visible()
    panel.get_by_role("button",name="返回原草稿").click()
    expect(question).to_have_value("找出最小的回归测试。")
    assert page.evaluate("sentOf('acp.session.prompt').length===4")
    # History alone is inert. Only a live row can trigger a separate, correlated inspection.
    page.wait_for_function("fixtureState.codingHistory?.pending && fixtureState.codingHistory.threadId===owner.id")
    page.evaluate("""() => {
      const list=sentOf('acp.sessions.list').at(-1)
      const date=new Date().toISOString()
      const base={thread_id:owner.id,agent_id:'kimi',mode:'review_readonly',created_at:date,updated_at:date,
        observed_state:'closed',history_status:'closed',terminal_kind:'closed'}
      emitRuntime({...list,type:'acp.sessions.list_result',status:'ok',
        rows:[{...base,source:'history',session_id:'old'},{...base,source:'live',session_id:'live-inspect'}]})
    }""")
    history = panel.locator("[data-acp-history]")
    history.locator("summary").click()
    expect(history).to_contain_text("old")
    expect(history.get_by_role("button")).to_have_count(1)
    assert page.evaluate("!sentOf('acp.session.inspect').length && !fixtureState.codingSessionsById.old")
    history.get_by_role("button", name="查看本次运行").click()
    inspect = page.evaluate("window.check=sentOf('acp.session.inspect').at(-1)")
    assert inspect["session_id"] == "live-inspect" and inspect["thread_id"] == "demo-0" and inspect["user_gesture"]
    page.evaluate("""() => {
      window.openLive=patch=>emitRuntime({...check,type:'acp.session.inspected',view:{type:'acp.session.event',
        thread_id:owner.id,session_id:check.session_id,agent_id:'kimi',mode:'review_readonly',
        workspace_root:owner.workspace_root,state:'closed',execution_phase:'released',terminal_kind:'closed',
        transport:'acp',handback:'当前服务中的回答',goal:'原任务',resume_available:true}, ...patch})
      openLive({request_id:'stale'})
      openLive({thread_id:other.id})
    }""")
    expect(select).to_have_value("b")
    page.evaluate("openLive({})")
    expect(select).to_have_value("live-inspect")
    expect(panel).to_contain_text("当前服务中的回答")
    expect(question).to_have_value("")
    choose.select_option("resume")
    assert page.evaluate("sentOf('acp.session.prompt').length===4 && !fixtureState.codingSessionsById.old")
    # Real confirmation routing. No quick approve can bypass the complete text.
    page.evaluate("""() => {
      window.confirmACP=tool=>emitRuntime({type:'security.confirmation.request',confirmation_id:tool,
        thread_id:owner.id,tool_name:tool,dangerous_apis:[tool],risk_level:'high',
        code_preview:'短预览',full_preview:'核对本轮发给 Kimi Code 的内容。'.repeat(100)+'完整末尾',
        timeout_ms:45000,requested_at:new Date().toISOString()})
      window.resolveACP=tool=>emitRuntime({type:'security.confirmation.resolved',confirmation_id:tool})
      confirmACP('acp_start_session')
    }""")
    dialog = page.locator("[data-minimal-confirm]")
    deny = dialog.get_by_role("button", name="拒绝", exact=True)
    expect(dialog).to_have_count(1)
    expect(deny).to_be_focused()
    expect(dialog.locator("pre")).to_contain_text("完整末尾")
    expect(dialog.get_by_role("button", name="允许", exact=True)).to_be_enabled()
    assert page.evaluate("!sentOf('security.confirmation.response').length")
    page.keyboard.press("Escape")
    expect(panel).to_be_visible()
    page.wait_for_function("sentOf('security.confirmation.response').length===1")
    assert page.evaluate("sentOf('security.confirmation.response')[0].approved===false")
    page.evaluate("resolveACP('acp_start_session')")
    expect(dialog).to_have_count(0)
    for tool in ["acp_permission", "acp_apply_diff"]:
        page.evaluate("tool=>confirmACP(tool)", tool)
        expect(dialog).to_have_count(1)
        expect(deny).to_be_focused()
        expect(dialog.locator("pre")).to_contain_text("完整末尾")
        expect(dialog.get_by_role("checkbox")).to_have_count(0)
        page.evaluate("tool=>resolveACP(tool)", tool)
        expect(dialog).to_have_count(0)
    close.click()
    page.evaluate("confirmACP('acp_permission')")
    expect(dialog.get_by_role("button", name="允许", exact=True)).to_be_disabled()
    expect(dialog.get_by_role("button", name="确认台", exact=True)).to_be_enabled()
    assert page.evaluate("sentOf('security.confirmation.response').length===1")
    assert not errors, errors
    browser.close()
    print("PASS ACP panel browser receipts, choices, IME and drafts")
