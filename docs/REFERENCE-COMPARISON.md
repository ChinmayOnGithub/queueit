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


## External implementation research

Reviewed on 2027-01-01:

- [LaNguAx/ChatGPT-Message-Queue-Extension](https://github.com/LaNguAx/ChatGPT-Message-Queue-Extension): separates the content entry point, DOM detector, sender, queue state machine, storage and panel. Its documented design uses a MutationObserver for generation changes and explicit retry/skip/stop handling.
- [vitae0/queuegpt](https://github.com/vitae0/queuegpt): documents a site adapter isolated from a non-reentrant queue manager. It waits for generation to start before treating a prompt as sent, then waits for stable completion before advancing. Its README calls out ChatGPT DOM selectors as a fragile integration boundary.
- [PaulSec/prompt-queue-extension](https://github.com/PaulSec/prompt-queue-extension): uses a DOM observer around the Stop streaming control and keeps queue items visible with explicit error recovery.
- [Chrome extension content-script guidance](https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/chrome-extensions/references/extensions/content-scripts.md): supports using content scripts for DOM observation, event-driven updates, and message passing; it also recommends careful DOM work and cleanup.
- [Lexical editor documentation](https://lexical.dev/docs/intro): explains that rich editors maintain an internal editor model alongside the DOM. This reinforces why QueueIt must verify editor acceptance and the resulting user turn rather than assuming a DOM text write or click succeeded.

### Architecture decision

QueueIt should keep three concepts separate:

1. **Pending FIFO** — prompts not yet accepted by ChatGPT. Only the head item may be attempted.
2. **In-flight prompt** — at most one prompt that ChatGPT has accepted and is currently answering. It is removed from the pending FIFO at acknowledgement, but its ID and text remain persisted until its matching assistant response completes.
3. **Provider state** — a ChatGPT-specific adapter that observes composer input, Stop/Send controls, busy state, user-turn acknowledgement and assistant response completion. Queue policy must not depend on stale DOM nodes or QueueIt's own injected controls.

A prompt is never removed before a matching user turn is observed. An in-flight prompt is restored as blocked at the head if a reload or uncertain completion interrupts the worker. This protects both FIFO order and against silent duplicate sends.


## Current ChatGPT app-shell compatibility research (2027-01-01)

A further source review found a likely reason for accepted prompts remaining in **Check delivery**: QueueIt's delivery adapter only read the legacy `[data-message-author-role="user|assistant"]` markers. Public reports from October 2026 document account-specific ChatGPT layouts where those markers and the old `data-testid` spelling are absent. Newer observed markers include:

- User: `[data-user-message-bubble="true"]`, `[data-chatgpt-search-unit-key$=":user"]`, and `[data-content-search-unit-key$=":user"]`.
- Assistant: `[data-chatgpt-search-unit-key$=":assistant"]`, `[data-content-search-unit-key$=":assistant"]`, and `[data-markdown-text-style="assistant-message"]`.
- Some layouts use `data-test-id` rather than `data-testid`.
- In one reported layout, `[data-conversation-role="assistant"]` labels an `h4` while the answer body is a sibling inside the assistant search unit.

QueueIt now reads these public rendered-DOM markers as fallbacks, extracts answer text from the assistant markdown body, and sorts user/assistant message nodes by document order. It re-resolves the exact submitted user turn on each response poll so a React node replacement does not leave the worker holding a detached element. Matching now requires the full normalized prompt instead of a substring, and selects the newest new exact match to support repeated identical prompts.

This is read-only DOM compatibility work. It does not call private ChatGPT endpoints, inspect account tokens, or bypass access controls. The selectors are undocumented and can change; the adapter logs node counts and the matched user-turn state when response completion times out. Current-layout live verification is still required.
