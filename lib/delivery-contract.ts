export type TurnSnapshot = { identity: object; text: string };

export function normalizePrompt(value: string): string {
  return value.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

/** True only when the expected prompt appears in a user turn that is new or changed. */
export function hasMatchingNewUserTurn(expected: string, previous: readonly TurnSnapshot[], current: readonly TurnSnapshot[]): boolean {
  const normalizedExpected = normalizePrompt(expected);
  if (!normalizedExpected) return false;
  const previousByIdentity = new Map(previous.map(turn => [turn.identity, normalizePrompt(turn.text)]));
  return current.some(turn => {
    const text = normalizePrompt(turn.text);
    if (!text.includes(normalizedExpected)) return false;
    return !previousByIdentity.has(turn.identity) || previousByIdentity.get(turn.identity) !== text;
  });
}

export type DeliveryStage = 'preparing' | 'composer-verified' | 'submit-attempted' | 'acknowledged' | 'response-seen' | 'completed' | 'blocked' | 'uncertain';
const allowed: Record<DeliveryStage, readonly DeliveryStage[]> = {
  preparing: ['composer-verified', 'blocked'],
  'composer-verified': ['submit-attempted', 'blocked'],
  'submit-attempted': ['acknowledged', 'blocked', 'uncertain'],
  acknowledged: ['response-seen', 'uncertain'],
  'response-seen': ['completed', 'uncertain'],
  completed: [], blocked: [], uncertain: [],
};
export function isValidDeliveryTransition(from: DeliveryStage, to: DeliveryStage): boolean {
  return allowed[from].includes(to);
}

export function classifySubmitObservation(input: { clickDispatched: boolean; matchingUserTurn: boolean; composerEmpty: boolean }): 'not-attempted' | 'acknowledged' | 'ambiguous' | 'rejected' {
  if (!input.clickDispatched) return 'not-attempted';
  if (input.matchingUserTurn) return 'acknowledged';
  if (input.composerEmpty) return 'ambiguous';
  return 'rejected';
}


export type ReadinessSignals = {
  generationActive: boolean;
  busy: boolean;
  unansweredUserTurn: boolean;
  composerEmpty: boolean;
  assistantResponsePresent: boolean;
};

/** A quiet DOM is not enough: every positive safety signal must agree. */
export function canSubmitNextPrompt(signals: ReadinessSignals): boolean {
  return !signals.generationActive && !signals.busy && !signals.unansweredUserTurn
    && signals.composerEmpty && signals.assistantResponsePresent;
}


/** FIFO: never skip a blocked prompt to run a later item. */
export function firstUnfinishedIndex(statuses: readonly string[]): number {
  const index = statuses.findIndex(status => status !== 'completed');
  return index < 0 ? statuses.length : index;
}


/** Queue actions belong beside the composer only while a response is active and a draft exists. */
export function shouldShowQueueAction(generating: boolean, hasDraft: boolean): boolean {
  return generating && hasDraft;
}

/** Remove exactly the acknowledged item; leave every other pending item in FIFO order. */
export function acknowledgeQueueItem<T extends { id: string }>(items: readonly T[], id: string): { pending: T[]; acknowledged: T | null } {
  const index = items.findIndex(item => item.id === id);
  if (index < 0) return { pending: [...items], acknowledged: null };
  return { pending: items.filter(item => item.id !== id), acknowledged: items[index] ?? null };
}


/** A sent prompt must match the whole user turn, not an older substring match. */
export function isExactPromptMatch(expected: string, observed: string): boolean {
  const target = normalizePrompt(expected);
  return target.length > 0 && normalizePrompt(observed) === target;
}
