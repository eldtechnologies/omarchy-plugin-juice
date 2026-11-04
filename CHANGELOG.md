# Changelog

All notable changes to this plugin. The version is set in `manifest.json`;
the panel shows it from there.

## 0.2.0 — 2026-11-04

- Settings survive disable and enable. They are kept in
  `~/.local/state/com.eldtechnologies.juice/settings.json` and restored into
  the new bar entry. Removing the plugin while enabled, or `uninstall.sh`,
  deletes them.
- Battery saver (on by default): no turning border or shimmer on battery.
- Unfocused border: the gradient on unfocused windows at a chosen opacity
  (`inactiveBorder`; Max uses 30%, the other presets keep your theme's).
- Custom colours: a `custom` palette of 2 to 5 colours of your own.
- Plain apps: window classes that get a plain border and no glow.
- My looks: save the current look under a name, apply or delete it later.
- Colour swatches in the panel show the gradient in use.
- Notifications when Juice can't work (no Lua config, `hyprland.lua` not
  writable, Hyprland errors in `juice.lua`).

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
