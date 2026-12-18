# Terminal app (`t3 tui`)

`t3 tui` opens T3 Code in your terminal: the same threads, projects, and servers as the desktop and web apps, driven from the keyboard. It is experimental.

## Start

Run `t3 tui`. With a T3 Code server running on this machine (the desktop app or `t3 serve`), it connects to it. With none running, it starts its own, as the desktop app does, and restarts it if it crashes. That server stops when you quit the terminal app, and so does any agent still working on it. To keep agents running after you quit, start `t3 serve` yourself first. If you open the desktop app while that server is running, it asks you to stop the server first.

To use a server on another machine, run `t3 pair` there and start the terminal app with `t3 tui --pair <url>`, or paste the URL when it asks for one.

Threads you start while the server is away are kept and sent once it is back. A thread the server refuses stays in the sidebar so you can edit, retry, or discard it.

## Find your way around

- **Ctrl+Space** is the leader key: press it, then the letter shown at the bottom of the screen (for example `m` for the model, `r` for the permission mode, `c` for a new thread). Outside the message box, **Space** works too.
- **Ctrl+P** opens the command palette, which lists every action, including **Settings…**.
- **Tab** moves between the sidebar, the transcript, and the message box. **Esc** steps back out.
- **Ctrl+H/J/K/L** move to the pane on the left, below, above, or on the right from anywhere, the message box included. In Tiles they carry on into the next tile. Ctrl+H and Ctrl+J need a terminal that tells them apart from Backspace and Enter: kitty, Ghostty, foot, WezTerm, or tmux with `extended-keys` on.
- In the sidebar, `j`/`k` move between threads. In the transcript, `j`/`k` (or **↓**/**↑**) scroll a line and `J`/`K` (or **Shift+↓**/**Shift+↑**) jump between entries. In both, `Enter` opens or expands, and `i` goes to the message box.
- In the sidebar, `s` settles a thread, `a` archives it (**Leader u** brings it back), and `o` opens its menu.
- In the transcript, `o` opens an entry in full, `y` copies it, `c` copies one of its code blocks, and **Ctrl+D**/**Ctrl+U** scroll half a page. PNG and JPEG images you attach, the agent looks at, or the agent puts in its reply (web links too) show in the transcript: sharp in terminals with the kitty graphics protocol, such as kitty and Ghostty (inside tmux too, with `allow-passthrough on`), and in coarser blocks elsewhere. Previews, MCP apps, and other images can't be drawn in a terminal, so `o` on one opens the thread in T3 Code (over SSH it copies the web link instead).
- **Leader .** (or `o` or a right-click on a thread in the sidebar, or **Thread actions…** in the palette) opens the thread's menu: rename, regenerate the title, pin, settle, snooze, mark unread, group, copy its ID, branch, or path, archive, and delete. In the sidebar it acts on every thread marked with `x`.
- **Alt+↑**/**Alt+↓** move the highlighted thread up or down in **Pinned** and **Active**. Moving it onto a group adds it to the group; moving it past the group's first or last thread takes it out.
- In the message box, `@` lists files in the thread's folder to mention, `/` lists the agent's commands and skills (and `/model`), and `$` lists its skills. **↑**/**↓** choose, **Tab** or **Enter** inserts, and **Esc** hides the list.
- `/btw` followed by a question (or `/side`) asks it in a side chat: a new thread that knows the conversation so far, so the thread you're in stays on track. It opens beside the thread, as on desktop: `i` there writes to it, **Esc** steps back out, and `q` closes it. **Leader b** (or **Side chats…** in the palette) lists the thread's side chats to open again.
- **Leader f** (or **Attach an image…** in the palette) attaches a PNG, JPEG, GIF or WebP image from this computer: type or paste its path. Dropping an image file onto the terminal, which pastes its path, attaches it too. Attached images are listed on the message box's edge; open **Leader f** again to remove one.

## New threads

The terminal app opens on its home screen, a message box for a new thread in the project you started `t3 tui` from. **Leader c** brings it back from any thread. Type the first message and press **Enter**, or **Leader Enter** to send it and open another with the same settings.

**Leader o** sets where the thread runs: its project, this checkout or a new worktree, the worktree's base branch, and whether the worktree starts from the remote's latest commit. The model, permission mode, and plan mode are there too.

**New thread from pull request…** in the palette lists the project's open pull requests; you can also type a PR number or URL. The thread runs in its own worktree on the pull request's branch.

## Changes

**Leader d** opens the open thread's changes beside it, with the branch, how far it is ahead of or behind its upstream, and its pull request. `<` and `>` switch between three views:

- **Uncommitted**: each file changed in the thread's folder and not yet committed.
- **Branch**: everything on the branch since it left its base, the pull request's base branch or the repository's default.
- **Turns**: what each turn changed, newest first. **Enter** on a turn lists its files; **All turns** shows the whole thread's changes at once.

`j`/`k` pick a row and **Enter** opens its diff full screen. **q** closes the panel; it otherwise stays open as you move between threads. It shows the folder the thread runs in, its worktree or the project folder, and needs a window at least about 130 columns wide. In Tiles it zooms the thread to make room.

**r** on a turn goes back to before it, after asking whether to put the files back too or only the conversation. Every turn after it is removed as well, and there is no undo. If the message box is empty, the turn's message comes back to it so you can edit and send it again.

**c** in the panel, or **Commit, push or pull request…** in the palette, lists what you can do with the thread's branch: commit, push, create or copy the link to its pull request, and pull when it's behind. The action that fits the branch comes first. A commit asks for a message; pick **Write one for me** to have one written from the changes. On the default branch it asks before pushing, and can move the work to a new branch first.

When a subagent is open too, the two share the pane as tabs: **[** and **]** switch between them.

## Layouts

Choose one in **Settings…** or with **Layout…** in the palette:

- **Default**: the sidebar beside one thread.
- **Focus**: one thread with tabs across the top. **Alt+1**–**9** switch tabs.
- **Tiles**: up to four threads side by side, for terminals at least 100 columns wide. **Alt+arrows** or **Alt+h/j/k/l** move between tiles, **Alt+z** zooms one, and **Alt+x** closes one (**Reopen closed tiles** in the palette brings them back). With Vim mode on, the same keys work without Alt outside the message box, and `1`–`4` jump to a tile; **↑**/**↓** then move through the transcript.

## Settings

**Settings…** in the palette changes the layout, Nerd Font icons or plain characters, mouse support (from the next launch), desktop notifications, **Vim mode**, and the **Language**. By default the terminal app follows your terminal's language (`LC_ALL`, `LC_MESSAGES`, `LANGUAGE`, or `LANG`).

With Vim mode on, **Esc** in the message box switches to normal mode: `h`/`j`/`k`/`l`, `w`, `b`, `0`, and `$` move; `x`, `dd`, `dw`, `cw`, `D`, and `C` delete; `i`, `a`, `I`, `A`, and `o` go back to typing. **Space** starts the leader in normal mode, and **Esc** again leaves the message box.

## Keybindings

The terminal app reads the server's `keybindings.json` (see [Keybindings](./keybindings.md)). Only rules whose `when` mentions `tui` apply, so web and desktop shortcuts never change it. For example, to start a new thread with **Ctrl+N**:

```json
{ "key": "ctrl+n", "command": "chat.new", "when": "tui" }
```

Transcript and tile keys can be rebound too: their commands start with `tui.entry.`, `tui.transcript.`, `tui.tile.`, and `tui.thread.` (for example `tui.entry.next`), and `when` can use `transcriptFocus`, `sidebarFocus`, `tiles`, and `vim`.

**Edit keybindings** in the palette opens the file in `$VISUAL` or `$EDITOR` when the server runs on this machine; saved changes apply right away.

## Notifications and tmux

When the terminal is in the background, the app sends a desktop notification when a thread needs you or finishes. This needs a terminal that supports them, such as kitty, foot, WezTerm, Ghostty, or iTerm2.

Inside tmux, add this to `tmux.conf` so notifications, focus changes, and Ctrl+H/J reach the app:

```
set -g focus-events on
set -g allow-passthrough on
set -g extended-keys on
set -g extended-keys-format csi-u
```

If you use vim-tmux-navigator, its Ctrl+H/J/K/L switch tmux panes before the app sees them. Add the app's process name, `t3-tui`, to its pattern:

```
set -g @vim_navigator_pattern '(\S+/)?g?\.?(view|l?n?vim?x?|fzf|t3-tui)(diff)?(-wrapped)?'
```
