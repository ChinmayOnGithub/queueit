# QueueIt Product Specification

**Version:** 1.0
**Status:** Canonical pre-implementation product contract
**Audience:** Product owner, engineers, AI agents, reviewers

> This document is the product source of truth. Architecture, roadmap, implementation tasks, and agent instructions must conform to it.

## 0. Product Statement

**QueueIt makes AI chat interfaces queue-aware.**

Users can prepare their next instructions while an AI is still working, attach the files they need, and trust QueueIt to deliver each queued instruction only when the current conversation is genuinely ready.

QueueIt is not an AI client, model router, prompt generator, or replacement for ChatGPT, Claude, Gemini, or Grok. It is a browser-side orchestration layer for existing AI chat interfaces.

### Product promise

> **Write now. Attach now. Queue now. QueueIt sends when the AI is actually ready.**

The product succeeds when users no longer need to sit and watch an AI response finish just to send the next instruction.

## 1. Problem

AI chat interfaces are primarily synchronous: write, wait, receive, write again.

This is painful for multi-step coding, research, writing, repeated analysis, long conversations, and any workflow where the user already knows the next several instructions.

A second problem is multimodal work. A queued prompt may need images or files. Editing, reordering, pausing, restoring, or retrying that prompt must not silently lose its attachments.

Therefore QueueIt treats **prompt text and attachments as one delivery unit**.

## 2. Target Platforms

The initial product contract covers:

| Platform | Web target | Adapter |
|---|---|---|
| ChatGPT | chatgpt.com | ChatGPTAdapter |
| Claude | claude.ai | ClaudeAdapter |
| Gemini | gemini.google.com | GeminiAdapter |
| Grok | grok.com and supported Grok web hosts | GrokAdapter |

The platform list is a product requirement. The implementation must be adapter-based.

The queue engine must contain zero platform-specific DOM selectors or completion logic.

## 3. Product Boundaries

### QueueIt IS

- a local-first browser extension;
- a sequential prompt queue;
- a delivery coordinator;
- a platform adapter layer;
- an attachment-aware queue;
- a reliability and recovery layer;
- a pause/resume/stop control surface;
- a per-conversation workflow tool.

### QueueIt IS NOT

- an AI model;
- an API client for AI providers;
- a replacement chat application;
- an automatic prompt generator;
- a system that bypasses provider usage limits;
- a CAPTCHA/authentication/safety-control bypass;
- a hosted AI gateway.

QueueIt automates actions a user could perform through the normal web interface.

## 4. Core User Experience

1. User opens a supported AI chat.
2. User starts a QueueIt queue.
3. User adds prompts.
4. User can attach files/images to individual queue items.
5. The AI processes the current message.
6. QueueIt detects that the platform is genuinely ready.
7. QueueIt verifies that the composer is safe to use.
8. QueueIt delivers exactly one queued item.
9. QueueIt waits for that response to complete.
10. The cycle repeats.
11. QueueIt stops when the queue is empty, paused, stopped, or blocked by an unsafe condition.

### Critical invariant

> **QueueIt must never send item N+1 merely because a timer expired. It needs platform evidence that item N finished and the next delivery is safe.**

## 5. Queue Item

A queue item is a delivery unit containing:

- id
- conversation identity
- platform
- text
- attachments
- status
- timestamps
- attempt information
- delivery receipt

### Attachment model

An attachment is first-class queue data containing:

- id
- name
- MIME type
- size
- persistent binary data/reference
- creation time
- checksum when practical

Text/settings may use extension storage. Binary attachments should use an appropriate persistent binary store such as IndexedDB. Do not assume extension key/value storage is an unlimited file store.

## 6. Attachment Requirements

Attachments are a core requirement, not a later cosmetic feature.

QueueIt must support:

- adding an image/file to a queued prompt;
- editing queued prompt text without losing attachments;
- adding/removing attachments before delivery;
- reordering without losing attachments;
- pause/resume without losing attachments;
- recovery after refresh/restart where practical;
- visible attachment state;
- safe failure when an attachment cannot be delivered.

### Edit-and-attach requirement

When a queued prompt is edited, QueueIt preserves:

**edited text + existing attachments**

If a platform's native edit UI does not expose the required attachment capability, QueueIt must either:

1. restore/reapply the attachment using the adapter;
2. ask the user for an explicit attachment action; or
3. pause with a clear reason.

It must never silently send text-only, attach the wrong file, or claim success without evidence.

### Browser constraint

A browser extension cannot assume it can freely control native file-picker dialogs. Attachment delivery therefore requires a platform-specific mechanism and real browser testing.

Possible mechanisms include the platform file input, DOM File/DataTransfer injection where supported, drag/drop where supported, or a user-assisted fallback.

Dispatching a DOM event is not proof that the provider accepted the file. The adapter must verify the resulting platform state.

## 7. Reliability Laws

1. Never double-send.
2. Never send before completion is confirmed.
3. Never overwrite an active user draft.
4. Never silently retry an ambiguous submission.
5. Never report success without evidence.
6. Never lose an attachment silently.
7. Never advance after an unsafe failure.
8. Persist state around important side effects.
9. Recover after popup closure, refresh, and service-worker restart where possible.
10. Keep queues isolated by conversation.

## 8. Completion Detection

Completion is platform-specific and multi-signal.

A timer alone is not acceptable.

An adapter may combine:

- generation/stop control state;
- DOM mutation;
- assistant-message changes;
- composer state;
- send-button state;
- platform status indicators;
- stability windows.

The adapter should return structured evidence/confidence rather than only a boolean where practical.

## 9. Draft Protection

QueueIt distinguishes:

- QueueIt-owned draft;
- user-owned draft;
- platform composer state.

If the user begins typing while QueueIt is preparing a message, QueueIt must not overwrite the user's text.

The user's text always wins.

## 10. Delivery Receipts

Successful delivery needs evidence.

A receipt may contain:

- provider message identity when available;
- DOM message identity;
- conversation identity;
- normalized text hash;
- attachment metadata/checksum;
- timestamp;
- adapter-specific receipt data.

Clicking Send is not automatically equivalent to successful delivery.

## 11. Recovery

QueueIt should survive, where browser/platform APIs permit:

- popup closure;
- tab reload;
- extension service-worker restart;
- browser restart;
- temporary DOM changes;
- navigation inside a supported conversation.

QueueIt must never resume blindly after an ambiguous send.

> **If QueueIt cannot determine whether a message was sent, it stops rather than risking a duplicate.**

## 12. Conversation Isolation

Every queue belongs to a specific platform + conversation identity + relevant tab/session context.

A queue from one conversation must never accidentally send into another.

If conversation identity changes unexpectedly, automatic delivery pauses until identity is revalidated.

## 13. Architecture

Conceptually:

    Queue Engine
        |
        +-- Platform Adapter
              +-- ChatGPTAdapter
              +-- ClaudeAdapter
              +-- GeminiAdapter
              +-- GrokAdapter

### Queue Engine owns

- ordering;
- state transitions;
- persistence;
- pause/resume/stop;
- retry policy;
- delivery receipts;
- conversation isolation;
- orchestration.

### Platform adapters own

- host detection;
- conversation identity;
- composer discovery;
- composer state;
- send action;
- generation detection;
- completion detection;
- attachment preparation/delivery;
- delivery verification;
- platform recovery signals.

This separation is mandatory.

## 14. User Controls

Minimum controls:

- Add prompt
- Edit prompt
- Delete prompt
- Reorder prompt
- Attach/remove files
- Start
- Pause
- Resume
- Stop
- Retry when safe
- Skip when safe
- Clear completed items

The UI must explain why the queue is waiting or blocked.

Examples:

- Waiting for ChatGPT to finish.
- Waiting for your draft to be cleared.
- Attachment could not be verified.
- Conversation changed; queue paused.
- Message status is ambiguous; manual confirmation required.

## 15. Privacy

QueueIt should be local-first.

Prompts and attachments should remain in the browser unless the user explicitly enables a future feature that requires external processing.

Core queue functionality should not require a QueueIt cloud account.

QueueIt must not send prompt text, conversation content, or attachments to its own servers for basic operation.

Any future analytics must be clearly disclosed and privacy-preserving.

## 16. Permissions

Permissions are architecture.

Request only the minimum permissions required for:

- supported host access;
- queue persistence;
- attachment persistence;
- tab/conversation coordination;
- extension UI.

Every permission must have a documented reason.

## 17. Monetization Boundary

The intended business direction is a free core with paid higher-volume/advanced automation.

Potential free tier:

- core queue functionality;
- limited automated follow-up deliveries;
- core platform adapters.

Potential paid tier:

- longer queues;
- larger workflow runs;
- reusable workflows;
- variables;
- scheduling;
- advanced attachment workflows;
- multi-tab orchestration;
- advanced recovery/history.

Pricing is not finalized here.

Paid features must never bypass provider limits, subscriptions, authentication, CAPTCHAs, safety controls, or usage restrictions.

## 18. Compatibility Strategy

AI websites change frequently.

Therefore:

- selectors are isolated inside adapters;
- selectors do not leak through the application;
- adapter health is observable;
- platform fixtures cover important states;
- browser smoke tests cover every supported platform;
- uncertainty results in pause/block, not guessing.

A platform adapter can temporarily fail without corrupting the queue engine.

## 19. Testing Contract

### Unit tests

Cover:

- queue transitions;
- ordering;
- pause/resume/stop;
- retry rules;
- duplicate prevention;
- conversation isolation;
- attachment lifecycle;
- persistence/recovery.

### Adapter tests

Cover:

- composer discovery;
- generation detection;
- completion detection;
- send;
- delivery receipt;
- attachment preparation;
- attachment verification;
- conversation identity.

### Browser smoke tests

Each supported platform must eventually cover:

1. queue one text prompt;
2. wait for completion;
3. send the next prompt;
4. queue an attachment;
5. deliver text + attachment;
6. edit a queued item;
7. pause/resume;
8. refresh/recover;
9. detect unsafe/ambiguous conditions.

## 20. Definition of Done

A feature is not complete because the UI appears to work.

It is complete when:

- product behavior is defined;
- architecture boundaries are respected;
- state transitions are tested;
- failure behavior is defined;
- persistence/recovery is considered;
- user drafts are protected;
- attachments are preserved;
- delivery is verified;
- affected platform adapters are tested;
- TypeScript/build checks pass;
- browser smoke tests pass;
- documentation is updated.

## 21. V1 Non-Goals

Do not turn V1 into a general AI productivity suite.

Out of scope until the core queue is reliable:

- prompt generation;
- prompt optimization;
- model-comparison dashboards;
- cloud-synced queues;
- team collaboration;
- hosted AI API gateway;
- autonomous agents;
- CAPTCHA solving;
- provider-limit bypassing;
- private provider API scraping;
- unrelated productivity features.

## 22. Product Success Criteria

The first meaningful release must prove:

1. Users can queue multiple prompts without waiting.
2. QueueIt sends the next prompt only after the previous response is actually complete.
3. Users can attach an image/file to a queued prompt and the attachment reaches the correct AI message.
4. One queue engine supports ChatGPT, Claude, Gemini, and Grok through separate adapters.
5. When QueueIt is uncertain, it pauses safely instead of guessing.

### Primary product metric

**Trusted successful deliveries without duplicate, premature, lost, or corrupted messages.**

Feature count is not the primary success metric.

## 23. Research-Driven Product Direction

Current browser extensions already advertise cross-platform queues across combinations of ChatGPT, Claude, Gemini and Grok, and some already advertise attachment-aware queues and local-first operation. Therefore "queue prompts" alone is not enough differentiation.

The product direction is consequently:

**Reliability-first + attachment-aware + multi-platform + local-first.**

Official platform documentation also confirms that attachments are native parts of these products. ChatGPT supports image/file inputs and editing messages with image attachments; Claude supports image/file uploads; Gemini supports file and image uploads. These capabilities make attachment continuity a core interoperability problem rather than a cosmetic feature.

Competitive research sources include current Chrome Web Store queue products and open-source queue implementations. These should be tracked in docs/RESEARCH.md and rechecked before major product decisions.

## 24. Canonical Decision

> **QueueIt is a reliability-first, attachment-aware, multi-platform prompt queue for existing AI web interfaces.**

Every implementation decision after this document must reinforce that sentence.

If a feature does not improve reliable queued delivery, attachment continuity, platform coverage, user control, or recovery, it should not automatically become part of the core product.
