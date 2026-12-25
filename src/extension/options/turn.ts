import { Semaphore } from "effect";

/**
 * The page's cards share Chrome's grants: one change reads what is needed and
 * gives back the rest, so two at once could take away what the other just got.
 * A reset takes its turn as well, and so does saving rules, or it would bring them back.
 * Alone, a change starts at once, still on the click Chrome wants for its question.
 */
export const permissionTurn = Semaphore.makeUnsafe(1);
