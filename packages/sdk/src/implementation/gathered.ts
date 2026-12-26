import { within } from "@executor-js/utils/within";
import { Effect, Semaphore } from "effect";

interface Round<A, B> {
  readonly items: Array<A>;
  answers: ReadonlyArray<B> | undefined;
}

export const gathered = <A, B, E, R>(
  answer: (items: ReadonlyArray<A>) => Effect.Effect<ReadonlyArray<B>, E, R>,
  triesMillis: ReadonlyArray<number>,
) =>
  Effect.map(Semaphore.make(1), (turn) => {
    let open: Round<A, B> | undefined;
    let together = true;
    const alone = (item: A) => Effect.map(answer([item]), (answers) => answers[0] as B);
    return (item: A) =>
      Effect.suspend(() => {
        if (!together) return alone(item);
        const round = (open ??= { items: [], answers: undefined });
        const index = round.items.push(item) - 1;
        const answered = Effect.gen(function* () {
          if (open === round) open = undefined;
          if (round.answers === undefined && together) {
            round.answers = yield* within(answer(round.items), triesMillis);
            together = round.answers !== undefined;
          }
          return round.answers;
        });
        return Effect.flatMap(
          turn.withPermits(1)(Effect.andThen(Effect.yieldNow, answered)),
          (answers) => (answers === undefined ? alone(item) : Effect.succeed(answers[index] as B)),
        );
      });
  });
