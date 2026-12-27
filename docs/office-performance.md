# Smoothway HQ performance and scaling

## Start with four workers

Use the [DeepSeek V4.1 Flash setup](deepseek.md) for hosted inference. No local model download or inference GPU is required on this route. The browser still benefits from hardware acceleration. Install the updated CLI and worker, open PowerShell in the private company directory and start the office.

```powershell
$env:COMPANY_AGENTS_CONCURRENCY = "4"
company-agents office --control
```

On Linux or macOS run `COMPANY_AGENTS_CONCURRENCY=4 company-agents office --control`. A setting of four lets four different desks work at once when independent assignments are ready. The default is one. The maximum is twelve. Choose a value before starting the server. To change it, stop the founder server and restart with a different value. Existing jobs can keep running in Paperclip. Lowering the limit lets them finish.

Start with one small test assignment, check billing and provider errors, then give the manager a goal involving multiple specialists. Increase concurrency only if you see queued work across independent desks, enough CPU and RAM headroom, acceptable response times, and room in your provider budget. Reduce it if you see throttling or memory pressure. A worker slot limits office dispatches. Scheduled Paperclip runs and separate CLI processes can generate additional calls. Leave scheduled reviews off while testing. A higher limit increases the possible rate of spending.

## How the roster scales

- On a 500-person roster the office has 100 floors. Each floor has up to five interactive characters. A project wing has up to three boards. Use **Rooms** or **Team** to find a colleague. Compatible floors reuse character rigs, desk geometry and room textures.
- A single plan considers up to 24 configured direct reports and selects up to three specialists. Use department managers and separate goals to divide a large project. The same desk handles one office job at a time. Its summary waits for the required reports.
- The board view shows up to 100 recent issues with up to 20 comments apiece. The dispatcher separately checks older active assignments. At 1,000 open issues the occupancy check reaches its limit and pauses new assignments until the count falls. Activity initially builds 30 cards. Use the load-more control for earlier work. Queue history and the full roster still grow with use.
- Visible live tabs poll about every three seconds. Unchanged snapshots return HTTP 304 with headers only. Polling and replay pause in hidden tabs. The founder process continues dispatching pending work even when the browser closes.

## Graphics

Open Help with **?** and enable **Show frame meter**. Move or start **Walk → Watch team** to measure ongoing frames on your own hardware. Idle mode spends less work on ambient animation and can suspend rendering after twelve seconds without input or active desks. A hidden tab skips drawing. Keyboard, mouse, touch and incoming changes wake the office.

| Mode | Behavior |
| --- | --- |
| Auto | Uses full detail near the camera. Reduces distant character triangles and adjusts drawing resolution during sustained slow movement. Starts with a budget of 2.35 million pixels. |
| Native | Keeps the full character geometry and caps the device pixel ratio at 1.8. Useful for inspecting small details. |
| Eco | Uses a smaller pixel budget and allows more resolution reduction for integrated graphics and battery use. |

Static surfaces share draw calls. Walls and camera bounds hide work outside the view. The controls, reports, animated hands, visits, conversations and approvals remain available across all three modes in a live founder session. Staffed exports provide local planning and a separate saved replay. AI work requires a live session.

## Measurements

These local tests compare revision `3cfcda0` to this implementation. A 500-desk fixture in headless Chromium 140 measured browser event handling through layout, using the median of nine runs. The 300-job queue benchmark used real SQLite and authenticated loopback HTTP, with a synthetic board and simulated completions. Queue times are medians of three runs. Increasing the dispatch limit from one to twelve contributed to the result. Hosted model latency, costs and Paperclip network traffic are outside this test.

| Operation | Previous | Updated |
| --- | ---: | ---: |
| Open Activity with 500 records | 94.1 ms | 4.1 ms |
| Open task list | 17.2 ms | 3.3 ms |
| Process 300 independent office jobs | 1,592 ms | 143 ms |
| Dispatch rounds for 300 jobs | 300 | 25 |
| Body bytes across 30 unchanged polls after first load | 17,255,880 | 0 |

The first 300-desk response was 575,196 bytes. A separate run with 500 jobs completed in 42 dispatch rounds at twelve slots. Navigation in WebGL reached the last desk on floor 100, then another desk on floor 65.

The rendering test used the same saved office, a 1280 × 720 Chromium viewport, SwiftShader and 15 movement samples per view. The camera and drawing buffer sizes match in each pair. These medians describe submitted work per frame. Actual frame rate depends on the GPU, display and scene.

| View | Draw calls before | Draw calls after | Triangles before | Triangles after |
| --- | ---: | ---: | ---: | ---: |
| Overview | 278 | 95 | 252,100 | 86,259 |
| Main corridor | 379 | 200 | 263,378 | 100,375 |
| Growth desk | 129 | 46 | 120,146 | 62,498 |

## Reproduce the checks

Use Node 24, the repository dependencies and Python Playwright with Chromium. Run the commands from the source checkout. The UI test uses the older git revision for comparison. The render test needs a staffed HTML export with the Growth desk. To compare GPU work between revisions, export the same snapshot with both builds and run the command on each. For CPU-only Chromium add `--swiftshader`. The browser scripts accept `--chromium /path/to/chromium`.

```sh
npm run check
node scripts/office-benchmark.mjs 300 1
node scripts/office-benchmark.mjs 300 12
node scripts/office-benchmark.mjs 500 12
python scripts/bench-office-ui.py --base 3cfcda0 --agents 500
python scripts/smoke-office-webgl.py
python scripts/smoke-office-actions.py
python scripts/smoke-office-actions.py --swiftshader --mobile
python scripts/bench-office-render.py /private/office.html --count 15
```

The queue benchmark also accepts the path to another compiled dist directory as its third argument. Store real company exports outside the repository.

The action smoke test uses the real HTTP server and SQLite queue with an isolated in-memory board and scripted replies. The Docker stack smoke test uses Paperclip, PostgreSQL and ZeroClaw with a local inference fixture. It interrupts an active request and reassigns the same desk.
