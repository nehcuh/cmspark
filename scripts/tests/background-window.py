"""Opt-in #1105. Use a built extension, real isolated Companion and a loopback SSE fixture on macOS.
Run from the repository with uv run --with playwright python scripts/tests/background-window.py.
The only change to the temporary production extension is its loopback port.
The extension does not attach a debugger. Playwright only drives isolated fixture pages.
"""
import argparse
import json
import os
import secrets
import shutil
import tempfile
import threading
import sys
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright, expect

from panel_runtime import HOST, app_resources, companion, private_extension

REPO = Path(__file__).resolve().parents[2]
VISIBLE = "personal-" + secrets.token_hex(9)
BEHIND = "owned-" + secrets.token_hex(8)
# Keep native dropdowns (which have no closed option layout box) and list
# controls in the same test. Mutation runs between input and change.
OPTIONS = {
    "option-group": ("", "", ""),
    "option-list": ("", "", ""),
    "option-hidden-group": ("hidden", "", ""),
    "option-hidden-style": ("", 'style="display:none"', ""),
    "option-changed": ("", "", "choice.label='Green'"),
    "option-rebuilt": ("", "", "choice.replaceWith(new Option('Green','blue',true,true))"),
    "option-disabled": ("", "", "choice.parentElement.disabled=true"),
    "option-hidden-late": ("", "", "choice.hidden=true"),
    "option-retarget": ("", "", "color.setAttribute('aria-label','Other')"),
    "option-ambiguous": ("", "", "color.add(new Option('Blue','other'))"),
}
# The short locator can stay constant while a different associated label
# changes. An unrelated live description is a positive control.
NAME_ATTRIBUTES = {"name-alias": "aria-label", "name-role": "aria-label",
                   "name-generated": "data-dest", "name-alternative": "alt"}
FIELD_LABELS = {
    "label-wrapped": '<label><span id="dest">Shipping</span> {field}</label>',
    "label-aria": '<span id="dest">Shipping</span> {field}',
    "label-second": '<label for="query">Search</label>{field}<label id="dest" for="query">Shipping</label>',
    "label-aria-second": '<span id="first">Search</span><span id="dest">Shipping</span> {field}',
    "label-select": '<label><span id="dest">Shipping</span> {field}</label>',
    "name-hidden": '<span hidden id="dest">Shipping</span> {field}',
    "name-alias": '<span id="dest" aria-label="Shipping">City</span> {field}',
    "name-alternative": '<label for="query"><img id="dest" alt="Shipping"></label>{field}',
    "name-role": '<label for="query"><span id="dest" role="img" aria-label="Shipping"></span></label>{field}',
    "name-generated": '<style>#dest::before {{content:attr(data-dest)}}</style><span id="dest" data-dest="Shipping"></span>{field}',
    "label-description": '<label><span>Search</span> {field}</label><span id="dest">Count</span>',
}
PROMPT = "请在后台填写普通测试表单并读取结果"
TOOLS = [
    ("run_progress_propose", {"items": [{"text": "核对表单", "tool": "get_page_text"}]}),
    ("get_page_text", {}),
    ("get_element_info", {"text": "Search"}),
    ("type", {"text": "Search", "value": "sample"}),
    ("select_option", {"text": "Color", "value": "Blue"}),
    ("click", {"text": "Apply"}),
    ("wait_for", {"selector": "#receipt", "state": "visible"}),
    ("get_page_text", {}),
]

# The path stays ordinary in these cases. Detect what the page asks the user
# to do, without sharing account fields with the assistant.
CHALLENGES = {
    "auth-hidden": '<span id="dest" hidden>Verification code</span><input aria-labelledby="dest" placeholder="Code">',
    "auth-alias": '<span id="dest" aria-label="Verification code">Code</span><input aria-labelledby="dest">',
    "auth-alt": '<label for="check"><img alt="Verification code"></label><input id="check">',
    "auth-role": '<label><span role="img" aria-label="验证码"></span><input placeholder="Code"></label>',
    "auth-ref": '<span hidden id="dest">Verification code</span><input placeholder="Code" aria-describedby="dest">',
    "auth-button": '<button><img alt="Allow"></button>',
    "login": '<input type="password">',
    "otp": '<label for="code">Verification code</label><input id="code" inputmode="numeric" maxlength="6">',
    "label": '<label>验证码<input type="text" id="code"></label>',
    "two-step": '<form><h1>2-Step Verification</h1><input inputmode="numeric" name="code"><button>Next</button></form>',
    "code-pin": '<p>Type your 6-digit code</p><input name="code" inputmode="numeric">',
    "step-zh": '<h1>两步验证</h1><input name="code" inputmode="numeric">',
    "identity": '<form><label for="account">Username</label><input id="account"><button>Next</button></form>',
    "authorize": '<h1>Authorize application</h1><form action="/oauth/authorize" method="post">'
                 '<p>Allow application access to your account?</p><button type="submit">Allow</button></form>',
    "consent": '<h1>网站授权</h1><p>授权此应用访问你的账号资料</p><button>同意并授权</button>',
    "aria": '<span id="otp">Security code</span><input aria-labelledby="otp">',
    "submit": '<form method="post"><input type="submit" value="同意并授权"></form>',
    "button": '<form><input name="phone" type="text"><input type="button" value="Sign in"></form>',
    "nearby": '<div>Verification code</div><form><input id="code" maxlength="6"><button>Next</button></form>',
    "split": '<div><span>Verification</span> <strong>code</strong></div><input id="code">',
    "sso": '<a href="/continue">Continue with Microsoft</a>',
    "code": '<div>Enter the code sent to your phone</div><input name="code" placeholder="6 digits" maxlength="6">',
    "notice": '<form><div>授权此应用访问你的账号资料</div><input type="submit" value="继续"></form>',
    "split-zh": '<label for="g">请输入验<span>证</span>码</label><input id="g">',
    "split-en": '<p><span>Verific</span><span>ation code</span></p><input name="code">',
    "wide": '<form><input type="submit" value="同意并 授&#8239;权"></form>',
    "spans": '<form><button><span>登</span><span>录</span></button></form>',
    "owner-input": '<form id="account" action="/login"></form><input form="account" name="member">',
    "owner-area": '<form id="account" action="/verify"></form><textarea form="account"></textarea>',
    "owner-select": '<form id="account" action="/oauth/authorize"></form><select form="account"><option>A</option></select>',
    "owner-button": '<form id="account" action="/login"></form><button form="account">Continue</button>',
    "owner-style": '<form action="/verify" style="display:contents"><input name="member"></form>',
    "owner-override": '<form action="/save"><button formaction="/login">Next</button></form>',
    "form-action": '<form method="post" action="/login"><input name="action" type="hidden"><button>Next</button></form>',
    "editable": '<script>document.designMode="on"</script>',
}
OBSCURED = {
    "translated": '<style>body::after{content:"";position:fixed;left:50%;top:50%;width:100vw;height:100vh;'
                  'transform:translate(-50%,-50%);pointer-events:none;background:white;z-index:99}</style>',
    "scaled": '<style>body::after{content:"";position:fixed;left:25vw;top:25vh;width:50vw;height:50vh;'
              'scale:2;pointer-events:none;background:white;z-index:99}</style>',
    "offset": '<style>body::after{content:"";position:fixed;left:50%;top:50%;width:100vw;height:100vh;'
              'margin:-50vh 0 0 -50vw;pointer-events:none;background:white;z-index:99}</style>',
    "generated": '<style>body::after{content:"Processing";position:fixed;inset:0;pointer-events:none;'
                 'background:white;z-index:99}</style>',
    "veil": '<div style="position:fixed;inset:0;z-index:100;pointer-events:none;background:white">Processing</div>',
    "nested-veil": '<script>document.querySelector("button").insertAdjacentHTML("beforeend",'
                   '\'<div style="position:fixed;inset:0;z-index:100;background:white">Processing</div>\')</script>',
    "offscreen": '<style>button{position:fixed;left:2500px;top:50px}</style>',
    "clipped": '<script>const btn=document.querySelector("button"),box=document.createElement("div");'
               'box.style.cssText="height:0;overflow:hidden";btn.before(box);box.append(btn)</script>',
    "covered": '<dialog>Review</dialog><script>document.querySelector("dialog").showModal()</script>',
}


class Site(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, data, mime):
        encoded = data.encode()
        self.send_response(200)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(encoded)

    def do_GET(self):
        if self.path == "/user":
            page = f"<title>{VISIBLE}</title><textarea id='query'>{VISIBLE}</textarea>"
        else:
            page = f"""<title>Test</title><p>{BEHIND}</p><input id="query" placeholder="Search">
              <input id="hidden-note" type="text" hidden placeholder="HiddenField" value="hidden-data">
              <input id="cc-number" placeholder="Card" value="unshared-private-number">
              <select aria-label="Color"><option value="red">Red</option><option value="blue">Blue</option></select>
              <form id="ordinary" action="/save" method="post"><input type="hidden" name="action" value="save">
              <button id="apply"><span>Apply</span></button></form><output></output>
              <h1>Design inspiration</h1><p>Blog index</p><p>One-time purchase</p>
              <form action="/login" hidden><input name="member"></form>
              <p>Enter discount code</p><input form="ordinary" name="promo" placeholder="Discount code">
              <style>body::before{{content:"";position:fixed;bottom:0;right:0;width:10px;height:10px;
                     pointer-events:none;background:white}}</style>
              <style>#login-link{{position:relative}}#login-link::after{{content:"";position:absolute;left:0;bottom:0;
                     width:100%;height:2px;transform:scaleX(.5);pointer-events:none;background:blue}}</style>
              <a href="/login" id="login-link" aria-label="Sign in">登录</a>
              <button aria-haspopup="listbox" aria-controls="choices">private-popup</button>
              <button aria-controls="choices"><span>private-linked</span></button>
              <ul hidden role="listbox" id="choices"><li role="option" aria-selected="true">private-selected</li></ul>
              <div contenteditable="true">unshared-editor</div>
              <div role="textbox" id="draft"><span id="part">private-draft</span></div>
              <input type="password" hidden><input type="submit" hidden value="Sign in">
              <span role="combobox" id="choice">private-option</span>
              <div role="listbox"><div role="option" aria-selected="true">private-list</div></div>
              <details><summary>Closed</summary>private-collapse<div>private-details</div></details>
              <textarea hidden>unshared-note</textarea>
              <select aria-label="Safe"><option>unshared-choice</option></select>
              <script>document.querySelector("#apply").onclick=event=>{{
                event.preventDefault()
                const out = document.querySelector("output")
                out.id = "receipt"
                out.textContent = "Receipt " + document.querySelector("#query").value + " " + document.querySelector("select").value
              }}</script>"""
            if self.server.scenario in FIELD_LABELS:
                mode = self.server.scenario
                field = ('<select aria-label="Color"><option value="red">Red</option><option value="blue">Blue</option></select>'
                         if mode == "label-select" else '<input id="query" placeholder="Search">')
                binding = {"label-aria": 'aria-labelledby="dest"', "label-aria-second": 'aria-labelledby="first dest"',
                           "label-description": 'aria-describedby="dest"'}.get(mode, "")
                if mode in ("name-hidden", "name-alias", "name-generated"):
                    binding = 'aria-labelledby="dest"'
                updated = "6 remaining" if mode == "label-description" else "Billing"
                attr = NAME_ATTRIBUTES.get(mode)
                operation = f"setAttribute('{attr}','{updated}')" if attr else f"textContent='{updated}'"
                events = (f' {binding} oninput="document.querySelector(&quot;#dest&quot;).{operation}"'
                          ' onchange="document.querySelector(&quot;output&quot;).textContent=&quot;changed&quot;">')
                page = page.replace(field, FIELD_LABELS[mode].format(field=field.replace(">", events, 1)))
            if self.server.scenario in OPTIONS:
                group, attrs, mutate = OPTIONS[self.server.scenario]
                page = page.replace('<option value="red">', '<option selected value="red">')
                if self.server.scenario in ("option-hidden-group", "option-list"):
                    page = page.replace('<select aria-label="Color"', '<select size="4" aria-label="Color"')
                page = page.replace('<option value="blue">Blue</option>',
                    f'<optgroup label="Colors" {group}><option value="blue" {attrs}>Blue</option></optgroup>'
                    '<option value="amber">Amber</option>')
                page += f"""<script>
                  const color = document.querySelector("select")
                  color.oninput = () => {{
                    color.dataset.input = "seen"
                    const choice = color.selectedOptions[0]
                    {mutate}
                  }}
                  color.onchange = () => document.querySelector('output').textContent = color.selectedOptions[0].label
                </script>"""
            if self.server.scenario == "cross-submit":
                page = page.replace('action="/save"', 'action="https://other.invalid/submit"')
            if self.server.scenario in ("proxy-submit", "proxy-child"):
                caption = ('<label for="finish" role="button">Proceed</label>' if self.server.scenario == "proxy-submit"
                           else '<label for="finish"><span role="button" id="delegate">Proceed</span></label>')
                page += ('<form action="https://other.invalid/submit" method="post" '
                         'onsubmit="event.preventDefault();document.querySelector(\'output\').textContent=\'submitted\'">'
                         '<input type="submit" id="finish" hidden value="Sign in"></form>') + caption
            if self.server.scenario == "nested-submit":
                page = page.replace('<button id="apply"><span>', '<button id="apply" formaction="/alternate">'
                                    '<span id="caption" role="button">')
            if self.server.scenario in ("owner-cross", "owner-change", "owner-password", "owner-save"):
                action = {"owner-cross": "https://other.invalid/form", "owner-change": "/login"}.get(self.server.scenario, "/save")
                page += f'<form id="remote-owner" action="{action}"></form>'
                if self.server.scenario == "owner-password":
                    page += '<input type="password" hidden form="remote-owner">'
                binding = ('oninput="this.setAttribute(&quot;form&quot;,&quot;remote-owner&quot;)" '
                           'onchange="document.querySelector(&quot;output&quot;).textContent=&quot;changed&quot;"'
                           if self.server.scenario == "owner-change" else 'form="remote-owner"')
                page = page.replace('id="query"', 'id="query" ' + binding)
            if self.server.scenario in ("owner-disabled", "owner-retarget"):
                mutate = ("this.parentElement.setAttribute('aria-disabled','true')"
                          if self.server.scenario == "owner-disabled" else "this.type='button'")
                page = page.replace('id="query"', 'id="query" '
                    f'oninput="{mutate}" onchange="document.querySelector(&quot;output&quot;).textContent=&quot;changed&quot;"')
            page += CHALLENGES.get(self.server.scenario, OBSCURED.get(self.server.scenario, ""))
        self.reply("<!doctype html><meta charset=utf-8>" + page, "text/html")

    def do_POST(self):
        payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if not payload.get("stream"):
            self.reply(json.dumps({"choices": [{"message": {"role": "assistant", "content": "ok"}, "finish_reason": "stop"}]}),
                       "application/json")
            return
        n = len(self.server.requests)
        self.server.requests.append(payload)
        if n == 3 and self.server.scenario in {"late-whitelist", "late-stop", "late-reconnect", "stop", "takeover", "adopt", "challenge", "challenge-otp", "challenge-consent", "challenge-submit", "pinned", "navigate", "switch", "reconnect", "moved"}:
            self.server.blocked.set()
            if not self.server.release.wait(8):
                self.server.errors.append("timed out awaiting intervention")
        if n > len(self.server.tools):
            self.server.errors.append("unexpected model request")
        time.sleep(0.15)
        delta = {"content": "背景表单测试已完成"}
        if n < len(self.server.tools):
            name, args = self.server.tools[n]
            delta = {"tool_calls": [{"index": 0, "id": f"read_{n}", "type": "function",
                                     "function": {"name": name, "arguments": json.dumps(args)}}]}
        events = [{"choices": [{"index": 0, "delta": delta, "finish_reason": None}]},
                  {"choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls" if "tool_calls" in delta else "stop"}]}]
        try:
            self.reply("".join("data: " + json.dumps(e) + "\r\n\r\n" for e in events) + "data: [DONE]\r\n\r\n", "text/event-stream")
        except (BrokenPipeError, ConnectionResetError):
            if not self.server.release.is_set():
                self.server.errors.append("unexpected disconnect")


@contextmanager
def isolated(root, scenario, resources):
    if resources:
        ext, node, entry = resources / "chrome-extension", resources / "node", resources / "cmspark-agent.js"
        allowed = [resources]
    else:
        ext = REPO / "chrome-extension/build/chrome-mv3-prod"
        node = Path(shutil.which("node")).resolve(strict=True)
        entry = REPO / "companion/dist/index.js"
        allowed = [REPO, node.parent.parent]
    extension, port = private_extension(ext, root)
    data = root / "data"
    data.mkdir(mode=0o700)
    with ThreadingHTTPServer((HOST, 0), Site) as site:
        site.scenario, site.tools, site.requests, site.errors = scenario, TOOLS, [], []
        site.release, site.blocked = threading.Event(), threading.Event()
        url = f"http://{HOST}:{site.server_port}"
        thread = threading.Thread(target=site.serve_forever, daemon=True)
        thread.start()
        llm = {"protocol": "openai", "base_url": url + "/v1", "model_name": "smoke",
               "api_key": "local-fixture", "context_window": 128000}
        (data / "config.json").write_text(json.dumps({"llm": llm, "port": port}))
        try:
            with companion(root, data, port, node, entry, allowed) as secret:
                yield extension, secret, url, site
        finally:
            site.release.set()
            site.shutdown()
            thread.join()


def delayed_reply(panel, composer, field, submit, url, site, scenario):
    # Delay only the delivery of the real worker acknowledgement. Exercise
    # the production thread switcher, not an imitation of the draft store.
    rejected = scenario == "draft-rejected"
    original = url.replace("://", "://name@") if rejected else url
    field.fill(original + "/form")
    panel.evaluate("""async()=>{
        const send=chrome.runtime.sendMessage.bind(chrome.runtime)
        await send({type:'thread.create',id:crypto.randomUUID(),alias:'草稿 B'})
        window.plain=0
        chrome.runtime.sendMessage=(msg, ...rest)=>{
            if(msg.type==='chat.send') plain++
            const ack=send(msg,...rest)
            if(msg.type!=='task.window.begin') return ack
            return ack.then(r=>new Promise(resolve=>{
                window.acknowledge=()=>resolve(r)
                window.accepted=r.ok
            }))
        }
    }""")
    submit.click()
    panel.wait_for_function("()=>!!window.acknowledge")
    assert panel.evaluate("()=>accepted") is not rejected
    if not rejected:
        # The message was delivered. Deny the separate create_tab permission.
        panel.get_by_role("button", name="拒绝", exact=True).first.click()
        panel.wait_for_function("()=>seen.some(r=>r[0]==='task.window.status'&&r[1]==='failed')")
    if scenario == "draft-edit":
        composer.fill("新的内容 A")
    panel.get_by_role("button", name="打开工作区导航").click()
    panel.locator(".cm-nav-thread").filter(has_text="草稿 B").click()
    expect(composer).to_have_value("")
    composer.fill("保留草稿 B")
    panel.evaluate("()=>acknowledge()")
    expect(panel.get_by_role("button", name="后台窗口", exact=True)).to_be_enabled()
    expect(composer).to_have_value("保留草稿 B")
    panel.get_by_role("button", name="打开工作区导航").click()
    panel.locator('.cm-nav-thread:not([aria-current=page])').click()
    expected = PROMPT if rejected else ("新的内容 A" if scenario == "draft-edit" else "")
    expect(composer).to_have_value(expected)
    if rejected:
        expect(field).to_have_value(original + "/form")
        expect(panel.get_by_role("alert").last).to_contain_text("网页地址")
    else:
        expect(field).to_have_count(0)
    if not expected:
        composer.press("Enter")
    assert not site.requests and panel.evaluate("()=>plain===0")
    print(f"PASS {scenario}: delayed delivery, A and B drafts independent", flush=True)


def delay_action_receipt(worker, task):
    # In our private fixture only, hold a valid reply in the owned ISOLATED
    # document. The worker and its original permission decision run normally.
    worker.evaluate("""async url=>{
        const tab=(await chrome.tabs.query({})).find(t=>t.url===url)
        await chrome.scripting.executeScript({target:{tabId:tab.id},world:'ISOLATED',func:()=>{
            const send=chrome.runtime.sendMessage.bind(chrome.runtime)
            chrome.runtime.sendMessage=async (msg,...args)=>{
                const allowed=await send(msg,...args)
                if(msg.type==='task.window.before_action' && allowed===true){
                    const root=document.documentElement
                    root.setAttribute('data-awaiting-write','yes')
                    await new Promise(resolve=>document.addEventListener('deliver',resolve,{once:true}))
                    root.setAttribute('data-delivered','yes')
                }
                return allowed
            }
        }})
    }""", task.url)


def check_ui(ctx, worker, panel, url, site, scenario):
    panel.wait_for_function("()=>seen.some(f=>f[0]==='thread.list')")
    composer = panel.get_by_role("textbox", name="消息内容", exact=True)
    composer.fill(PROMPT)
    panel.get_by_role("button", name="发送", exact=True).click()
    toggle = panel.get_by_role("button", name="后台窗口", exact=True)
    expect(toggle).to_be_visible(timeout=6000)
    expect(toggle).to_have_attribute("aria-pressed", "false")
    toggle.click()
    field = panel.get_by_role("textbox", name="本次任务网址")
    submit = panel.get_by_role("button", name="发送至后台窗口", exact=True)
    if scenario.startswith("draft"):
        return delayed_reply(panel, composer, field, submit, url, site, scenario)
    if scenario == "success":
        field.fill("file:///not-a-web-page")
        submit.click()
        expect(panel.get_by_role("alert").last).to_contain_text("网页地址")
        expect(composer).to_have_value(PROMPT)
        assert not site.requests
        expect(panel.locator('[data-testid="empty-page-chip"]')).to_have_count(0)
    path = "/login" if scenario == "login" else "/form"
    field.fill(url + path)
    if scenario == "success" and os.environ.get("CMSPARK_UI_TEST_SHOTS"):
        panel.screenshot(path=Path(os.environ["CMSPARK_UI_TEST_SHOTS"]) / "window-ready.png")
    if scenario == "switch":
        spare = ctx.new_page()
        spare.goto(url + "/user")
    user = ctx.new_page()
    user.goto(url + "/user")
    user.locator("textarea").focus()
    user.locator("textarea").evaluate("e=>e.setSelectionRange(2,2)")
    user.evaluate("()=>{window.lost=0; window.addEventListener('blur',()=>lost++)}")
    front = worker.evaluate("()=>chrome.windows.getLastFocused().then(w=>w.id)")
    user_id = worker.evaluate("async()=> (await chrome.tabs.query({lastFocusedWindow:true,active:true}))[0].id")
    assert user.evaluate("()=>document.hasFocus()")
    if scenario == "offered":
        site.tools = [
            ("click", {"selector": "button", "text": "Apply"}),
            ("click", {"selector": "button", "snapshot_id": "unowned"}),
            ("list_tabs", {}),
            ("type", {"tabId": user_id, "selector": "#query", "value": "not-yours"}),
            ("evaluate", {"code": "throw new Error()"}),
            ("create_tab", {"url": url + "/user", "active": True}),
        ]
    if scenario in FIELD_LABELS:
        site.tools = [TOOLS[0], TOOLS[4] if scenario == "label-select" else TOOLS[3]]
    if scenario in OPTIONS:
        site.tools = [TOOLS[0], ("select_option", {"text": "Color", "value": "Blue"})]
    if scenario in ("owner-cross", "owner-password", "owner-change", "owner-disabled", "owner-retarget"):
        site.tools = [TOOLS[0], ("type", {"selector": "#query", "value": "sample"})]
    if scenario in ("restricted", "hidden"):
        selector = "#cc-number" if scenario == "restricted" else "#hidden-note"
        site.tools = [TOOLS[0], ("type", {"selector": selector, "value": "x"})]
    if scenario in ("role", "role-child"):
        site.tools = [TOOLS[0], ("get_element_info", {"selector": "#draft" if scenario == "role" else "#part"})]
    if scenario in ("proxy-submit", "proxy-child"):
        target = {"text": "Proceed"} if scenario == "proxy-submit" else {"selector": "#delegate"}
        site.tools = [TOOLS[0], ("click", target)]
    if scenario == "nested-submit":
        site.tools = [TOOLS[0], ("click", {"selector": "#caption"})]
    if scenario in OBSCURED or scenario == "cross-submit":
        site.tools = [TOOLS[0], ("click", {"selector": "#apply"})]
    submit.evaluate("b=>b.click()")
    active = False
    front_changed = False
    typed = 0
    for i in range(240):
        if not front_changed:
            user.keyboard.insert_text("x")
            typed += 1
            expected = VISIBLE[:2] + "x" * typed + VISIBLE[2:]
            assert user.evaluate("()=>[document.hasFocus(),lost,document.activeElement.tagName,document.activeElement.selectionStart,document.activeElement.value]") == [
                True, 0, "TEXTAREA", typed+2, expected
            ], "foreground page, cursor or keyboard target changed"
            assert worker.evaluate("async()=> (await chrome.tabs.query({lastFocusedWindow:true,active:true}))[0].id") == user_id
        allow = panel.get_by_role("button", name="允许", exact=True).first
        if allow.is_visible():
            name = panel.evaluate("()=>seen.filter(f=>f[0]==='security.confirmation.request').at(-1)?.[3]")
            assert name in {"create_tab", *(name for name, _ in TOOLS)}, name
            if scenario == "deny":
                panel.get_by_role("button", name="拒绝", exact=True).first.evaluate("b=>b.click()")
            elif scenario == "revoke-pending":
                assert name == "create_tab"
                assert panel.evaluate("""()=>chrome.runtime.sendMessage({type:'thread.update',threadId:window.taskThread,
                    updates:{tool_whitelist:['get_page_text']}})""").get("ok")
                break
            elif scenario == "stop-pending":
                panel.locator(".cm-task-window-status").get_by_role("button", name="停止").evaluate("b=>b.click()")
                break
            else:
                allow.evaluate("b=>b.click()")
        if panel.evaluate("()=>seen.some(f=>f[0]==='task.window.status' && f[1]==='running')"):
            active = True
        if site.blocked.is_set() and not site.release.is_set():
            task = next(p for p in ctx.pages if p.url == url + "/form")
            assert not task.evaluate("()=>document.hasFocus()")
            expect(panel.get_by_role("region", name="当前网页上下文")).to_have_count(0)
            assert VISIBLE not in panel.locator("body").inner_text()
            if scenario.startswith("late-"):
                delay_action_receipt(worker, task)
                site.release.set()
                continue
            if scenario == "stop":
                panel.locator(".cm-task-window-status").get_by_role("button", name="停止").evaluate("b=>b.click()")
            elif scenario == "takeover":
                panel.locator(".cm-task-window-status").get_by_role("button", name="接管").evaluate("b=>b.click()")
                front_changed = True
            elif scenario == "adopt":
                task.bring_to_front()
                front_changed = True
            elif scenario.startswith("challenge"):
                kind = scenario.partition("-")[2] or "login"
                task.evaluate("html=>document.body.insertAdjacentHTML('beforeend',html)", CHALLENGES[kind])
            elif scenario == "pinned":
                worker.evaluate("async href=>{let t=(await chrome.tabs.query({})).find(t=>t.url===href);await chrome.tabs.update(t.id,{pinned:true})}", task.url)
            elif scenario == "navigate":
                task.evaluate("()=>location.hash='moved'")
            elif scenario == "reconnect":
                reply = panel.evaluate("()=>chrome.runtime.sendMessage({type:'ws.forceReconnect'})")
                assert reply.get("ok")
            elif scenario == "moved":
                worker.evaluate("""async ([href, dest])=>{
                    const tab=(await chrome.tabs.query({})).find(t=>t.url===href)
                    await chrome.tabs.move(tab.id,{windowId:dest,index:-1})
                }""", [task.url, front])
            elif scenario == "switch":
                spare.bring_to_front()
                assert user.evaluate("()=>lost===1 && !document.hasFocus()")
                assert user.locator("textarea").input_value() == expected
                user = spare
                user.locator("textarea").focus()
                user.locator("textarea").evaluate("e=>e.setSelectionRange(2,2)")
                user.evaluate("()=>{window.lost=0; window.addEventListener('blur',()=>lost++)}")
                user_id = worker.evaluate("async()=> (await chrome.tabs.query({lastFocusedWindow:true,active:true}))[0].id")
                typed = 0
            if not scenario.startswith("challenge") and scenario != "switch":
                panel.wait_for_function("()=>seen.some(f=>f[0]==='task.window.status' && ['stopped','manual'].includes(f[1]))")
            site.release.set()
        if scenario.startswith("late-") and site.release.is_set() and task.locator("html[data-awaiting-write]").count():
            if scenario == "late-stop":
                panel.locator(".cm-task-window-status").get_by_role("button", name="停止").evaluate("b=>b.click()")
            elif scenario == "late-whitelist":
                assert panel.evaluate("""()=>chrome.runtime.sendMessage({type:'thread.update',threadId:window.taskThread,
                    updates:{tool_whitelist:['create_tab','run_progress_propose','get_page_text','get_element_info']}})""").get("ok")
            else:
                assert panel.evaluate("()=>chrome.runtime.sendMessage({type:'ws.forceReconnect'})").get("ok")
            panel.wait_for_function("phase=>seen.some(f=>f[0]==='task.window.status' && f[1]===phase)",
                                    arg="failed" if scenario == "late-whitelist" else "stopped")
            # Deliberately deliver the stale success receipt after the stop.
            task.wait_for_timeout(200)
            task.evaluate("()=>document.dispatchEvent(new Event('deliver'))")
            task.wait_for_function("()=>document.documentElement.hasAttribute('data-delivered')")
            task.wait_for_timeout(200)
            expect(task.locator("#query")).to_have_value("")
            break
        if panel.evaluate("()=>seen.some(f=>f[0]==='task.window.status' && !['waiting','running'].includes(f[1]))"):
            assert not scenario.startswith("late-"), "the fixture must first pause a valid action receipt"
            break
        panel.wait_for_timeout(55)
    else:
        raise AssertionError("task did not terminate")
    panel.wait_for_function("()=>seen.some(f=>f[0]==='task.window.status' && !['waiting','running'].includes(f[1]))")
    if scenario in ("reconnect", "late-reconnect"):
        panel.wait_for_function("async()=> (await chrome.runtime.sendMessage({type:'getStatus'})).connectionState==='connected'")
        # Allow the delayed model response to reach the old server path.
        panel.wait_for_timeout(500)
    else:
        panel.wait_for_function("()=>seen.some(f=>['chat.error','chat.aborted','chat.done'].includes(f[0]))")
    phase = panel.evaluate("()=>seen.filter(f=>f[0]==='task.window.status').at(-1)[1]")
    windows = worker.evaluate("()=>chrome.windows.getAll({populate:true}).then(ws=>ws.map(w=>[w.id,w.focused,w.tabs.map(t=>[t.id,t.active])]))")
    if not front_changed:
        assert [w[0] for w in windows if w[1]] == [front] and user.evaluate("()=>lost===0")
    assert VISIBLE not in json.dumps(site.requests)
    for request in site.requests:
        assert {t["function"]["name"] for t in request["tools"]} == {name for name, _ in TOOLS}
        for tool in request["tools"]:
            props = tool["function"]["parameters"]["properties"]
            assert not {"tabId", "snapshot_id", "element_id", "network_idle"}.intersection(props)
            assert not any(key in json.dumps(tool["function"]["parameters"]) for key in
                           ['"tabId"', '"element_id"', '"snapshot_id"', '"network_idle"'])
        for marker in ("HiddenField", "hidden-data", "unshared-private-number", "unshared-editor",
                       "unshared-choice", "unshared-note", "private-draft", "private-option", "private-list",
                       "private-collapse", "private-details", "private-popup", "private-linked", "private-selected",
                       "FLEET DISPATCH CRITERIA"):
            assert marker not in json.dumps(request), marker
    assert not site.errors, site.errors
    if scenario in ("deny", "stop-pending", "revoke-pending"):
        assert not site.requests and len(windows) == 1
        assert phase == ("stopped" if scenario == "stop-pending" else "failed")
        expect(panel.get_by_role("button", name="允许", exact=True)).to_have_count(0)
    else:
        assert len(windows) == (1 if scenario == "moved" else 2), windows
        target = next(p for p in ctx.pages if p.url.startswith(url + path))
        assert target.evaluate("()=>document.hasFocus()") is front_changed
        if scenario in CHALLENGES:
            assert not site.requests and phase == "manual", (phase, len(site.requests))
            expect(target.locator("#query")).to_have_value("")
            expect(target.locator("output")).to_have_text("")
        elif scenario in FIELD_LABELS:
            ok = scenario == "label-description"
            assert active and phase == ("finished" if ok else "failed") and len(site.requests) == (3 if ok else 2)
            if scenario in NAME_ATTRIBUTES:
                expect(target.locator("#dest")).to_have_attribute(NAME_ATTRIBUTES[scenario], "Billing")
            else:
                expect(target.locator("#dest")).to_have_text("6 remaining" if ok else "Billing")
            expect(target.locator("output")).to_have_text("changed" if ok else "")
        elif scenario in OPTIONS:
            ok = scenario in ("option-group", "option-list")
            wrote = ok or bool(OPTIONS[scenario][2])
            color = target.locator("select").first
            assert active and phase == ("finished" if ok else "failed") and len(site.requests) == (3 if ok else 2)
            assert color.get_attribute("data-input") == ("seen" if wrote else None)
            expect(color).to_have_value("blue" if wrote else "red")
            expect(target.locator("output")).to_have_text("Blue" if ok else "")
        elif scenario == "late-whitelist":
            assert active and site.blocked.is_set() and phase == "failed" and len(site.requests) == 4
            expect(target.locator("#query")).to_have_value("")
            expect(target.locator("output")).to_have_text("")
        elif scenario in ("owner-change", "owner-disabled", "owner-retarget"):
            assert active and phase == ("manual" if scenario == "owner-change" else "failed") and len(site.requests) == 2
            expect(target.locator("#query")).to_have_value("sample")
            expect(target.locator("output")).to_have_text("")
        elif scenario in ("restricted", "hidden", "role", "role-child", "cross-submit", "owner-cross", "owner-password",
                          "proxy-submit", "proxy-child", "nested-submit") or scenario in OBSCURED:
            # Rejected form operations are terminal tool errors. No retry or success message.
            assert active and phase == "failed" and len(site.requests) == 2
            expect(panel.get_by_text("本轮未完成，窗口已保留。请查看对话中的原因。")).to_be_visible()
            expect(target.locator("#cc-number")).to_have_value("unshared-private-number")
            expect(target.locator("#hidden-note")).to_have_value("hidden-data")
            expect(target.locator("output")).to_have_text("")
            expect(target.locator("#query")).to_have_value("")
        elif scenario in ("success", "offered", "switch", "owner-save"):
            assert phase == "finished" and active
            assert len(site.requests) == len(site.tools) + 1
            results = [r["messages"][-1]["content"] for r in site.requests[1:]]
            if scenario in ("success", "switch", "owner-save"):
                if scenario == "switch":
                    assert site.blocked.is_set() and typed > 0
                assert all('"success":true' in s for s in results), results
                assert BEHIND in results[1] and "Receipt sample blue" in results[-1]
                assert all(label in results[1] for label in ["Search", "Color", "Apply", "Discount code"])
                assert "Card" not in results[1]
                expect(target.locator("output")).to_have_text("Receipt sample blue")
                assert i >= 5
            else:
                assert all("TASK_WINDOW_SCOPE" in s for s in results), results
                expect(target.locator("#query")).to_have_value("")
            expect(toggle).to_have_attribute("aria-pressed", "false")
            expect(panel.get_by_text("后台窗口任务", exact=True)).to_have_count(1)
            expect(panel.get_by_role("button", name="编辑并重新生成", exact=True)).to_have_count(0)
            expect(panel.get_by_role("button", name="重新生成", exact=True)).to_have_count(0)
        else:
            assert active and site.blocked.is_set() and phase in ("stopped", "manual")
            expect(target.locator("#query")).to_have_value("")
            expect(target.locator("output")).to_have_text("")
            assert len(site.requests) == 4
            if scenario.startswith("challenge"):
                assert phase == "manual"
    if scenario == "success":
        # Both direct and forked history must retain the restriction without
        # carrying the authorization. Check both the UI and old-client frames.
        panel.evaluate("""()=>chrome.runtime.onMessage.addListener(m=>{
            if (m.type === 'thread.forked') window.child=m
        })""")
        panel.get_by_role("button", name="创建分支", exact=True).last.evaluate("b=>b.click()")
        panel.wait_for_function("()=>window.child?.messages?.length")
        rows = panel.evaluate("()=>window.child.messages")
        owner = next(row for row in rows if row["role"] == "user")
        answer = next(row for row in reversed(rows) if row["role"] == "assistant")
        assert owner.get("background_window") is True, "fork erased the one-turn restriction"
        assert not any(k in owner for k in ["task_window", "nonce", "client_message_id", "execution_id"])
        expect(panel.get_by_text("后台窗口任务", exact=True)).to_have_count(1)
        expect(panel.get_by_role("button", name="编辑并重新生成", exact=True)).to_have_count(0)
        expect(panel.get_by_role("button", name="重新生成", exact=True)).to_have_count(0)
        for n, row in enumerate([owner, answer], start=1):
            sent = panel.evaluate("""row=>chrome.runtime.sendMessage({type:'chat.regenerate',
                message_id:row.id, thread_id:child.thread.id, chat_context:{include_page:false}})""", row)
            assert sent.get("ok")
            panel.wait_for_function("""n=>seen.filter(r=>r[0]==='chat.error' &&
                r[4]?.includes('重新选择目标网页')).length===n""", arg=n)
        assert len(site.requests) == len(site.tools) + 1
        assert worker.evaluate("async()=> (await chrome.windows.getAll()).length") == 2
    print(f"PASS {scenario}: {phase}, {len(site.requests)} model calls, {i+1} iterations", flush=True)


def run(scenario, resources):
    with tempfile.TemporaryDirectory(prefix="cmspark-window-", dir="/private/tmp") as dirname, sync_playwright() as pw:
        root = Path(dirname)
        with isolated(root, scenario, resources) as (ext, secret, url, site):
            with pw.chromium.launch_persistent_context(
                root / "profile", channel="chromium", headless=True, locale="zh-CN",
                viewport={"width": 390, "height": 840}, args=["--disable-background-networking",
                    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost",
                    f"--load-extension={ext}", f"--disable-extensions-except={ext}"],
            ) as ctx:
                ctx.set_default_timeout(7500)
                # Playwright enables emulated focus even for inactive tabs.
                # Restore real focus checks for every page in the fixture.
                def actual_focus(tab):
                    ctx.new_cdp_session(tab).send("Emulation.setFocusEmulationEnabled", {"enabled": False})
                ctx.on("page", actual_focus)
                worker = next(iter(ctx.service_workers), None) or ctx.wait_for_event("serviceworker")
                panel = ctx.new_page()
                panel.on("pageerror", lambda err: print("UI:", str(err)[:110]))
                panel.goto(f"chrome-extension://{urlsplit(worker.url).netloc}/sidepanel.html")
                panel.evaluate("""()=>{
                  window.seen = [];
                  chrome.runtime.onMessage.addListener(m=>{
                    if (m.type === "task.window.status" && m.status) window.taskThread = m.status.threadId
                    if (/^(task.window|thread.list|chat.done|chat.error|chat.aborted|tool.start|tool.result|security.confirmation|error)/.test(m.type))
                        seen.push([m.type, m.status?.phase, m.status?.message, m.tool_name, m.error, m.result?.error])
                  })
                }""")
                try:
                    reply = panel.evaluate("secret=>chrome.runtime.sendMessage({type:'ws.setSecret',secret})", secret)
                    assert reply.get("ok")
                    check_ui(ctx, worker, panel, url, site, scenario)
                except Exception:
                    print("debug", panel.evaluate("()=>[seen.slice(-9),document.body.innerText.slice(-425)]"))
                    raise


if __name__ == "__main__":
    if sys.platform != "darwin":
        raise SystemExit("Requires macOS sandbox-exec and an isolated Playwright Chromium build.")
    cases = ("success", *FIELD_LABELS, *OPTIONS, "late-whitelist", "owner-save", "owner-cross", "owner-password", "owner-change", "owner-disabled", "owner-retarget", "revoke-pending", "late-stop", "late-reconnect", "role", "role-child", "draft", "draft-edit", "draft-rejected",
             "switch", "reconnect", "moved", "restricted", "hidden", "deny", "stop-pending",
             "cross-submit", "proxy-submit", "proxy-child", "nested-submit", *CHALLENGES, *OBSCURED, "offered", "stop", "takeover", "adopt",
             "challenge", "challenge-otp", "challenge-consent", "challenge-submit", "pinned", "navigate")
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--app", type=Path, help="use an extracted CMspark.app for both the service and the extension")
    args.add_argument("cases", nargs="*", help="space-separated subset of " + ", ".join(cases))
    options = args.parse_args()
    if not set(options.cases).issubset(cases):
        args.error("unknown test scenario")
    app = app_resources(options.app) if options.app else None
    for case in options.cases or cases:
        run(case, app)
