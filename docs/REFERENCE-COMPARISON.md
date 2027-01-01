# Reference comparison: ChatGPT Queue + Optimizer

Reviewed on 2027-01-01: https://github.com/MarsLuay/chatgpt-queue-optimizer

## What the reference project does

The reference project is much larger than a lightweight prompt queue. Its README and source tree show:

- Separate running jobs targeted at browser tabs and conversation identities.
- A popup that can choose target tabs and inspect running instances.
- Durable job checkpoints and delivery phases, rather than one global queue record.
- Provider adapters and response classifiers.
- Bounded wait/retry and recovery policies.
- Tests for delivery contracts, provider adapters, conversation capacity, and recovery.
- Chrome and Firefox packaging.

Relevant reference areas include `rust/queue_engine.rs`, `rust/background_controller.rs`, `rust/content_controller.rs`, `test/issue-43-delivery-contract.test.js`, and `test/issue-51-conversation-capacity.test.js`.

## QueueIt gaps found

At the time of review, QueueIt had:

1. One global `queueit.state` storage key. Two tabs could overwrite one another.
2. An empty background worker. There was no sender-tab identity available to content scripts.
3. A popup that read and displayed only one global queue.
4. No guard tying an active queue to the conversation where it began.
5. CSS that followed the operating system preference, not ChatGPT's own theme.
6. No automated delivery-contract or multi-tab tests.
7. ChatGPT-only support. The reference supports ChatGPT, Gemini and Claude queue flows.

## Changes in this implementation

- The background worker returns the sender tab ID to each content script.
- Queue state is stored under `queueit.state.tab.<tabId>`, allowing separate ChatGPT tabs to run independently.
- The queue records its conversation URL and stops if the user switches to a different conversation during execution.
- The popup is now a settings surface, not a global prompt list.
- The popup and floating cards can match the current ChatGPT theme, or use an explicit Light/Dark override.
- Per-tab storage is removed when its browser tab closes.
- The same WXT source builds for Chrome and Firefox.

## What remains out of scope / still needed

This change does not copy the reference project's full Rust/WASM scheduler. QueueIt remains a small ChatGPT-only extension.

Before calling delivery production-reliable, add automated DOM fixtures and live browser smoke tests for:

- Two ChatGPT tabs running separate queues at the same time.
- A new chat changing from `/` to `/c/<id>` after the first message.
- Navigation to another existing conversation while a queue is waiting.
- A response that streams in multiple assistant DOM nodes.
- Provider errors, retry buttons, rate-limit notices and stalled generation.
- Browser restart and interrupted submission recovery.

The current implementation fails closed on an ambiguous delivery or unexpected conversation navigation. It does not claim to solve every ChatGPT DOM variation.


## Queue visibility and in-flight prompt handling (2027-01-01)

A further review found two lifecycle hazards in QueueIt:

- The composer action hid ChatGPT's native Stop button with `display:none`, while generation detection still queried that hidden node. The detector could therefore report a completed response as still generating. QueueIt now leaves the native Stop control visible, filters for a visible/enabled provider Stop button, excludes QueueIt's own injected Send now button from provider send discovery, and refreshes composer actions on input/composition and provider DOM changes.
- A prompt remained in the pending list until its assistant response completed. This conflated "pending" with "accepted and processing". QueueIt now removes the exact item from the pending FIFO list as soon as its matching new user turn is acknowledged, stores it as a separate in-flight record, and does not send the next pending item until that exact assistant response completes. If the tab reloads or response completion becomes uncertain, the in-flight prompt is restored at the head as blocked so it cannot be lost or silently duplicated.

The new contract tests cover composer action visibility and exact-ID acknowledgement/removal. This is still DOM integration that must be smoke-tested against the live ChatGPT UI; unit tests cannot guarantee every provider markup variation.
