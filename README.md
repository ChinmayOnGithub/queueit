# QueueIt

A lightweight, local-first browser extension that queues prompts for ChatGPT and sends them one at a time.

## MVP

- Add, edit and remove text prompts.
- Start, pause, resume and stop a queue.
- Wait for ChatGPT generation to finish before sending the next prompt.
- Keep each browser tab's queue separate so multiple ChatGPT tabs can run in parallel.
- Bind a queue to its ChatGPT conversation and stop if the tab navigates to a different conversation.
- Match ChatGPT's light/dark theme, with Light and Dark overrides in the toolbar popup.
- Send queued prompts automatically by default, or switch to approval-before-each-prompt in the toolbar popup.
- Stop and ask for a delivery check only when QueueIt cannot confirm whether ChatGPT accepted a prompt.
- Store queue state in browser local storage.
- Fail closed when delivery or completion cannot be confirmed.

## Development

```sh
bun install
bun run dev
bun run compile
bun run build
bun run zip
```

For Firefox, use `bun run build:firefox` and `bun run zip:firefox`.

## Use

1. Load the unpacked extension from `.output/chrome-mv3` in Chrome, or the Firefox build from `.output/firefox-mv2` in Firefox.
2. Open a ChatGPT conversation at https://chatgpt.com.
3. While ChatGPT is responding, type your next prompt in its composer and press Enter or Tab to queue it. You can also use QueueIt controls beside the composer.
4. Queue cards appear inside that ChatGPT tab. Click a card to expand it; use Edit or Delete to change the pending sequence.
5. Open the QueueIt toolbar button to set **Match ChatGPT**, **Light**, or **Dark** appearance, and choose automatic sending or approval before each prompt. Automatic sending is the default. The popup does not display prompt queues.
6. Open another ChatGPT tab to run a separate queue in parallel.

Keep each ChatGPT tab open while its queue runs. Queue state is isolated by browser tab and removed when that tab closes.

The first release supports text prompts on ChatGPT only. Attachments and other AI platforms are not implemented yet. ChatGPT's web UI can change; if QueueIt cannot confirm a safe send or completed response, it pauses instead of guessing.

See [the reference comparison](docs/REFERENCE-COMPARISON.md) for known gaps and follow-up test requirements.
