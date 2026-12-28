"""Exercise the real Studio browser and CLI using only a local DeepSeek fixture.
npm run build; python scripts/smoke-studio.py [--chromium PATH] [--webgl] [--mobile]
"""
import argparse
import json
import os
import socket
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument("--chromium")
parser.add_argument("--mobile", action="store_true")
parser.add_argument("--webgl", action="store_true")
parser.add_argument("--shots", type=Path)
params = parser.parse_args()
requests = []
hold = threading.Event()


class Fixture(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        assert self.headers["Authorization"] == "Bearer test-studio-only"
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        prompt = body["messages"][1]["content"]
        requests.append(prompt)
        reports = [m["content"] for m in body["messages"] if m["role"] == "tool"]
        tools = [t["function"]["name"] for t in body["tools"]]
        def call(name, **args):
            assert name in tools, tools
            return {"tool_calls": [{"id": f"call-{len(reports)}", "type": "function",
                                    "function": {"name": name, "arguments": json.dumps(args)}}]}
        result = {"content": "The brief is ready for review."}
        if "Owner request (goal)" in prompt:
            result = {"content": json.dumps({"research": "Check data quality", "product": "Review requirements"})}
        elif "Owner request (summary)" in prompt:
            assert prompt.count("The brief is ready for review.") == 2
            result = {"content": "Both desks completed the review."}
        elif "Pause this job" in prompt:
            hold.wait(60)
        elif "Select a video" in prompt:
            assert "Quote one insight" in prompt
            if not reports:
                result = call("read_file", path="brief.md")
            elif len(reports) == 1:
                assert "Documentary" in reports[0]
                result = call("mcp_cockpit_top_videos", limit=1)
            elif len(reports) == 2:
                assert "Cape Town" in reports[1] and "8724" in reports[1]
                result = call("write_file", path="ideas/next.md", content="Cape Town led with 8,724 views.\n")
            else:
                assert len(reports) == 3
                result = {"content": "Cape Town led with 8,724 views. I prepared ideas/next.md."}
        elif "Owner request (chat)" in prompt:
            result = {"content": "Ready to review your footage."}
        data = json.dumps({"choices": [{"message": result}]}).encode()
        try:
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except (ConnectionResetError, BrokenPipeError):
            pass


def check(page, url, first, second, export):
    errors = []
    page.set_default_timeout(15500)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("response", lambda r: errors.append((r.status, r.url)) if r.status >= 400 else None)
    def shot(name):
        if params.shots:
            params.shots.mkdir(exist_ok=True, parents=True)
            page.screenshot(path=str(params.shots / (name + ".png")))
    def click(s):
        page.locator(s + ":visible").first.click()
    def see(s, text):
        expect(page.locator(s).first).to_contain_text(text, timeout=17000)
    def tab(name):
        if not page.locator("#drawer").is_visible() or (params.mobile and "open" not in page.locator("#drawer").get_attribute("class")):
            click("#openteam")
        click("[data-tab=" + name + "]")
    def submit(text):
        page.fill("#message", text)
        click("#command [type=submit]")
    def save():
        click("#setup-form [type=submit]")
        expect(page.locator("#modal")).not_to_be_visible()
    try:
        page.goto(url)
        see("#connection", "Studio")
        if params.webgl:
            expect(page.locator("#space canvas")).to_have_count(1)
        shot("room")
        click("#rooms")
        click("[data-folder]")
        page.fill("#folder-path", str(second))
        save()
        see("#project", "Video lab")
        tab("studio")
        click("[data-skill=new]")
        page.locator("#skill-upload").set_input_files({"name": "SKILL.md", "mimeType": "text/markdown",
                "buffer": b"---\nname: Editorial review\n---\nQuote one insight"})
        expect(page.locator("#skill-name")).to_have_value("Editorial review")
        save()
        click("[data-cockpit]")
        page.fill("#youtube-path", str(export))
        save()
        click("[data-configure=new]")
        page.fill("#agent-name", "Story Editor")
        page.fill("#agent-role", "Review video ideas against channel analytics.")
        page.locator('input[name=skills]').check()
        page.locator('input[name=tools]').check()
        page.locator('input[value=codex]').check()
        page.locator('input[value=claude]').check()
        page.locator('input[value=deepseek]').check()
        shot("hire")
        save()
        see("#inspector", "Story Editor")
        submit("Select a video and write the insight to ideas/next.md.")
        see(".chain", "8,724")
        assert not (second / "ideas/next.md").exists()
        click("[data-diff]")
        see(".st-file", "Cape Town")
        shot("review")
        click("[data-apply]")
        see("#inspector", "Files applied")
        assert (second / "ideas/next.md").read_text().strip() == "Cape Town led with 8,724 views."
        assert not (first / "ideas/next.md").exists()
        tab("studio")
        shot("tools")
        see("#inspector", "Editorial review")
        click("#rooms")
        click("[data-showproject]")
        see("#project", "Agency")
        tab("studio")
        assert "Story Editor" not in page.locator("#inspector").inner_text()
        if params.webgl:
            click("#rooms")
            click("[data-room=research]")
            see("#interact", "Researcher")
            if params.mobile:
                page.locator("#interact").tap()
            else:
                page.keyboard.press("e")
        else:
            tab("team")
            click("[data-talkto=research]")
        submit("What are you working on?")
        see("#messages", "Ready to review")
        click("[data-compose=assign]")
        submit("Pause this job")
        click(".chain [data-cancel]")
        see(".chain", "Stopped")
        hold.set()
        click("[data-retryjob]")
        expect(page.locator("#message")).to_have_value("Pause this job")
        tab("team")
        click("[data-seat=growth]")
        click("[data-compose=goal]")
        submit("Review the proposed channel launch")
        see(".chain", "Both desks completed")
        shot("goal")
        assert not errors, errors
        print("Browser passed. WebGL", params.webgl, "mobile", params.mobile, "requests", len(requests))
    except Exception:
        print("Page errors", errors, "view", page.locator("body").inner_text()[-850:])
        shot("error")
        raise


with tempfile.TemporaryDirectory() as t, ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as llm:
    threading.Thread(target=llm.serve_forever, daemon=True).start()
    base = Path(t)
    first, second, export = base / "Agency", base / "Video lab", base / "analytics.json"
    first.mkdir()
    second.mkdir()
    (second / "brief.md").write_text("Documentary")
    export.write_text('[{"title":"Cape Town","views":8724},{"title":"Sydney","views":784}]')
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = str(sock.getsockname()[1])
    env = dict(os.environ, DEEPSEEK_API_KEY="test-studio-only", SMOOTHWAY_HOME=str(base / "state"),
               SMOOTHWAY_DEEPSEEK_URL=f"http://127.0.0.1:{llm.server_port}/chat/completions")
    app = os.getenv("STUDIO_CLI", "dist/index.js")
    launch = ["node", app, "studio", str(first), "--port", port, "--engine", "deepseek"]
    if "STUDIO_PORTABLE" in os.environ:
        portable = Path(os.environ["STUDIO_PORTABLE"]).resolve()
        launch = [str(portable / "runtime/node.exe"), str(portable / "launch.mjs"), str(first)]
        env["SMOOTHWAY_NO_OPEN"] = "1"
    with subprocess.Popen(launch,
                          cwd=root, env=env, stdout=subprocess.PIPE, text=True) as proc:
        try:
            address = next((line.strip().split()[-1] for line in proc.stdout
                            if line.startswith("Private Studio URL ")), "")
            assert address.startswith("http://127.0.0.1:") and "#control=" in address, "Studio failed to start"
            with sync_playwright() as pw:
                flags = ["--no-zygote", "--single-process"] if params.chromium else []
                flags += ["--enable-unsafe-swiftshader", "--use-gl=angle", "--use-angle=swiftshader"] if params.webgl else ["--disable-webgl"]
                browser = pw.chromium.launch(executable_path=params.chromium, args=flags)
                page = browser.new_page(viewport=dict(width=390 if params.mobile else 1440,
                                             height=844 if params.mobile else 900), reduced_motion="reduce",
                                        has_touch=params.mobile, is_mobile=params.mobile)
                check(page, address, first, second, export)
                browser.close()
        finally:
            hold.set()
            proc.terminate()
            llm.shutdown()
