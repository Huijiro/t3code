# TUI shortcuts over text fields, and keys through tmux: research notes

Ticket: [Find how TUI shortcuts win over text fields and survive tmux (#23)](https://github.com/Huijiro/t3code/issues/23), map [#10](https://github.com/Huijiro/t3code/issues/10), blocks [#24](https://github.com/Huijiro/t3code/issues/24).
Read against: tui 0.4.1 (`node_modules/.pnpm/tui@0.4.1/node_modules/tui/scriptc`, the TypeScript sources the package ships), vercel-labs/tui `main` on 2026-12-11, tmux `master` on 2026-12-11 (local tmux 3.8a), kitty, Ghostty, WezTerm and Alacritty sources and docs on the same date.
Design under test: Space is the leader outside the composer, Ctrl+Space is the leader inside it, Esc leaves the composer, Ctrl+P opens the palette, and there is a vim modal option.

## Summary

- **tui 0.4.1 already has a way to make app keys win: a trap part's `keysFirst`.** `route()` asks the innermost open trap's `keysFirst` before the focused part, and before Tab. `Dialog` uses it. A custom part made with the public `definePrimitive`, set to `trap: true` with a `keysFirst`, and wrapped around the whole view, sees every key before the composer. A scratch probe against `createTestApp` showed it taking Ctrl+K, Ctrl+W, Ctrl+P and Ctrl+Space (in legacy, kitty and tmux-xterm encodings) while a Textarea had the focus. The draft stayed unchanged, and an open `Dialog` still got first look at its own keys. This is not app-level API; it borrows the dialog mechanism. The cost: once a trap is open, `runApp({ keys })` never runs, so every app key has to move into that root part.
- **No upstream issue, PR or plan exists for app-key priority.** vercel-labs/tui has 8 issues in total and none about routing. `main` routes keys the same way 0.4.1 does. Recent PRs (`createFocusTrap` #131, `createDismiss` #130) add layer behaviors, not an app-level hook.
- **Recommendation: replace the stdin filter with a root `keysFirst` part now, and file an upstream issue asking for a supported app-level hook** (for example `runApp({ keysFirst })`). Don't wrap or fork Textarea. Details under [Q1](#q1-making-app-shortcuts-win-over-a-focused-field).
- **tui turns on kitty keyboard flag 1 itself** (`CSI > 1 u` on enter, `CSI < u` on leave), or flags 27 with `keyEvents`. **tmux ignores that request**: tmux has no handler for `CSI > … u`. Inside tmux the app always gets legacy bytes, unless it asks tmux for modifyOtherKeys (`CSI > 4 ; n m`) with `extended-keys` set to `on`. tui never sends that.
- **Every key in the design arrives in a form tui decodes, in every terminal checked and in tmux.** Ctrl+Space is NUL (legacy), `CSI 32;5u` (kitty) or `CSI 27;5;32~` (tmux xterm format), and tui maps all three to `ctrl+space`. Space is always a plain `0x20`. Ctrl+P is `0x10` or `CSI 112;5u`.
- **Esc is unambiguous only under the kitty protocol outside tmux** (`CSI 27 u`). Everywhere else it is a bare `0x1b`. tui holds it **25 ms** before delivering `escape`, and in tmux, tmux first holds it for `escape-time` (default **10 ms** since 3.5). `runApp` has no setting for the 25 ms. The trade-off: Esc followed by another key within that window becomes Alt+key. The probe shows Esc then `j` inside 25 ms arriving as Alt+J. At typing speed this is rare, but it matters for the vim option (Esc, then `j`/`k` quickly).
- **Real-world blockers sit outside the app:** a tmux `prefix C-Space` binding, tmux plugins (vim-tmux-navigator takes Ctrl+H/J/K/L, which is why the prototype moved to Ctrl+P), and OS input-source shortcuts on Ctrl+Space. No app-side encoding works around those. Ctrl+P should stay as a second binding for the palette.

## Q1: Making app shortcuts win over a focused field

### How tui 0.4.1 routes a key

`route()` in [`app/app.ts:819`](#sources), in order:

1. Replies, releases, lone modifiers and focus events are bookkeeping and stop here.
2. Mouse keys go to the part under the pointer.
3. **The innermost open trap's `keysFirst`**, if it has one (`app.ts:830`). If that returns true, the key is handled.
4. Tab / Shift+Tab move the focus, unless the focused part takes Tab.
5. **The focused part's `keys`** (`app.ts:878`). Textarea's field calls `api.edit(key)` (`components/textarea.ts:314`), which claims Ctrl+A/E/U/K/W/D, Alt+B/F/D, Ctrl+J, Enter and more (`behaviors/text-editing.ts:66-115`).
6. If any trap is open: the trap's own `keys` (for example, Escape closes a dialog), and then **nothing else** (`app.ts:894`, "Nothing behind an open dialog takes keys, the app's included").
7. Only with no trap open: `runApp({ keys })` (`app.ts:897`).

So `runApp({ keys })` only hears keys that no part took. `keysFirst` exists only on parts created with `trap: true` (`primitive/primitive.ts:248-251, 587-597`). `Dialog.Content` is one such part: its `keys` prop is wired to `keysFirst` (`components/dialog.ts:66`). `definePrimitive` is exported from the package root (`index.ts:131`), so an app can define its own trap part.

### Options

| Option | What it takes | For | Against |
| --- | --- | --- | --- |
| **A. Root `keysFirst` part** (recommended) | One `definePrimitive` with a `trap: true` part and a `keysFirst`, wrapped around the whole view. All app shortcuts move from `runApp({ keys })` into it, or into the part's `keys` for keys that should go to the focused field first. | Uses tui's own key reader, so it works for every encoding tui decodes (NUL, `CSI u`, `CSI 27;…~`, chunk splits, pastes). Mode-aware: the handler can check whether the composer is focused and decide whether Space or Esc is a shortcut. An open `Dialog` (the palette) becomes the innermost trap and gets first look at keys automatically. No changes to tui. | Uses the dialog mechanism for something it wasn't designed for, and the API is `@experimental`. `runApp({ keys })` never runs again. The root counts as an open trap, so Tab cycles only among parts inside it, which is all of them. The focus stack records the root once. Agent focus steps check `keysFirstAllowed(owner)` against the root part (`app.ts:839`), so a view driven by an agent has to allow that owner. Upstream could change trap semantics. |
| B. Keep the stdin filter (`GLOBAL_KEYS` in `prototype-layout.ts`) | Status quo. | Already works for the four keys it lists. Independent of tui internals. | It works on raw bytes, before tui's reader: a sequence split across two reads goes unmatched, and it does not know the xterm form (`CSI 27;5;112~`) or kitty forms with extra fields (`CSI 112;5:1u` under `keyEvents`). It strips matching bytes inside a bracketed paste too. It cannot see focus or mode, so it can't express "Space is the leader only outside the composer". Every new shortcut needs a hand-written regex per encoding. |
| C. Wrap or replace Textarea | A custom field part that filters keys, then calls Textarea's exported `api.edit(key)`. Or a fork of the component. | Shortcut priority stays local to the composer. | Textarea's field `keys` are fixed in its definition, with no prop hook (`textarea.ts:314`). Rebuilding the field means taking over drawing, cursor, scrolling and agent wiring for each field type (Input too), and following upstream changes. It is more code than A and solves less, because other focusable parts (Listbox, ScrollArea) would need the same treatment. |
| D. Upstream patch | An app-level hook, for example `runApp({ keysFirst })` consulted before the focused part, or a priority flag on `keys`. | Removes the dialog workaround. Small change in `route()`. | Depends on the maintainers; no issue or discussion exists yet. Still needs A or B until it ships. |

**Recommendation:** take **A** now and open **D** as an issue (with A as the motivating workaround). Drop **B** once A is in. Skip **C**.

A sketch of A. This is the probe's shape, not production code:

```ts
const Shell = definePrimitive({
  name: "shell",
  state: () => ({}),
  api: () => ({}),
  slots: (part, Root) => ({
    Root,
    Keys: part("keys", {
      trap: true,
      // Before the focused part. Return true to take the key.
      keysFirst: (key) => handleShortcut(key, { composerFocused: frame.focused === COMPOSER_FIELD_ID }),
      // After the focused part: what no field wanted (old runApp keys go here).
      keys: (key) => handleFallthrough(key),
    }),
  }),
})

function view(frame: Frame) {
  Shell.Root(frame, { id: "shell", agent: "hidden" }, (shell) =>
    Shell.Keys(shell, frame.rect, () => {
      /* the whole layout, including Dialogs */
    }),
  )
}
```

### Probe result

A throwaway script (scratchpad, not committed) imported `tui@0.4.1/dist` and drove `createTestApp`, with a Textarea holding the focus and a Dialog palette:

```
draft after shortcuts: "hello"            # ctrl+k, ctrl+w did not edit the draft
open after 10ms: true                     # lone Esc not yet delivered
open after 30ms: false                    # delivered after the 25 ms hold, closed the palette
esc then j in <25ms -> draft: "hello"     # became alt+j; the j was lost
kitty CSI 27u esc keeps draft: "hello"
log: shell:ctrl+k (\x0b), shell:ctrl+k (CSI 107;5u), shell:ctrl+space (\x00),
     shell:ctrl+space (CSI 32;5u), shell:ctrl+space (CSI 27;5;32~), shell:ctrl+w,
     shell:ctrl+p, palette:ctrl+k         # with the palette open, the Dialog's keys win
runApp keys calls: 0                      # confirms runApp({ keys }) is dead under a root trap
```

## Q2: How keys arrive

### What tui asks of the terminal and how it reads keys

- **Kitty flags:** on entering, tui writes `CSI ? 1049 h`, `CSI ? 2004 h`, `CSI > 1 u` (`terminal/terminal.ts:153`). That is the alternate screen, bracketed paste, and pushing kitty flag 1 ("disambiguate escape codes"). On leaving, it writes `CSI < u`. With `keyEvents`, it pushes flags 27 instead (1+2+8+16: events, all keys as escapes, associated text) plus focus reports (`terminal.ts:165`). A terminal without the protocol ignores the request.
- **Decoding** (`terminal/keys.ts`): NUL becomes `ctrl+space` (`keys.ts:185`). `CSI code ; mods u` is decoded per the kitty spec. `CSI 27 ; mods ; code ~` (xterm modifyOtherKeys and tmux's xterm format) is decoded too (`keys.ts:332`). `ESC` + printable becomes that key with `alt` (`keys.ts:549`); `ESC ESC` is Alt+Escape; `ESC` + a control byte is Ctrl+Alt+that key.
- **Lone Esc:** a read that ends in a bare `ESC` holds it for `escapeDelay` (**25 ms default**, `keys.ts:391, 539`). If the next read starts with `ESC`, the held one is delivered as `escape` at once. If the next read starts with anything else inside the window, the two join and become Alt+key. When the window passes, `flush()` delivers `escape`. Unfinished CSI/SS3/OSC/APC prefixes wait `sequenceDelay` (250 ms) and are then discarded. `runApp` builds its reader with `createKeyReader()` and no options (`terminal.ts:257`); only `createTestApp` accepts `keyDelays` (`app.ts:1341`). The 25 ms can't be tuned in a real app without patching tui.
- `key.alone` marks a key that was the only keystroke in its read, which tells a real keypress apart from a burst or an unbracketed paste. It is worth checking before a bare Space acts as the leader.

### Bytes per key

"kitty flag 1" means after the app pushed `CSI > 1 u`, which tui does. Modifier value in CSI forms: 1 + (shift 1, alt 2, ctrl 4).

| Key | Legacy (no protocol) | Kitty flag 1 | tmux, standard mode (`extended-keys off`, or `on` and app didn't ask) | tmux mode 1 (`extended-keys always`, or app sent `CSI > 4;1 m`) | tmux mode 2 (app sent `CSI > 4;2 m`, `extended-keys on`/`always`) |
| --- | --- | --- | --- | --- | --- |
| Space | `20` | `20` | `20` | `20` | `20` |
| Ctrl+Space | `00` | `CSI 32;5u` | `00` | `00` | `CSI 32;5u` (`csi-u`) / `CSI 27;5;32~` (`xterm`) |
| Esc | `1b` | `CSI 27u` | `1b` (after tmux's `escape-time`) | `1b` | `1b` |
| Alt+x | `1b 78` | `CSI 120;3u` | `1b 78` | `1b 78` | `CSI 120;3u` / `CSI 27;3;120~` |
| Ctrl+P | `10` | `CSI 112;5u` | `10` | `10` | `CSI 112;5u` / `CSI 27;5;112~` |

How each terminal fits that table:

- **kitty**: implements the protocol and honors `CSI > 1 u` by default. With flag 1, any modified text key and Esc go out as `CSI u`; plain text keys stay plain (`kitty/key_encoding.c`: legacy encoding is used only when neither `disambiguate` nor `report_text` is set). Legacy Ctrl+Space is NUL (spec, "Legacy text keys").
- **Ghostty**: implements the protocol by default (`src/input/key_encode.zig` has kitty paths and tests for `disambiguate`). Legacy Ctrl+Space → `0` (the ctrl-map entry for `' '`, copied from kitty). Alt sends an ESC prefix while DEC mode 1036 is set, which is the default (`src/terminal/modes.zig`: `alt_esc_prefix`, 1036, default true). On macOS this also depends on `macos-option-as-alt`; otherwise Option types a composed character.
- **WezTerm**: legacy unless `enable_kitty_keyboard = true` is set in the user's config (default `false`, docs `config/lua/config/enable_kitty_keyboard.md`). So for most WezTerm users tui gets the legacy column. `enable_csi_u_key_encoding` (fixterms) also defaults to false, and WezTerm discourages it.
- **Alacritty**: kitty keyboard protocol support since 0.13.0 (CHANGELOG "Support for kitty's keyboard protocol"), honored when the app pushes flags. Later releases fixed details of disambiguate mode (0.15–0.16).
- **tmux** (any terminal outside it):
  - tmux has **no kitty keyboard protocol**. `input.c` only reads `CSI > … m` / `CSI > … n` (modifyOtherKeys set/reset) and has no case for `u` with a `>` intermediate, so tui's `CSI > 1 u` is dropped silently.
  - `extended-keys` (default `off`): with `on`, a pane must *request* mode 1 or 2 through modifyOtherKeys. With `always`, mode 1 is forced (man page `extended-keys`; `input.c` `INPUT_CSI_MODSET`). tui never sends `CSI > 4 ; n m`, so with `on` (this machine's setting) tui runs in standard mode, and with `always` it runs in mode 1.
  - Mode 1 keeps vt10x bytes for Meta-only keys and for Ctrl with `' '`, `@`–`~`, `2`–`8`, `/`, `^` (`input-keys.c` `input_key_mode1`). So Ctrl+Space, Ctrl+letter and Alt+letter look exactly like legacy even with `always`. Only keys with no legacy form (Ctrl+Shift+letter, Ctrl+Enter and so on) become extended.
  - `extended-keys-format` picks `CSI key;mod u` (`csi-u`) or `CSI 27;mod;key ~` (`xterm`). The default is `xterm` (`options-table.c` `default_num = 1` of `{"csi-u","xterm"}`). tui reads both.
  - A bare Esc is always written as `1b` (`input_key` "trivial case"). tmux decides Esc vs Meta on its own input side with `escape-time`, default 10 ms since 3.5 (CHANGES "Reduce default escape-time to 10 milliseconds"), and requests mode 2 from the outer terminal when the `extkeys` terminal feature is present (3.5 CHANGES, man page).
  - **So inside tmux, kitty-level disambiguation never reaches tui, whatever the outer terminal.**

### What this means for the design

- **Space (leader outside the composer):** safe everywhere. It is `0x20` in every mode, and the root `keysFirst` can take it only when the composer is not focused. Check `key.alone` so a burst or unbracketed paste of spaces doesn't trigger it.
- **Ctrl+Space (leader inside the composer):** reaches tui in every terminal and tmux mode above, as NUL or a CSI form that tui folds into `ctrl+space`. It is lost only to bindings outside the app: tmux `prefix C-Space` (a common config), or an OS input-source switch on Ctrl+Space. That last one is not verified here.
- **Esc (leave the composer):**
  - Outside tmux with the kitty protocol (kitty, Ghostty, Alacritty; WezTerm only when configured), it is `CSI 27u`: no delay, no ambiguity.
  - Everywhere else it costs tui's 25 ms hold, plus tmux's 10 ms in tmux. About 35 ms in total, below what people notice for a mode switch.
  - The real risk is Esc followed by a key within the window becoming Alt+key, which the vim option makes likely (Esc then `j` or `:`). Options: treat Alt+key as "Esc, then key" while the composer is focused in vim mode (vim itself does this with `esckeys`); ask upstream to expose `escapeDelay` in `runApp`. Do **not** lower tmux's `escape-time` on users' behalf.
- **Ctrl+P (palette):** `0x10` or `CSI 112;5u`. Safe in tmux. Keep it as the fallback for anything vim-tmux-navigator or similar plugins take.
- **Alt+key shortcuts:** they arrive as `ESC`+key outside kitty mode, so they are subject to the same timing, and on macOS they depend on option-as-alt settings in Ghostty, kitty and Alacritty. Avoid Alt as the only way to reach an action.

## Sources

tui 0.4.1 (paths relative to `node_modules/.pnpm/tui@0.4.1/node_modules/tui/scriptc/`):

- `app/app.ts:819-905` (`route`), `:986` (`runApp`), `:1341, 1350` (`keyDelays`, test app only)
- `primitive/primitive.ts:248-251, 587-597` (`keysFirst` on trap parts); `index.ts:131` (`definePrimitive` export)
- `components/dialog.ts:66`; `components/textarea.ts:314`; `behaviors/text-editing.ts:66-115`
- `terminal/terminal.ts:153-165` (enter/leave sequences), `:257` (reader without options)
- `terminal/keys.ts:185, 332, 390-391, 539, 549, 624`

Upstream tui:

- Repo and release v0.4.1 (2026-12-08): https://github.com/vercel-labs/tui
- Issues (8 total, none on key priority): https://github.com/vercel-labs/tui/issues?q=is%3Aissue
- PRs #131 `createFocusTrap`, #130 `createDismiss`, #126 escaped Escape/arrow as Alt, #125 modifyOtherKeys: https://github.com/vercel-labs/tui/pulls?q=is%3Apr
- `main` `packages/tui/src/app/app.ts` (same routing as 0.4.1) and `packages/tui/src/terminal/terminal.ts` (same `CSI > 1 u`)

tmux (`master`, https://github.com/tmux/tmux):

- `tmux.1`: `escape-time`, `extended-keys`, `extended-keys-format`, `terminal-features` `extkeys`
- `CHANGES`: 3.4→3.5 "Revamp extended keys support…", "Reduce default escape-time to 10 milliseconds"; 3.1c→3.2 extended keys introduced
- `input.c`: `INPUT_CSI_MODSET` / `INPUT_CSI_MODOFF`, CSI intermediate dispatch (no `>`+`u` case)
- `input-keys.c`: `input_key`, `input_key_mode1`, `input_key_vt10x`, `input_key_extended`
- `options-table.c`: `escape-time` default 10, `extended-keys` default `off`, `extended-keys-format` default `xterm`

Terminals:

- kitty keyboard protocol spec: https://sw.kovidgoyal.net/kitty/keyboard-protocol/ (source `docs/keyboard-protocol.rst`: "Disambiguate escape codes", "Legacy text keys", push/pop `CSI > flags u` / `CSI < u`)
- kitty `kitty/key_encoding.c` (legacy vs disambiguated text keys)
- Ghostty `src/input/key_encode.zig` (`legacyAltPrefix`, ctrl map `' ' => 0`, kitty tests), `src/terminal/modes.zig` (`alt_esc_prefix` 1036 default true)
- WezTerm `docs/config/lua/config/enable_kitty_keyboard.md` (default false), `enable_csi_u_key_encoding.md`, `docs/config/key-encoding.md`
- Alacritty `CHANGELOG.md` 0.13.0 "Support for kitty's keyboard protocol", and 0.15–0.16 fixes
