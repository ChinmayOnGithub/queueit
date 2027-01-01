# QueueIt

A lightweight, local-first browser extension that queues prompts for ChatGPT and sends them one at a time.

## MVP

- Add and remove text prompts.
- Start, pause, resume and stop a queue.
- Wait for ChatGPT generation to finish before sending the next prompt.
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

1. Load the unpacked extension from `.output/chrome-mv3` in Chrome.
2. Open a ChatGPT conversation at https://chatgpt.com.
3. Add prompts in QueueIt and select **Start queue**.
4. Keep the ChatGPT tab open while the queue runs.

The first release supports text prompts on ChatGPT only. Attachments and other AI platforms are not implemented yet. ChatGPT's web UI can change; if QueueIt cannot confirm a safe send or completed response, it pauses instead of guessing.
