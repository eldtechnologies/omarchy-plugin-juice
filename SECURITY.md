# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through
[GitHub private vulnerability reporting](https://github.com/eldtechnologies/omarchy-plugin-juice/security/advisories/new),
not in a public issue.

Include the affected version or commit, what an attacker could do, and the
smallest reproduction you can.

We aim to acknowledge reports within a week. Fixes go to `main` and ship in
the next release.

## Supported versions

Only the latest release and `main` receive security fixes.

## Trust boundary

Omarchy plugins run as unsandboxed code inside the desktop shell, so review
the source before installing. In short, this plugin:

- makes no network connections, needs no account, and asks for no
  elevated privileges;
- writes only `~/.config/hypr/juice.lua` and two marked lines at the end of
  `~/.config/hypr/hyprland.lua`, plus `hyprland.lua.bak.juice.*` backups
  next to it (the newest five kept) and short-lived temp files: a
  `.juice.lua.tmp.*` beside `juice.lua` for each atomic write (one left by a
  killed write is cleared by a later write once it is a minute old) and
  `mktemp` files in `/tmp` while `hyprland.lua` is edited. It also keeps a
  copy of its settings in `~/.local/state/com.eldtechnologies.juice/settings.json`
  (folder mode 700, set on every save, and refused if the folder is a
  symlink; file 600, written the same atomic way), deleted when the plugin
  is removed while enabled or by `uninstall.sh` (never through a symlinked
  folder). Through the shell it also rewrites its own bar entry in
  `shell.json`: your changes in the panel, and after an enable or an
  upgrade to put the saved settings back (retried up to five times until
  the shell has taken it). It never touches
  `/usr/share/omarchy`, the theme's files, or the rest of your Hyprland
  config;
- generates Lua that Hyprland runs as configuration. Only clamped numbers,
  `rgba()` colours rebuilt from parsed hex values, names from a fixed
  list, and plain-app window classes restricted to `[A-Za-z0-9 ._+-]` (no
  quote, backslash or bracket can pass) ever reach it: no other setting,
  theme value or file content is copied into it as text. Saved look names
  are shown only as plain text in the panel. The saved settings file is
  validated the same way as shell.json when it is restored. The tests feed
  all of this hostile input to check it;
- sends Hyprland its shimmer steps, and each settings change (the same
  generated Lua as `juice.lua`, without window rules), over Hyprland's own
  local request socket (`$XDG_RUNTIME_DIR/hypr/…/.socket.sock`) as `/eval`,
  built the same way;
- runs `hyprctl`, `sh`, `jq`, `head` and `notify-send` with argument lists,
  never a shell command built from values;
- takes nothing into the shell whole. The shell process is shared with the
  bar and the lock screen, so every file the service reads (`colors.toml`,
  `juice.lua`, the saved settings, its own hook script) comes through
  `head -c` with a size limit, and a larger file is not parsed at all; what
  a child process prints is kept up to a limit or discarded; every child
  the service waits for has a deadline, after which it is stopped and then
  killed. The panel's text fields are read-only unless the panel is open
  and the field has the focus or the pointer over it, so a field nobody is
  using never reads the clipboard;
- reads its settings from the shell's bar configuration, its saved copy, the current
  theme's `colors.toml`, and (when the service stops, to tell a disable from
  a shell restart) `~/.config/omarchy/shell.json` with `jq`, and treats all
  of them as untrusted input.
