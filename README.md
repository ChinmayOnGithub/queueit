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

## Prompt lifecycle

QueueIt uses a strict first-in, first-out (FIFO) lifecycle. A later prompt must never pass an earlier unfinished prompt, including one that is blocked and needs a delivery check.

Each prompt follows these stages:

1. **Queued** — the prompt is stored with a stable item ID and its position in the tab's queue. Editing or deleting a queued prompt does not change the order of the other prompts.
2. **Waiting for ChatGPT** — the worker selects only the first unfinished item. It waits for ChatGPT to become idle. A prompt is not written into the composer while a previous response is still running.
3. **Composer verified** — QueueIt resolves the live composer, writes the prompt, verifies the exact text, and checks that the Send control is enabled.
4. **Sending / awaiting acknowledgement** — QueueIt clicks Send and looks for a new or changed user turn whose text matches this prompt. A click alone is not proof of delivery. The moment that matching user turn appears, the prompt leaves the pending queue and moves into a separate **Processing** state.
5. **Waiting for response** — the acknowledged prompt is no longer a pending queue card. QueueIt tracks it separately as the one **Processing** prompt and waits for the assistant response that follows that exact user turn. The next pending prompt becomes the first queue card, but is not sent yet.
6. **Completed and removed** — QueueIt removes the item only after its matching assistant response appears, generation stops, busy indicators clear, and the response remains stable for the confirmation window. The next item then becomes the first item.
7. **Blocked / uncertain** — if QueueIt cannot prove whether the prompt was accepted or completed, it keeps the item and stops the queue. It does not silently delete it or automatically send it again. Check the conversation before choosing **I checked — retry** to avoid duplicate prompts.

### Retry and ordering

Retry changes the selected blocked item back to queued; it does not jump that item ahead of earlier prompts. QueueIt always resumes at the first unfinished position. If an earlier item is still pending, it runs first. If an earlier item is blocked, the queue stays blocked until that earlier item is resolved. This preserves FIFO order and prevents a retry click from unexpectedly skipping an item.

### State transition summary

`queued → waiting for idle → composer verified → send attempted → user turn acknowledged → waiting for response → completed → removed`

Any stage that cannot be verified moves the item to **blocked / uncertain** for a manual check. A page reload during an in-flight send is treated as uncertain because resending without checking could create a duplicate.

### What the queue card means

- **Queued**: not sent yet.
- **Processing**: ChatGPT accepted the matching user turn. The prompt has left the pending queue, but QueueIt is waiting for that turn's answer to finish before sending the next item.
- **Check delivery**: QueueIt could not safely prove delivery or completion. Review the chat before retrying.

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

The composer Queue action appears only when ChatGPT is actively generating and the composer contains a draft. QueueIt leaves ChatGPT's native Stop control intact; it must not hide a provider control and then mistake its own hidden DOM node for active generation. The action is refreshed on composer input and provider DOM state changes.\n\nThe first release supports text prompts on ChatGPT only. Attachments and other AI platforms are not implemented yet. ChatGPT's web UI can change; if QueueIt cannot confirm a safe send or completed response, it pauses instead of guessing.

See [the reference comparison](docs/REFERENCE-COMPARISON.md) for known gaps and follow-up test requirements.
