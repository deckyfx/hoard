import { expect, test } from "bun:test";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { makeTurns } from "../shared/turns.ts";
import { job } from "../testing.ts";
import { moveAndTell } from "./commands.ts";

test("a slow move that went through is told as done, though the list can't be read after it", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const inTurn = yield* makeTurns;
      // Just inside the turn's 30 seconds; the read that follows goes past them.
      const move = inTurn(Effect.delay(Effect.succeed(job({ id: "a" })), "29 seconds"));
      const moving = yield* Effect.forkChild(
        moveAndTell(move, Effect.never, { id: "a", name: "a.iso" }),
        { startImmediately: true },
      );
      yield* TestClock.adjust("29 seconds");
      yield* TestClock.adjust("3 seconds");
      expect(yield* Fiber.join(moving)).toBe("Moved a.iso in the queue.");
    }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
  ));
