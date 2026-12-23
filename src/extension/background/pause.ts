/** Pure helpers for the popup's pause switch, kept apart from `chrome.*` so they can be tested. */

/**
 * Wraps `step` so calls run one at a time, in call order, each after the last
 * has settled. A step that reads the current state each time then leaves the
 * newest state in place, whatever order the events that called it arrived in.
 */
export const serialized = (step: () => Promise<void>): (() => Promise<void>) => {
  let chain: Promise<void> = Promise.resolve();
  return () => {
    chain = chain.then(step).catch(() => undefined);
    return chain;
  };
};

/**
 * Whether a right click may go on to the download window. Only a switch read
 * as on lets it: an unreadable switch (`null`) may hide a pause, so it stops.
 */
export const mayHandOff = (paused: boolean | null): boolean => paused === false;
