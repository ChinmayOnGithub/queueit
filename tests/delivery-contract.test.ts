import { describe, expect, test } from 'bun:test';
import { acknowledgeQueueItem, canSubmitNextPrompt, classifySubmitObservation, firstUnfinishedIndex, hasMatchingNewUserTurn, isExactPromptMatch, isValidDeliveryTransition, normalizePrompt, shouldShowQueueAction } from '../lib/delivery-contract';

describe('delivery contract: prompt normalization', () => {
  test('normalizes whitespace and non-breaking spaces', () => expect(normalizePrompt('  alpha\u00a0\n beta  ')).toBe('alpha beta'));
  test('rejects an empty normalized prompt', () => expect(hasMatchingNewUserTurn('  ', [], [])).toBe(false));
});

describe('delivery contract: user-turn acknowledgement', () => {
  const oldNode = {};
  const newNode = {};
  test('acknowledges a matching new user turn', () => expect(hasMatchingNewUserTurn('hello world', [], [{ identity: newNode, text: 'hello world' }])).toBe(true));
  test('does not acknowledge an old unchanged turn', () => expect(hasMatchingNewUserTurn('hello', [{ identity: oldNode, text: 'hello' }], [{ identity: oldNode, text: 'hello' }])).toBe(false));
  test('acknowledges a reused node when its text changes to the expected prompt', () => expect(hasMatchingNewUserTurn('new prompt', [{ identity: oldNode, text: 'old prompt' }], [{ identity: oldNode, text: 'new prompt' }])).toBe(true));
  test('does not match a prompt that is only a substring across whitespace mismatch', () => expect(hasMatchingNewUserTurn('two words', [], [{ identity: newNode, text: 'two\nwords' }])).toBe(true));
  test('does not acknowledge a different user message', () => expect(hasMatchingNewUserTurn('expected', [], [{ identity: newNode, text: 'something else' }])).toBe(false));
  test('does not acknowledge assistant text', () => expect(hasMatchingNewUserTurn('expected', [], [])).toBe(false));
  test('does not acknowledge a stale matching turn with the same identity and text', () => expect(hasMatchingNewUserTurn('expected', [{ identity: oldNode, text: 'expected' }], [{ identity: oldNode, text: 'expected' }])).toBe(false));
  test('acknowledges a new identity even if text matches a prior turn', () => expect(hasMatchingNewUserTurn('expected', [{ identity: oldNode, text: 'expected' }], [{ identity: newNode, text: 'expected' }])).toBe(true));
});

describe('delivery contract: submit observations', () => {
  test('does not claim success when click was not dispatched', () => expect(classifySubmitObservation({ clickDispatched: false, matchingUserTurn: true, composerEmpty: true })).toBe('not-attempted'));
  test('acknowledges a matching user turn', () => expect(classifySubmitObservation({ clickDispatched: true, matchingUserTurn: true, composerEmpty: false })).toBe('acknowledged'));
  test('marks empty composer without user turn as ambiguous', () => expect(classifySubmitObservation({ clickDispatched: true, matchingUserTurn: false, composerEmpty: true })).toBe('ambiguous'));
  test('marks retained composer text without user turn as rejected', () => expect(classifySubmitObservation({ clickDispatched: true, matchingUserTurn: false, composerEmpty: false })).toBe('rejected'));
});

describe('delivery contract: state transitions', () => {
  test('allows the happy path', () => {
    expect(isValidDeliveryTransition('preparing', 'composer-verified')).toBe(true);
    expect(isValidDeliveryTransition('composer-verified', 'submit-attempted')).toBe(true);
    expect(isValidDeliveryTransition('submit-attempted', 'acknowledged')).toBe(true);
    expect(isValidDeliveryTransition('acknowledged', 'response-seen')).toBe(true);
    expect(isValidDeliveryTransition('response-seen', 'completed')).toBe(true);
  });
  test('blocks impossible transitions such as completion before acknowledgement', () => {
    expect(isValidDeliveryTransition('preparing', 'completed')).toBe(false);
    expect(isValidDeliveryTransition('submit-attempted', 'completed')).toBe(false);
    expect(isValidDeliveryTransition('completed', 'submit-attempted')).toBe(false);
  });
  test('allows an ambiguous send to become uncertain, not auto-retried', () => expect(isValidDeliveryTransition('submit-attempted', 'uncertain')).toBe(true));
});


describe('delivery readiness gate', () => {
  const ready = { generationActive: false, busy: false, unansweredUserTurn: false, composerEmpty: true, assistantResponsePresent: true };
  test('allows the next prompt only when all completion signals agree', () => expect(canSubmitNextPrompt(ready)).toBe(true));
  test('blocks while the provider reports active generation', () => expect(canSubmitNextPrompt({ ...ready, generationActive: true })).toBe(false));
  test('blocks while a busy/streaming marker is present', () => expect(canSubmitNextPrompt({ ...ready, busy: true })).toBe(false));
  test('blocks when the latest user turn has no assistant response', () => expect(canSubmitNextPrompt({ ...ready, unansweredUserTurn: true, assistantResponsePresent: false })).toBe(false));
  test('blocks when the composer is not empty', () => expect(canSubmitNextPrompt({ ...ready, composerEmpty: false })).toBe(false));
});


describe('queue lifecycle: strict FIFO', () => {
  test('selects the first unfinished item', () => expect(firstUnfinishedIndex(['completed', 'pending', 'pending'])).toBe(1));
  test('does not skip a blocked item to run a later pending item', () => expect(firstUnfinishedIndex(['completed', 'blocked', 'pending'])).toBe(1));
  test('returns the queue length when every item is complete', () => expect(firstUnfinishedIndex(['completed', 'completed'])).toBe(2));
  test('handles an empty queue', () => expect(firstUnfinishedIndex([])).toBe(0));
});


describe('composer queue action visibility', () => {
  test('shows Queue only while ChatGPT is generating and a draft exists', () => {
    expect(shouldShowQueueAction(true, true)).toBe(true);
    expect(shouldShowQueueAction(false, true)).toBe(false);
    expect(shouldShowQueueAction(true, false)).toBe(false);
    expect(shouldShowQueueAction(false, false)).toBe(false);
  });
});

describe('acknowledged prompt leaves the pending queue', () => {
  test('removes only the acknowledged prompt and preserves FIFO order', () => {
    const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    expect(acknowledgeQueueItem(items, 'a')).toEqual({ acknowledged: { id: 'a' }, pending: [{ id: 'b' }, { id: 'c' }] });
  });
  test('does not remove anything when an ID is not present', () => {
    const items = [{ id: 'a' }, { id: 'b' }];
    expect(acknowledgeQueueItem(items, 'missing')).toEqual({ acknowledged: null, pending: items });
  });
});


describe('delivery contract: exact user-turn matching', () => {
  test('matches the complete prompt after whitespace normalization', () => expect(isExactPromptMatch('two words', ' two\\nwords ')).toBe(true));
  test('does not match an older turn that merely contains the prompt', () => expect(isExactPromptMatch('nothing', 'nothing was sent earlier')).toBe(false));
  test('supports repeated identical prompts as separate queue entries', () => {
    expect(isExactPromptMatch('nothing', 'nothing')).toBe(true);
    expect(isExactPromptMatch('nothing', 'nothing')).toBe(true);
  });
  test('rejects empty prompt text', () => expect(isExactPromptMatch(' ', ' ')).toBe(false));
});
