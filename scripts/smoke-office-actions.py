"""Check live founder interactions against a temporary office with scripted worker replies.

Run npm run build, then python scripts/smoke-office-actions.py [--chromium /path/to/chromium].
Python Playwright is required. The default uses the no-WebGL fallback. Pass --swiftshader
to exercise the WebGL stage too, or --mobile to drive the narrow-screen action bar.
No real board credentials or provider are required.
"""
import argparse
from pathlib import Path
import subprocess
from time import monotonic
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]


def check(browser, url, webgl, mobile):
    base, token = url.split("#control=")
    assert base.startswith("http://127.0.0.1:")
    viewport = {"width": 390, "height": 844} if mobile else {"width": 1280, "height": 800}
    page = browser.new_page(viewport=viewport, has_touch=mobile, is_mobile=mobile, reduced_motion="reduce")
    page.set_default_timeout(12000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("response", lambda r: errors.append(r.status) if r.status >= 400 else None)
    page.goto(url)
    expect(page.locator(".entry[data-seat=research]").first).to_be_attached(timeout=12000)
    assert page.url == base, "Founder URL fragment was not cleared"
    if webgl:
        expect(page.locator("#space canvas")).to_have_count(1)
    else:
        expect(page.locator("#space canvas")).to_have_count(0)

    # The browser sends every action. Independently verify the real ledger and
    # board after each step, including work outside the currently open drawer.
    def wait_for(test):
        deadline = monotonic() + 12
        while True:
            result = page.request.get(base + "api/office", headers={"Authorization": "Bearer " + token})
            assert result.status == 200
            snapshot = result.json()
            result.dispose()
            if test(snapshot["control"]):
                return snapshot
            assert monotonic() < deadline, snapshot["control"]
            page.wait_for_timeout(100)

    def command(slug, kind, text):
        if webgl and kind == "chat":
            page.locator("#rooms").click()
            page.locator(f"[data-room={slug}]").click()
            expect(page.locator("#interact")).to_contain_text("Market Researcher", timeout=12000)
            if mobile:
                page.locator("#interact").tap()
            else:
                page.keyboard.press("e")
            expect(page.locator("#message")).to_have_value("")
        elif mobile:
            if page.locator("#dismiss").is_visible():
                page.locator("#dismiss").tap()
            page.locator("#recipient").tap()
            page.locator(f"[data-pick={slug}]").tap()
            page.locator({"chat": "#talk", "assign": "#assign-task", "goal": "#delegate"}[kind]).tap()
        else:
            page.locator("[data-tab=team]:visible").first.click()
            page.locator(f".entry[data-seat={slug}]:visible").first.click()
            page.locator(f"[data-compose={kind}]:visible").first.click()
        page.locator("#message").fill(text)
        page.locator("#command button[type=submit]").click()

    def finished(action):
        snapshot = wait_for(lambda c: any(j["action"] == action and j["status"] == "done" for j in c["jobs"]))
        return next(j for j in snapshot["control"]["jobs"] if j["action"] == action)

    def report(job):
        page.locator(f'.chain [data-task="{job["taskId"]}"]:visible').first.click()
        expect(page.locator("#inspector")).to_contain_text(job["result"], timeout=12000)

    command("research", "chat", "How should we start?")
    reply = finished("chat")
    expect(page.locator("#inspector")).to_contain_text(reply["result"], timeout=12000)
    assert reply["slug"] == "research"
    if webgl:
        page.locator("#overview").click()
    command("research", "assign", "Define the pilot baseline")
    report(finished("assign"))
    page.locator("[data-revise]").first.click()
    page.locator("#feedback").fill("Use five sample orders")
    page.locator("#confirm button[type=submit]").click()
    revision = finished("revise")
    report(revision)
    page.locator("[data-approve]").first.click()
    page.locator("#confirm button[type=submit]").click()
    state = wait_for(lambda c: len(c["approvals"]) == 2)
    decisions = state["control"]["approvals"]
    assert [d["decision"] for d in decisions] == ["changes_requested", "approved"]
    assert decisions[1]["taskId"] == revision["taskId"]

    command("growth", "goal", "Ask Research and Product to plan the pilot")
    summary = finished("summary")
    report(summary)
    command("research", "assign", "hold-open pending my decision")
    active = wait_for(lambda c: c["jobs"][-1]["status"] == "running")["control"]["jobs"][-1]
    page.locator(f'[data-cancel="{active["id"]}"]:visible').first.click()
    state = wait_for(lambda c: c["jobs"][-1]["status"] == "cancelled")
    assert next(t for t in state["tasks"] if t["id"] == active["taskId"])["status"] == "cancelled"
    expect(page.locator(".chain")).to_contain_text("Stopped", timeout=12000)
    page.locator(f'[data-retryjob="{active["id"]}"]').click()
    expect(page.locator("#message")).to_have_value("hold-open pending my decision")
    assert [j["action"] for j in state["control"]["jobs"]] == [
        "chat", "assign", "revise", "goal", "delegate", "delegate", "summary", "assign",
    ]
    # Interrupting a plan also cancels its queued delegate. Neither report
    # should trigger a new summary after the founder stops the work.
    command("growth", "goal", "hold-team until the founder clarifies")
    state = wait_for(lambda c: len(c["jobs"]) == 11 and c["jobs"][-2]["status"] == "running")
    goal = state["control"]["jobs"][-3]
    # Wait for a UI poll to show the delegates before testing the group prompt.
    page.locator(f'[data-cancel="{goal["id"]}"]:visible').filter(has_text="Stop team").first.click()
    page.locator("#confirm button[type=submit]").click()
    state = wait_for(lambda c: all(j["status"] == "cancelled" for j in c["jobs"][-2:]))
    assert len(state["control"]["jobs"]) == 11
    assert state["control"]["jobs"][-3]["stopRequested"]
    expect(page.locator(".chain [data-cancel]")).to_have_count(0, timeout=12000)
    assert not errors, errors
    print("Live founder chat, assignment, revision, approval, delegation and stop passed.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--chromium")
    parser.add_argument("--swiftshader", action="store_true")
    parser.add_argument("--mobile", action="store_true")
    options = parser.parse_args()
    flags = ["--no-zygote", "--single-process"]
    flags += (["--enable-unsafe-swiftshader", "--use-gl=angle", "--use-angle=swiftshader"]
              if options.swiftshader else ["--disable-webgl"])
    with subprocess.Popen(["node", "scripts/mock-office-board.mjs"], cwd=root,
                          stdout=subprocess.PIPE, text=True) as server:
        try:
            address = server.stdout.readline().strip()
            assert address, "Build the office first with npm run build"
            with sync_playwright() as pw:
                browser = pw.chromium.launch(executable_path=options.chromium, args=flags)
                check(browser, address, options.swiftshader, options.mobile)
                browser.close()
        finally:
            server.terminate()
