import { Effect, Terminal } from "effect";
import { tenantQuestion } from "@warmbuild/auth/login";
import { Output } from "@warmbuild/core/terminal/output";

export const askYesNo = (question: string) =>
  Effect.gen(function* () {
    const terminal = yield* Terminal.Terminal;
    yield* terminal.display(`${question} [Y/n] `);
    const answer = yield* terminal.readLine;
    return /^\s*(y|yes)?\s*$/i.test(answer);
  }).pipe(Effect.orElseSucceed(() => false));

export const askTenant = (tenants: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const terminal = yield* Terminal.Terminal;
    const { style } = yield* Output;
    yield* terminal.display(tenantQuestion(tenants, style));
    const answer = (yield* terminal.readLine).trim();
    const byNumber = tenants[Number(answer) - 1];
    return byNumber ?? tenants.find((tenant) => tenant === answer);
  }).pipe(Effect.orElseSucceed(() => undefined));
