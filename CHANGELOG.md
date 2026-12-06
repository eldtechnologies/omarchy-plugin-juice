# Changelog

All notable changes to this plugin. The version is set in `manifest.json`;
the panel shows it from there.

## 0.2.0 — 2026-12-06

- Settings survive disable and enable. They are kept in
  `~/.local/state/com.eldtechnologies.juice/settings.json` and restored into
  the new bar entry. Removing the plugin while enabled, or `uninstall.sh`,
  deletes them.
- Battery saver (on by default): no turning border or shimmer on battery.
- Unfocused border: the gradient on unfocused windows at a chosen opacity
  (`inactiveBorder`; Max uses 30%, the other presets keep your theme's).
- Custom colours: a `custom` palette of 2 to 5 colours of your own.
- Prism: a palette that turns your theme's accent 120 and 240 degrees round
  the colour wheel, so single-hue themes get colour too.
- Plain apps: window classes that get a plain border and no glow.
- My looks: save the current look under a name, apply or delete it later.
- Changes in the panel show at once (sent to Hyprland directly) and are
  saved to `juice.lua` once you pause, so a change no longer stalls the
  screen with two Hyprland reloads; a burst of changes costs one. The panel
  says "saving…" and "saved".
- Each colour choice in the panel shows its colours in your theme, and the
  panel says when the theme makes the palettes look alike. Choosing Custom
  starts from the colours in use; custom colours apply as you type.
- Notifications when Juice can't work (no Lua config, `hyprland.lua` not
  writable, Hyprland errors in `juice.lua`).
- Hardening, in line with the Omarchy plugin marketplace's reviews: every
  file the service reads goes through a size limit before the shell takes
  it in, output from the tools it runs is capped or discarded, each of them
  has a deadline, and the panel's text fields are read-only unless in use.
  Details in `SECURITY.md`.
- Omarchy 4.5 and 4.6: the panel uses `Commons.Color` (Qt 6.12 has a
  `Color` type of its own that hides the bare name).
- CI actions are pinned to commits and kept current by Dependabot.

Upgrading from 0.1.0:

- Your settings are kept. The first start marks Juice's bar entry with
  `settingsVersion` and rewrites it once in clean form (values clamped,
  overrides equal to the preset's dropped).
- On battery, the battery saver pauses turning and shimmer until you plug
  in. Turn it off in the panel to keep them.
- The Max preset now also shows the gradient on unfocused borders, at 30%.
  Set Unfocused border to 0 to keep your theme's.
- A boolean stored as text (`"true"`, from `omarchy bar set` without
  `--json`) was always ignored, and still is; it is now dropped from the
  entry instead of being kept.

## 0.1.0 — 2026-10-11

First release.

- A gradient border in your theme's colours that turns around the focused
  window, with a glow in the same colours that turns with it.
- Shimmer: the border and glow colours slowly flow along the border. Pauses
  when nothing is focused, in fullscreen, and when you are idle.
- Rounded corners, window open and close motion, workspace switch motion,
  and dimming of unfocused windows.
- Presets Subtle, Juicy and Max, with every setting adjustable on top.
- Palettes Aurora, Sunset, Ocean and Mono, resolved from the theme the way
  Omarchy resolves it; a theme switch updates Juice.
- A sparkle in the bar opens the settings panel; the icon can be hidden,
  and the panel still opens with `omarchy-shell shell toggle`.
- Pure Hyprland configuration: one generated `~/.config/hypr/juice.lua` and
  a two-line hook in `hyprland.lua` (backed up first). Disabling or removing
  the plugin takes both out again.
