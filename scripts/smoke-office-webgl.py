"""Offline graphics, sleep/wake and floor navigation smoke test on a large synthetic roster."""
import argparse
import json
import re
from pathlib import Path
from runpy import run_path
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
fixture = run_path(str(root / "scripts/bench-office-ui.py"))["fixture"]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--chromium")
parser.add_argument("--swiftshader", action="store_true")
args = parser.parse_args()
flags = ["--enable-unsafe-swiftshader", "--use-gl=angle", "--use-angle=swiftshader",
         "--no-zygote", "--single-process"] if args.swiftshader else []
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=args.chromium, args=flags)
    page = browser.new_page(viewport={"width": 1120, "height": 668})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.context.set_offline(True)
    html = (root / "office/index.html").read_text()
    scripts = re.findall(r'<script src="([^"]+)"></script>', html)
    css = (root / "office/style.css").read_text()
    page.set_content(re.sub(r'<script src="[^"]+"></script>', '', html).replace(
        '<link rel="stylesheet" href="style.css">', '<style>' + css + '</style>'))
    page.evaluate(fixture, 500)
    # Only step the WebGL loop. Leave Chromium events and layout on normal time.
    page.evaluate("""() => {
        const native = window.requestAnimationFrame.bind(window);
        let draw, now = 100, calls = 0;
        performance.now = () => now;
        window.requestAnimationFrame = fn => {
            if (fn.name !== "animate") return native(fn);
            draw = fn;
            return 1;
        };
        for (const gl of [WebGLRenderingContext, WebGL2RenderingContext]) {
            const original = gl.prototype.drawElements;
            gl.prototype.drawElements = function(...args) {
                calls++;
                return original.apply(this, args);
            };
        }
        window.step = (dt=17) => {now+=dt; calls=0; draw(now); return calls};
    }""")
    for name in scripts:
        path = root / ("node_modules/three/build/three.min.js" if name == "three.min.js" else "office/" + name)
        page.add_script_tag(content=path.read_text())
    assert not errors, errors
    canvas = page.locator("#space canvas")
    assert canvas.count() == 1
    page.wait_for_timeout(700)
    page.evaluate("step(100)")
    page.locator("#find").fill("desk-499")
    page.locator("#results [data-visit]").click()
    assert page.evaluate("step()") > 0
    assert "499" in page.locator("#roomname").text_content()
    assert page.locator("#number").text_content() == "100"
    assert page.locator(".tag").count() == 5
    page.locator("#helpbtn").click()
    page.locator("#render-meter").check()
    widths = {}
    for mode in ("native", "eco", "auto"):
        page.locator("#render-quality").select_option(mode)
        assert page.evaluate("step()") > 0
        widths[mode] = canvas.evaluate("el=>el.width")
    assert widths["eco"] < widths["native"], widths
    assert page.locator(".frame-meter").is_visible()
    page.keyboard.press("Escape")
    page.locator("#rooms").click()
    page.locator("#find").fill("colleague 321")
    page.locator("#results [data-seat]").click()
    page.evaluate("step()")
    assert page.locator("#number").text_content() == "65"
    assert "Colleague 321" in page.locator("#inspector").inner_text()
    assert page.locator(".tag").count() == 5
    page.keyboard.press("Escape")
    page.locator("#visit").click()
    page.evaluate("step(100)")
    page.evaluate("step(13000)")
    assert page.evaluate("step(1000)") == 0, "idle office still submits geometry"
    page.keyboard.down("w")
    assert page.evaluate("step()") > 0, "keyboard input did not resume drawing"
    page.keyboard.up("w")
    assert not errors, errors
    print(json.dumps(dict(agents=500, floors=[100, 65], desks=5, render_widths=widths,
                          idle_draws=0, wake=True)))
    browser.close()
