"""Synthetic model and two independent pages for packaged-panel.py --cooperation."""

import json
import re
from itertools import count
from urllib.parse import urlsplit

from playwright.sync_api import expect

RECORDS = {"tests": ("TEST-128", "tests=passed"), "policy": ("POLICY-101", "policy=approved")}
STEPS = (("tests", 1), ("policy", 1), ("tests", 2))
TARGET = "head-v2"


def check(ok, message):
    if not ok:
        raise AssertionError(message)


def result(raw):
    # Unwrap only the local tool envelope, leaving the untrusted suffix alone.
    obj, _ = json.JSONDecoder().raw_decode(raw[raw.index("{") :])
    check(obj["success"], "tool rejected the fixture")
    return obj["data"]


class Scenario:
    """Only the providers are simulated. All tools, confirmations and receipts are real."""

    def __init__(self, nonce):
        self.paths = {f"/v1/probe-{nonce}-{task}": task for task in RECORDS}
        self.tabs = {}
        self.versions = {"tests": "head-v1", "policy": TARGET}
        self.pending = f"还需补验 tests {nonce}"
        self.done = f"两项版本均已核对 {nonce}"
        self.serial = count(1)
        self.reads = []
        self.plan = self.parent()
        next(self.plan)

    def site(self, path):
        task = self.paths.get(path)
        if not task:
            return None
        code, quote = RECORDS[task]
        return f"<title>Evidence {code}</title><main>record://{code} {self.versions[task]} {quote}</main>"

    def goal(self, task):
        return f"仅验证 {task}，读取本地合成测试标签页 {self.tabs[task]}，向主对话交付证据"

    def assignment(self, task):
        ref = "document:" + task
        return {
            "id": task,
            "goal": self.goal(task),
            "input_refs": [ref],
            "required_tools": ["get_page_text"],
            "criteria": [
                {
                    "id": "pass",
                    "description": "核对是否通过",
                    "input_ref": ref,
                    "required_quote": RECORDS[task][1],
                }
            ],
        }

    def parent(self):
        # The first turn deliberately submits a positive review of an outdated result.
        yield
        raw = yield (
            "cooperation_plan",
            {
                "objective": "核对两个独立来源的 head-v2",
                "inputs": [{"ref": "document:" + t, "version": TARGET} for t in RECORDS],
                "tasks": [self.assignment(t) for t in RECORDS],
            },
        )
        plan = result(raw)["plan"]
        check(set(plan["ready_task_ids"]) == set(RECORDS), "incorrect initial tasks")
        for attempt, tasks in ((1, ("tests", "policy")), (2, ("tests",))):
            for task in tasks:
                raw = yield (
                    "spawn_worker",
                    {"plan_id": plan["id"], "plan_task_id": task, "plan_task_attempt": attempt},
                )
                check(result(raw)["worker_id"], "missing worker")
            yield "wait_workers", {}
            for task in reversed(tasks):
                raw = yield "cooperation_status", {"task_id": task}
                info = result(raw)["plan"]["task"]
                refs = [d["ref"] for d in info["details"] if d.get("verification") == "traced" and d.get("ref")]
                check(info["id"] == task and refs, "missing traced tool receipt")
                raw = yield (
                    "cooperation_review",
                    {
                        "plan_id": plan["id"],
                        "task_id": task,
                        "source_version": info["source_version"],
                        "criteria": [
                            {"id": "pass", "passed": True, "reason": "记录报告通过，仍需核对版本", "refs": refs}
                        ],
                        "conflicts": [],
                    },
                )
                reviewed = result(raw)["plan"]["task"]
                expected = task == "policy" or attempt == 2
                check(reviewed["id"] == task and reviewed["accepted"] == expected, "wrong individual verdict")
            raw = yield "cooperation_status", {}
            status = result(raw)["plan"]
            check(status["accepted"] == (attempt == 2), "wrong aggregate verdict")
            check(status["accepted_tasks"] == attempt, "wrong number of verified tasks")
            check(status["ready_task_ids"] == (["tests"] if attempt == 1 else []), "wrong retry set")
            yield self.pending if attempt == 1 else self.done
        raise AssertionError("unexpected parent round")

    def worker(self, first, tools, names):
        check(names == {"get_page_text"}, "expected only the approved read tool")
        task = next(t for t in RECORDS if self.goal(t) in first)
        other = next(t for t in RECORDS if t != task)
        check("document:" + other not in first, "unrelated inputs in the task")
        if not tools:
            return "get_page_text", {"tabId": self.tabs[task]}
        check(len(tools) == 1, "unexpected additional read")
        code, quote = RECORDS[task]
        version = self.versions[task]
        raw = tools[0]["content"]
        check(all(token in raw for token in (code, quote, version)), "wrong page or version")
        check(RECORDS[other][0] not in raw, "wrong page contents")
        self.reads.append((task, version))
        evidence = {
            "kind": "quote",
            "value": quote,
            "tool_call_id": tools[0]["tool_call_id"],
            "observation": {
                "criterion_id": "pass",
                "source_locator": "record://" + code,
                "source_version": version,
                "provenance_group": code,
                "relation": "supports",
            },
        }
        return json.dumps(
            {"schema_version": 1, "facts": [{"claim": "本地测试记录 " + task, "evidence": [evidence]}]},
            ensure_ascii=False,
        )

    def respond(self, payload):
        messages = payload["messages"]
        names = {t["function"]["name"] for t in payload["tools"]}
        tools = [m for m in messages if m["role"] == "tool"]
        first = str(next(m["content"] for m in messages if m["role"] == "user"))
        if "cooperation_plan" in names:
            action = self.plan.send(tools[-1]["content"] if tools else "")
        else:
            action = self.worker(first, tools, names)
        if isinstance(action, str):
            return {"role": "assistant", "content": action}
        name, params = action
        check(name in names, "tool not exposed to caller")
        fn = {"name": name, "arguments": json.dumps(params, ensure_ascii=False)}
        call = {"index": 0, "id": f"call_{next(self.serial)}", "type": "function", "function": fn}
        return {"role": "assistant", "tool_calls": [call]}

    def approve(self, page, task, attempt):
        page.wait_for_function("goal=>window.latestApproval?.includes(goal)", arg=self.goal(task))
        allow = page.get_by_role("button", name="允许", exact=True)
        expect(allow).to_be_enabled()
        expect(page.get_by_text("启动子任务", exact=False).first).to_be_visible()
        # Ask Chrome for the actual window count, independently of React state.
        script = """async()=> (await chrome.tabs.query({})).filter(t=>
          t.url===chrome.runtime.getURL('tabs/cockpit.html')).length"""
        # Chrome can still list the preceding window while processing remove().
        # Require a loaded document in the window claimed for the new request.
        page.wait_for_function("""async()=>{
          const {open, windowId}=await chrome.runtime.sendMessage({type:'cockpit.status'})
          return open && (await chrome.tabs.query({})).some(t=>t.windowId===windowId &&
            t.url===chrome.runtime.getURL('tabs/cockpit.html') && t.status==='complete')
        }""")
        popups = [p for p in page.context.pages if urlsplit(p.url).path == "/tabs/cockpit.html"]
        check(len(popups) == 1, "missing or duplicated approval window")
        preview = popups[0].get_by_label("完整操作预览", exact=True)
        expect(preview).to_contain_text(self.goal(task))
        check(preview.text_content() == page.evaluate("()=>window.latestApproval"), "incomplete approval")
        for token in (f"第 {attempt} 次", '["get_page_text"]', "document:" + task, TARGET, RECORDS[task][1]):
            expect(preview).to_contain_text(token)
        check(page.evaluate(script) == 1, "duplicate approval windows")
        check(not page.evaluate("()=>window.desktopNotice"), "desktop activity claimed for a read")
        allow.click()

    def exercise(self, page, peers):
        model, site = peers
        model.active = "openai"
        model.scenario = self
        site.evidence = self
        tabs = {}
        for path, task in self.paths.items():
            target = site.url.removesuffix("/v1") + path
            tabs[task] = page.context.new_page()
            tabs[task].goto(target)
            tab = page.evaluate("async url=>(await chrome.tabs.query({})).find(t=>t.url===url)?.id", target)
            check(isinstance(tab, int), "synthetic tab unavailable")
            self.tabs[task] = tab
        page.bring_to_front()
        page.wait_for_function("()=>observed.format==='openai'")
        page.evaluate("""()=>{
          window.desktopNotice=false;
          chrome.runtime.onMessage.addListener(m=>{
            if(m.type==="security.confirmation.request" && m.tool_name==="spawn_worker")
              window.latestApproval=m.full_preview
          })
          new MutationObserver(()=>{
            if(document.body.textContent.includes('桌面操控进行中')) window.desktopNotice=true
          }).observe(document.body,{subtree:true,childList:true,characterData:true})
        }""")
        box = page.get_by_role("textbox", name="消息内容", exact=True)
        send = page.get_by_role("button", name="发送", exact=True)
        for step, reply in enumerate((self.pending, self.done), 1):
            msg = (
                "请并行检查本地合成页面的 policy 和 tests 版本。只读。"
                if step == 1
                else "已经更新，只补 tests。"
            )
            if step == 2:
                self.versions["tests"] = TARGET
                tabs["tests"].reload()
                page.bring_to_front()
            box.fill(msg)
            send.click()
            if step == 1:
                page.wait_for_function(
                    "()=>Boolean(document.querySelector('[data-active-thread-id]')?.dataset.activeThreadId)"
                )
                expect(box).to_have_value(msg)
                send.click()
            for task, attempt in STEPS:
                if attempt == step:
                    self.approve(page, task, attempt)
            expect(page.get_by_text(reply, exact=True).first).to_be_visible()
            page.get_by_role("button", name=re.compile("查看协作验收")).first.click()
            panel = page.get_by_role("region", name="协作验收", exact=True)
            expect(panel).to_be_visible()
            expect(panel).to_contain_text(f"{step}/2")
            page.keyboard.press("Escape")
            expect(panel).to_be_hidden()
            check(not any(p.errors for p in peers), "bad provider request")
            print(f"PASS {step}/2 · approved inputs, traceable versions and visible verdict", flush=True)
        check(
            sorted(self.reads) == [("policy", TARGET), ("tests", "head-v1"), ("tests", TARGET)],
            "unexpected retries",
        )
        check(not page.evaluate("()=>window.desktopNotice"), "desktop notice after worker approval")
        print("PASS cooperation · one window, three scoped reads, only the stale branch repeated", flush=True)
