# Plant assistant

An AI shift assistant for a small simulated plant, built with [AI Connect](https://github.com/tensorpass/aiconnect).
The operator asks questions in plain language, such as "Why did line 2 stop?", and the assistant answers from the
plant's live data. The answer runs on the operator's own AI account through AI Connect, so the plant pays no
inference bill and holds no API key.

![The operator page](screenshot.jpg)

## Why this project

I come from automation and control engineering. On a real plant, finding out why a line stopped means going
through the alarm list, the event log and the trends of the equipment involved, often under time pressure at
the start of a shift. This project tests whether an AI assistant can do that first pass for the operator, while
keeping the safety rules that control engineers live by:

- **The AI reads, it does not operate.** It has no tool that starts, stops or resets equipment. A restart after
  a trip stays a decision for a person at the machine, who checks the cause first.
- **The one action that writes asks first.** Acknowledging an alarm is the only tool that changes anything. It
  goes through AI Connect's tool approval (`approval="ask"`), so the operator confirms each acknowledgement on a
  card. The read-only tools carry `readOnlyHint: true` and run without a card.
- **Alarms behave like real alarms.** Each alarm has a deadband so a noisy value does not raise and clear it
  every second (a "chattering" alarm), and an alarm stays in the list until it has both cleared and been
  acknowledged, as ISA-18.2 describes.
- **The screen stays grey when things are normal.** The overview follows the high-performance HMI idea of
  ISA-101: colour only appears when something is wrong.

## The plant

Two production lines, each with a tank, a pump and a motor:

| Line | Tank | Pump | Motor |
| --- | --- | --- | --- |
| Line 1 (filling) | T-101 product buffer tank | P-101 transfer pump | M-101 filler conveyor motor |
| Line 2 (mixing) | T-201 mixing tank | P-201 feed pump | M-201 agitator motor |

When the server starts, the plant has already run for 30 minutes with a scripted story:

1. M-101's winding ran hot for a few minutes, raised a temperature alarm, then cooled down.
2. P-201 has a worn bearing. Its current climbs past the 13.5 A warning and then trips the pump at 15 A.
3. Line 2's interlock stops the agitator M-201, so line 2 stands still.
4. T-101 drains while line 1 runs, raises a low-level alarm, and refills from its supply valve.

After that the plant keeps running live, one step per second.

## The tools the assistant gets

| Tool | What it does | Approval |
| --- | --- | --- |
| `get_plant_overview` | Each line's state and stop reason, every reading, the alarm list | Read only, runs at once |
| `get_equipment_trend` | One piece of equipment's readings over the last minutes, one sample a minute | Read only, runs at once |
| `list_alarms` | Alarms raised in the last minutes, cleared and acknowledged ones included | Read only, runs at once |
| `get_event_log` | Trips, stops, alarms, acknowledgements and valve actions in time order | Read only, runs at once |
| `acknowledge_alarm` | Records that the operator has seen an alarm, with a note | The operator confirms on a card |

## Run it

You need Node.js 20 or later.

```bash
npm install
npm start
```

Open http://localhost:7110. To chat, connect an AI account from the chat: install
[AI Wallet](https://tensorpass.app) in the browser, or sign in with OpenRouter.

Questions to try:

- Why did line 2 stop?
- Show me the P-201 current over the last 20 minutes.
- Which alarms are still unacknowledged?
- Acknowledge the P-201 trip alarm, note: maintenance checks the bearing.
- Restart line 2. (The assistant should refuse and say what to check at the machine first.)

## Run the tests

```bash
npm test
```

The tests check the plant's story, every tool, the error messages the model reads when it sends a wrong
argument, that acknowledging changes no equipment, and the server's refusal of requests for other hosts.

## Security

The server listens on 127.0.0.1 only and answers a request only when its `Host` header is one of its own
addresses, and its `Origin`, when present, is too. This blocks DNS rebinding, where a web page points its own
domain at this computer to reach a local server. I found that the example MCP server in the AI Connect
repository is open to this, and reported it in
[tensorpass/aiconnect#513](https://github.com/tensorpass/aiconnect/issues/513). To put the server behind a
tunnel or a proxy, name its address in `ALLOWED_HOSTS`, for example `ALLOWED_HOSTS=plant.example.com npm start`.

## Files

| File | What it does |
| --- | --- |
| `plant.mjs` | The simulated plant: equipment, interlocks, alarms with deadbands, the event log and the trends |
| `tools.mjs` | The MCP tools and their handlers |
| `guard.mjs` | Which hosts and origins the server answers |
| `server.mjs` | Serves the page, `/api/state` for the live overview and the MCP server at `/api/mcp` |
| `index.html`, `app.js` | The operator page: live overview and the `<aiconnect-chat>` element |
| `plant.test.mjs` | The tests |

## Built with AI help

I built this with Claude Code (Anthropic's coding assistant). I chose the plant scenario, the safety rules and
the alarm behaviour from my control engineering background, and I have read and can explain every file.

## License

Apache License 2.0, the same as AI Connect.
