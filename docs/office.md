# Agent office

## Open your company

Use the CLI built from this branch. Follow the [installation instructions](../README.md#try-the-branch) and open the same private directory where you ran `company-agents init`. The office reads the current workspace and does not deploy workers, issue assignments, or start the sales watcher.

```sh
company-agents office
```

Visit [http://127.0.0.1:3200/](http://127.0.0.1:3200/). Use the exact address printed at startup. Press Ctrl+C in the terminal to stop. Pick another port with `--port 3210` if needed.

The live view requests a new snapshot three seconds after each response. Select the connection badge to see when the last snapshot arrived and which sources responded. A failed request marks the last response as disconnected. The view reconnects automatically.

| Source | What appears |
| --- | --- |
| Paperclip with an initialized owner session | Up to five desks per floor, reporting lines, assigned issues, status and comments. The board query requests the 100 most recently updated issues and up to 20 latest comments per issue. |
| Local SQLite sales workspace | Drafts awaiting action, messages being submitted, the chosen offer and the most recent review, when available. Suppressed and stopped leads are excluded from open drafts. |
| `--test` | Reads `.company-agents/test/sales.sqlite` instead of the live CRM. The same Paperclip board appears in both views. |

A CRM alone has no Paperclip workers. The directory reports missing sources instead of inventing activity. If the board is offline, check the company directory, run `company-agents status`, and confirm that the existing Paperclip service and local owner credentials are available. Use a recent browser with WebGL for 3D movement. The directory, records and playback controls also work without 3D acceleration.

## Inspect a result

1. Select a name or desk in **Overview**. Drag to rotate, scroll to zoom, and use the crosshair button to reset the camera. Larger teams can switch floors from the directory.
2. Choose **Visit desk** for a close-up, or use **Walk**. Move with WASD, hold Shift to move faster, and drag to look around. Arrow keys move and turn. Touch devices have an on-screen movement pad.
3. Aim at a desk and press E or tap the inspection prompt. Select a task to read its assignment, timestamps and reported work. Press Escape to return to the overview. Use T to open Team on small screens.
4. Use **Tasks** to search across the board, including unassigned work. Use **Drafts** to search recipients, subjects and message bodies. A worker's comment is a claim to check. A completed task establishes that work was reported, never that the founder approved an action.

The characters represent reported activity. Screens show job titles and statuses. A worker in a running state or an assignment in progress triggers typing. Short tasks can finish between polls. No desktop capture, keystroke collection, messaging or worker controls are involved.

## Save a private replay

```sh
company-agents office --test --export run.html
company-agents office --test --snapshot run.json
```

Choose a fresh filename for each export. Omit `--test` to read the live CRM. HTML includes the renderer, scripts and snapshot and works offline. JSON contains the projected source data. Both commands exit after writing a new file. Keep these files out of source control. They can include personal contact details, message bodies and private model output.

Use the play button, speed selector, timeline and jump-to-end button. Open a finished task with known start and finish times and select **Replay this task** to isolate its recorded interval. Times use the browser's local time zone. Replay reconstructs intervals from the latest task records and comment times. It does not recover lost attempts, deleted data or historical changes to assignments. Existing CRM totals reflect the snapshot. The view does not fabricate per-token progress.

## Local access

The server binds to loopback and checks the Host, Origin and fetch metadata headers. It serves a fixed set of files. Other processes on the same computer can access the loopback port. Use a trusted machine and keep the port private. The renderer and interface load locally. No external rendering service, cloud token or new model is needed.
