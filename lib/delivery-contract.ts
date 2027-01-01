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
