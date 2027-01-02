"""Exercise the actual panel, WebSocket hook and reducer at an isolated transport."""
from pathlib import Path
import subprocess
import tempfile
from playwright.sync_api import sync_playwright, expect

project = Path(__file__).resolve().parents[1]
shots = Path(tempfile.gettempdir()) / "cmspark-review-shots"
shots.mkdir(exist_ok=True)

with tempfile.TemporaryDirectory() as out, sync_playwright() as p:
    subprocess.run(["node", "scripts/render-workspace-fixture.cjs", out, "--real-hook"], cwd=project, check=True)
    browser = p.chromium.launch(channel="chrome", headless=True)
    page = browser.new_page(viewport={"width": 390, "height": 840}, locale="zh-CN", reduced_motion="reduce")
    page.set_default_timeout(6500)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route("https://**/*", lambda route: route.abort())
    page.route("http://**/*", lambda route: route.abort())
    page.goto((Path(out) / "index.html").as_uri())
    page.wait_for_function("window.dispatchUI && window.runtimeListeners.size>0")
    page.evaluate("""() => {
      window.sendFrame = msg => {for(const fn of window.runtimeListeners) fn(msg,{id:chrome.runtime.id})}
      window.ctx = {mode:'h1',dropped_count:48,tokens_before:35840,tokens_after:18300,summary_reuse:'incremental',
        handoff:{goals:['确认上线条件'],constraints:['核对当前版本']},rolling_summary:'确认上线条件，核对当前版本。',last_at:new Date().toISOString()}
      window.owner = {...window.demoThreads[0],agent_role:'orchestrator',orchestrator_run_id:'live',
        cooperation_review:{plan_id:'p',run_id:'live',task_count:3,input_revision:1},runtime_context_budget:ctx}
      window.dispatchUI({type:'SET_CONNECTION',state:'connected'})
      window.dispatchUI({type:'SET_THREADS',threads:[owner,window.demoThreads[1]]})
      window.dispatchUI({type:'SET_ACTIVE_THREAD',threadId:owner.id})
      window.dispatchUI({type:'SET_MESSAGES',messages:[]})
    }""")
    page.wait_for_function("window.fixtureState.activeThreadId==='demo-0'")
    page.evaluate("""() => {
      const thread_id=owner.id
      sendFrame({type:'thread.context_compacted',thread_id,...ctx,shrunk:false})
      sendFrame({type:'chat.user',thread_id,message_id:'q',content:'周五可以发布吗？请核对最新的测试报告。'})
      sendFrame({type:'chat.token',thread_id,content:'业务和回滚方案已通过。测试报告仍是上一个版本，需要补查当前版本的结果。'})
      sendFrame({type:'chat.done',thread_id,message_id:'a',
        prompt_cache:{requests:4,reported:3,input_tokens:24000,cached_input_tokens:18000}})
      window.workers=['业务核验','测试报告','回滚方案'].map((alias,i)=>({id:'worker-'+i,alias,agent_role:'worker',
        orchestrator_run_id:'live',parent_thread_id:owner.id,status:'idle',task_status:'completed',tab_locks:[]}))
      sendFrame({type:'fleet.status',workers,locks:[]})
      window.reviewRequests=()=>window.sent.filter(m=>m.type==='fleet.review')
      window.reply=(request,more={})=>sendFrame({...request,checked_at:'2026-11-27T03:07:22Z',
        plan:{id:'p',objective:'核对周五上线的三个条件',input_revision:1,accepted:false,semantic_truth_verified:false,outcome:'needs_evidence',
        tasks:['业务规则','测试报告','回滚方案'].map((goal,i)=>({
          id:['business','tests','rollback'][i],goal,worker_id:workers[i].id,accepted:i!==1,inputs_stale:false,
          runtime_status:'completed',next_action:i!==1?'reuse_accepted_result':'spawn_worker_after_confirmation',
          blocked_by:[],resource_blockers:[],required_capabilities_available:true,attempts_remaining:2,conflicts:[],
          criteria:[{id:'current',description:i===1?'当前版本的测试全部通过':'满足上线条件',missing:i===1,
            gate:i===1?{reason:'INPUT_VERSION_MISMATCH',expected_version:'v2.8',required:1,independent_sources:0,cited:0,counterexamples:0}:undefined,
            decision:{passed:true,attempt:1,reason:i===1?'报告中列出的测试均通过':'材料已确认',references:1},
            observations:i===1?[{attempt:1,locator:'record://TEST-128',version:'v2.7',relation:'supports',verification:'traced',cited:true}]:[]}]
        }))}, ...more})
    }""")
    notice = page.get_by_test_id("context-notice-card")
    expect(notice).to_contain_text("仅整理新增内容")
    expect(notice).to_contain_text("35,840 → 18,300")
    cache = page.locator(".cm-cache-receipt")
    expect(cache).to_contain_text("75%（部分请求）")
    cache.locator("summary").focus()
    page.keyboard.press("Enter")
    expect(cache).to_contain_text("3/4")
    expect(cache).to_contain_text("18,000")
    cache.locator("summary").blur()
    page.screenshot(path=shots / "cache.png", animations="disabled")
    entry = page.get_by_role("button", name="查看协作验收", exact=False)
    entry.focus()
    page.keyboard.press("Enter")
    dialog = page.get_by_role("dialog", name="子任务列表")
    expect(dialog).to_be_visible()
    refresh = dialog.get_by_role("button", name="刷新")
    expect(refresh).to_be_focused()
    page.keyboard.press("Shift+Tab")
    expect(dialog.get_by_role("button", name="确认台")).to_be_focused()
    page.keyboard.press("Tab")
    expect(refresh).to_be_focused()
    page.wait_for_function("reviewRequests().length===1")
    page.evaluate("""() => {
      reply(reviewRequests()[0], {thread_id:'foreign'})
      reply(reviewRequests()[0], {run_id:'prior'})
      reply(reviewRequests()[0], {id:'late'})
    }""")
    expect(dialog).not_to_contain_text("record://TEST-128")
    page.evaluate("reply(reviewRequests()[0])")
    expect(dialog).to_contain_text("验收进度　2/3")
    expect(dialog).to_contain_text("证据版本不符")
    expect(dialog).to_contain_text("record://TEST-128")
    refresh.blur()
    expect(dialog).to_contain_text("有效支持 0 条")
    expect(dialog).to_contain_text("评审已引用")
    expect(dialog.get_by_role("button", name="暂停", exact=True)).to_have_count(0)
    for width, height, mode in [(390,840,"light"), (320,480,"dark"), (760,740,"light"), (1000,740,"dark"), (1440,910,"light")]:
        page.set_viewport_size({"width": width, "height": height})
        page.emulate_media(color_scheme=mode)
        assert dialog.evaluate("root=>[...root.querySelectorAll('section,summary,div,li')].every(el=>el.scrollWidth<=el.clientWidth+1)")
        expect(dialog.get_by_role("button", name="停止全部子任务")).to_be_in_viewport()
        expect(refresh).to_be_in_viewport()
        page.screenshot(path=shots / f"review-{width}-{mode}.png", animations="disabled")
    page.evaluate("sendFrame({type:'fleet.status',workers:[{...workers[0],task_status:'running'},...workers.slice(1)],locks:[]})")
    expect(dialog).to_contain_text("状态已变更")
    expect(dialog.get_by_role("button", name="暂停", exact=True)).to_have_count(1)
    expect(dialog).not_to_contain_text("record://TEST-128")
    assert page.evaluate("reviewRequests().length") == 1
    refresh.click()
    page.wait_for_function("reviewRequests().length===2")
    page.evaluate("reply(reviewRequests()[0])")
    expect(dialog).not_to_contain_text("record://TEST-128")
    page.evaluate("reply(reviewRequests()[1])")
    expect(dialog).to_contain_text("record://TEST-128")
    page.keyboard.press("Escape")
    expect(dialog).to_be_hidden()
    expect(entry).to_be_focused()
    page.evaluate("sendFrame({type:'thread.updated',thread:{...owner,runtime_context_budget:null}})")
    expect(notice).to_have_count(0)
    assert not page.evaluate("sent.some(f=>f.type==='fleet.followup.choose'||f.type==='chat.create'||f.type==='fleet.stop_all')")
    # A paused sibling and a stale inspection timestamp must not hide a live worker.
    page.set_viewport_size({"width": 320, "height": 550})
    page.evaluate("""() => {
      window.mixed = [{...workers[0],status:'paused'},{...workers[1],task_status:'running',latest_tool:'get_page_text'},workers[2]]
      window.fleetFrame = ids=>sendFrame({type:'fleet.status',at:'2000-01-01T00:00:00Z',workers:mixed,
        llm_active_thread_ids:ids,locks:[]})
      fleetFrame(['worker-1'])
    }""")
    strip = page.get_by_role("button", name="查看子任务", exact=True)
    expect(strip).to_be_visible()
    expect(strip).to_contain_text("处理中")
    expect(strip).to_contain_text("测试报告")
    assert strip.evaluate("el=>el.parentElement.scrollWidth<=el.parentElement.clientWidth+1")
    page.screenshot(path=shots / "fleet-320.png", animations="disabled")
    page.once("dialog", lambda d: d.dismiss())
    page.get_by_role("button", name="停止本次运行的全部子任务").click()
    assert not page.evaluate("sent.some(f=>f.type==='fleet.stop_all')")
    strip.focus()
    page.keyboard.press("Enter")
    expect(dialog).to_be_visible()
    expect(dialog.get_by_role("button", name="停止全部子任务")).to_be_in_viewport()
    page.keyboard.press("Escape")
    expect(dialog).to_be_hidden()
    expect(strip).to_be_focused()
    page.once("dialog", lambda d: d.accept())
    page.get_by_role("button", name="停止本次运行的全部子任务").click()
    assert page.evaluate("sent.filter(f=>f.type==='fleet.stop_all')") == [
        {"type":"fleet.stop_all", "orchestrator_run_id":"live"}]
    page.evaluate("fleetFrame(['outside-this-run'])")
    expect(strip).to_have_count(0)
    # Only the background owns automatic review windows. The panel must not race it.
    page.evaluate("""()=>{
      window.confirmAction=(tool)=>sendFrame({type:'security.confirmation.request',confirmation_id:tool,
        thread_id:owner.id,tool_name:tool,dangerous_apis:[tool],risk_level:'high',
        code_preview:'仅验证本地页面的测试结果',full_preview:'仅验证本地页面的测试结果',
        timeout_ms:45000,requested_at:new Date().toISOString()})
      window.resolveAction=tool=>sendFrame({type:'security.confirmation.resolved',confirmation_id:tool})
      window.deskOpens=()=>sent.filter(f=>f.type==='cockpit.open').length
    }""")
    for name, caption in [("spawn_worker", "启动子任务"), ("board_complete", "提交任务板")]:
        before = page.evaluate("deskOpens()")
        page.evaluate("tool=>confirmAction(tool)", name)
        confirm = page.locator("[data-minimal-confirm]")
        expect(confirm).to_be_visible()
        expect(confirm).to_contain_text(caption)
        expect(page.get_by_text("已升级至 Computer Use", exact=False)).to_have_count(0)
        expect(page.get_by_text("桌面任务已开始", exact=False)).to_have_count(0)
        expect(confirm.get_by_role("button", name="拒绝", exact=True)).to_be_focused()
        assert not page.evaluate("sent.some(f=>f.type==='security.confirmation.response'&&f.approved)")
        page.keyboard.press("Escape")
        page.wait_for_function("tool=>sent.some(f=>f.type==='security.confirmation.response'&&f.confirmation_id===tool&&!f.approved)", arg=name)
        page.evaluate("tool=>resolveAction(tool)", name)
        expect(confirm).to_have_count(0)
        assert page.evaluate("deskOpens()") == before
    assert not errors, errors
    browser.close()
print("PASS local summary, provider cache, scoped evidence, refresh, revocation, keyboard and 5 sizes")
