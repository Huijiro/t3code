import { assert, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";

import { ResolvedKeybindingChordRule, ResolvedKeybindingsConfig } from "./keybindings.ts";

const decode = <S extends Schema.Top>(
  schema: S,
  input: unknown,
): Effect.Effect<Schema.Schema.Type<S>, Schema.SchemaError, never> =>
  Schema.decodeUnknownEffect(schema as never)(input) as Effect.Effect<
    Schema.Schema.Type<S>,
    Schema.SchemaError,
    never
  >;

const isChordRule = Schema.is(ResolvedKeybindingChordRule);

const shortcut = {
  key: "p",
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  modKey: true,
};

it.effect("drops resolved rules with commands this build does not know", () =>
  Effect.gen(function* () {
    const parsed = yield* decode(ResolvedKeybindingsConfig, [
      { command: "terminal.toggle", shortcut },
      { command: "someFuture.toggle", shortcut },
      { command: "filePicker.toggle", shortcut },
    ]);
    assert.deepEqual(
      parsed.map((rule) => rule.command),
      ["terminal.toggle", "filePicker.toggle"],
    );
  }),
);

it.effect("decodes sequence rules, which clients that only know chords drop", () =>
  Effect.gen(function* () {
    const rules = [
      { command: "leader", shortcut: { ...shortcut, key: " ", modKey: false, ctrlKey: true } },
      { command: "filePicker.toggle", sequence: ["leader", { ...shortcut, modKey: false }] },
      { command: "terminal.toggle", shortcut },
    ];
    const parsed = yield* decode(ResolvedKeybindingsConfig, rules);
    assert.deepEqual(
      parsed.map((rule) => ("sequence" in rule ? rule.sequence.length : rule.command)),
      ["leader", 2, "terminal.toggle"],
    );
    // A client from before sequences decodes rules as chords only, so it skips the sequence.
    const legacy = rules.filter(isChordRule);
    assert.deepEqual(
      legacy.map((rule) => rule.command),
      ["leader", "terminal.toggle"],
    );
  }),
);
