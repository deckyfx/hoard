import { describe, expect, test } from "bun:test";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { makeTurns } from "./turns.ts";

const run = <A, E>(program: Effect.Effect<A, E>) =>
  Effect.runPromise(program.pipe(Effect.provide(TestClock.layer()), Effect.scoped));

describe("turns", () => {
  test("calls run one after the other, in the order made", () =>
    run(
      Effect.gen(function* () {
        const inTurn = yield* makeTurns;
        const answer = yield* Deferred.make<void>();
        const done: string[] = [];
        const call = (name: string, wait: Effect.Effect<void>) =>
          Effect.forkChild(
            inTurn(
              Effect.andThen(
                wait,
                Effect.sync(() => void done.push(name)),
              ),
            ),
            {
              startImmediately: true,
            },
          );
        const first = yield* call("first", Deferred.await(answer));
        const second = yield* call("second", Effect.void);
        const third = yield* call("third", Effect.void);
        expect(done).toEqual([]);
        yield* Deferred.succeed(answer, undefined);
        yield* Effect.forEach([first, second, third], Fiber.join);
        expect(done).toEqual(["first", "second", "third"]);
      }),
    ));

  test("a waiting call is still made when whoever asked for it is gone", () =>
    run(
      Effect.gen(function* () {
        const inTurn = yield* makeTurns;
        const answer = yield* Deferred.make<void>();
        let made = false;
        yield* Effect.forkChild(inTurn(Deferred.await(answer)), { startImmediately: true });
        const waiting = yield* Effect.forkChild(inTurn(Effect.sync(() => void (made = true))), {
          startImmediately: true,
        });
        waiting.interruptUnsafe();
        yield* Deferred.succeed(answer, undefined);
        yield* Fiber.await(waiting);
        expect(made).toBe(true);
      }),
    ));

  test("a call that gets no answer fails in time, and the next one goes", () =>
    run(
      Effect.gen(function* () {
        const inTurn = yield* makeTurns;
        const hung = yield* Effect.forkChild(Effect.flip(inTurn(Effect.never)), {
          startImmediately: true,
        });
        const next = yield* Effect.forkChild(inTurn(Effect.succeed("saved")), {
          startImmediately: true,
        });
        yield* TestClock.adjust("30 seconds");
        expect((yield* Fiber.join(hung)).reason).toContain("did not answer in time");
        expect(yield* Fiber.join(next)).toBe("saved");
      }),
    ));
});
