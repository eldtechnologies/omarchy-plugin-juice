// Pure functions behind the juice service: parse the theme palette, resolve
// settings against presets, and generate ~/.config/hypr/juice.lua.
//
// Nothing a user or theme supplies is copied into the Lua as free text. The
// output holds only clamped numbers, rgba() strings rebuilt from parsed hex,
// values picked from the fixed tables below, and plain-app window classes
// that pass APP_CLASS_RE. Keep it that way.
//
// Plain JS (no .pragma) so node can require it for the tests.

var PLUGIN_ID = "com.eldtechnologies.juice"

// Gradient stops by palette key. Each stop is a list of colors.toml keys
// tried in order; "accent" is the last resort for every stop.
var PALETTES = {
  aurora: [["accent"], ["bright_magenta", "magenta"], ["bright_cyan", "cyan"], ["accent"]],
  sunset: [["red", "bright_red"], ["orange", "bright_yellow"], ["yellow"], ["red", "bright_red"]],
  ocean: [["blue", "bright_blue"], ["cyan", "bright_cyan"], ["green", "bright_green"], ["blue", "bright_blue"]],
  mono: [["accent"], ["light_foreground", "foreground"], ["accent"]],
  // The theme's accent spread round the colour wheel: variety even in a
  // theme that uses one hue for every colour name.
  prism: null,
  // Your own colours (customColors); falls back to aurora without them.
  custom: null
}

// Window open/close styles. "stock" leaves Omarchy's popin in place.
var WINDOW_MOTION = {
  stock: null,
  popin: "popin 80%",
  slide: "slide",
  gnomed: "gnomed"
}

// Workspace switch styles. "off" leaves Omarchy's default (no animation).
var WORKSPACE_MOTION = {
  off: null,
  slide: "slide",
  slidevert: "slidevert",
  slidefade: "slidefade 20%"
}

var PRESETS = {
  subtle: {
    borderSize: 2, rounding: 6, roundingPower: 2,
    glow: false, glowRange: 12, glowStrength: 25,
    rotate: true, rotateSeconds: 10, angle: 45, palette: "aurora",
    shimmer: false, shimmerSeconds: 30,
    windowMotion: "stock", workspaceMotion: "off", dimInactive: 0,
    inactiveBorder: 0, batterySaver: true
  },
  juicy: {
    borderSize: 3, rounding: 8, roundingPower: 2,
    glow: true, glowRange: 18, glowStrength: 47,
    rotate: true, rotateSeconds: 8, angle: 45, palette: "aurora",
    shimmer: true, shimmerSeconds: 24,
    windowMotion: "stock", workspaceMotion: "off", dimInactive: 0,
    inactiveBorder: 0, batterySaver: true
  },
  max: {
    borderSize: 4, rounding: 12, roundingPower: 2.5,
    glow: true, glowRange: 28, glowStrength: 60,
    rotate: true, rotateSeconds: 5, angle: 45, palette: "aurora",
    shimmer: true, shimmerSeconds: 12,
    windowMotion: "popin", workspaceMotion: "slide", dimInactive: 10,
    inactiveBorder: 30, batterySaver: true
  }
}

var DEFAULT_PRESET = "juicy"

// [min, max, decimals] for every numeric setting. Each must stay inside
// what Hyprland 0.56 accepts for the option it feeds (tests check the
// generated values against HYPRLAND_LIMITS there): rounding 0-20,
// rounding_power 2-10, and an animation speed of at most 100, in 100 ms
// units, so one border turn can take at most 10 s.
var RANGES = {
  borderSize: [1, 8, 0],
  rounding: [0, 20, 0],
  roundingPower: [2, 10, 1],
  glowRange: [1, 60, 0],
  glowStrength: [0, 100, 0],
  rotateSeconds: [2, 10, 0],
  shimmerSeconds: [6, 120, 0],
  angle: [0, 359, 0],
  dimInactive: [0, 50, 0],
  // Opacity of the gradient on unfocused borders; 0 leaves Omarchy's own.
  inactiveBorder: [0, 100, 0]
}

// Limits for the list settings.
var CUSTOM_COLORS_MIN = 2
var CUSTOM_COLORS_MAX = 5
var PLAIN_APPS_MAX = 20
var USER_PRESETS_MAX = 8
var USER_PRESET_NAME_MAX = 24
// Window classes juice will match. A narrow set on purpose: these are the
// only characters that ever reach a Lua string from the user, and none of
// them can end the string or start an escape. "." and "+" are escaped for
// Hyprland's regex.
var APP_CLASS_RE = /^[A-Za-z0-9 ._+-]{1,64}$/

var FALLBACK_ACCENT = "7aa2f7"

function _has(obj, key) {
  return obj !== null && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, key)
}

// colors.toml -> { key: "rrggbb" }. Only `key = "#rrggbb"` lines count,
// quoted or not (#rrggbbaa has its alpha dropped); anything else is
// ignored. Omarchy also accepts unquoted values, but keeps a trailing
// `# comment` on them as part of the value; juice drops it. Omarchy also
// counts non-hex values (rgb(), bare words) as set; juice ignores those
// keys, so for them its alias fallbacks can differ from Omarchy's.
function parseColors(text) {
  var out = {}
  var lines = String(text || "").split(/\r?\n/)
  var re = /^\s*([A-Za-z0-9_]+)\s*=\s*(["']?)#([0-9A-Fa-f]{6})(?:[0-9A-Fa-f]{2})?\2\s*(?:#.*)?$/
  for (var i = 0; i < lines.length; i++) {
    var m = re.exec(lines[i])
    if (m) out[m[1]] = m[3].toLowerCase()
  }
  return out
}

// The alias steps of Omarchy's own resolver (bin/omarchy-theme-color,
// resolve_theme_colors), applied in its order: [canonical, alias] pairs,
// and a canonical name always wins over its alias. Its derived shades
// (bright_* mixed from the base colour) are left out on purpose: for a
// missing base it mixes an empty value into #333333, and juice's palettes
// already fall back from bright_* to the base colour.
var COLOR_ALIASES = [
  ["background", "bg"], ["dark_background", "dark_bg"], ["darker_background", "darker_bg"],
  ["lighter_background", "lighter_bg"], ["foreground", "fg"], ["dark_foreground", "dark_fg"],
  ["light_foreground", "light_fg"], ["bright_foreground", "bright_fg"],
  ["background", "color0"], ["foreground", "color7"],
  ["red", "color1"], ["green", "color2"], ["yellow", "color3"], ["blue", "color4"],
  ["magenta", "color5"], ["cyan", "color6"], ["bright_red", "color9"], ["bright_green", "color10"],
  ["bright_yellow", "color11"], ["bright_blue", "color12"], ["bright_magenta", "color13"],
  ["bright_cyan", "color14"],
  ["magenta", "purple"], ["bright_magenta", "bright_purple"],
  // Omarchy overwrites color7 with foreground before this step, so
  // foreground (itself filled from color7 above) is what light_foreground
  // gets.
  ["light_foreground", "foreground"],
  ["bright_foreground", "color15"], ["bright_foreground", "foreground"],
  ["orange", "yellow"],
  // Not Omarchy's: a theme without an accent gets its blue rather than
  // juice's fixed fallback colour.
  ["accent", "blue"]
]

function resolveAliases(colors) {
  var out = {}
  for (var key in colors) if (_has(colors, key)) out[key] = colors[key]
  for (var i = 0; i < COLOR_ALIASES.length; i++) {
    var canonical = COLOR_ALIASES[i][0]
    var alias = COLOR_ALIASES[i][1]
    if (!_has(out, canonical) && _has(out, alias)) out[canonical] = out[alias]
  }
  return out
}

// colors.toml text -> the palette juice uses.
function themePalette(text) {
  return resolveAliases(parseColors(text))
}

function clampNumber(value, key, fallback) {
  var range = RANGES[key]
  var n = typeof value === "number" ? value : (typeof value === "string" && value.trim() !== "" ? Number(value) : NaN)
  if (!isFinite(n)) n = fallback
  n = Math.min(range[1], Math.max(range[0], n))
  var factor = Math.pow(10, range[2])
  return Math.round(n * factor) / factor
}

function _bool(value, fallback) {
  return typeof value === "boolean" ? value : fallback
}

// QML hands arrays from a `var` property over as list wrappers that are
// not Arrays; this copies any array-like into a real one (null otherwise).
function _list(value) {
  if (Array.isArray(value)) return value
  if (value === null || typeof value !== "object" || typeof value.length !== "number") return null
  if (value.length > 1000) return null
  var n = value.length
  var out = []
  for (var i = 0; i < n; i++) out.push(value[i])
  return out
}

function _choice(value, table, fallback) {
  return typeof value === "string" && _has(table, value) ? value : fallback
}

// Inline shell.json entry -> complete, clamped settings. Unknown keys and
// bad values fall back to the chosen preset.
function resolveSettings(entry) {
  var raw = entry !== null && typeof entry === "object" ? entry : {}
  var presetName = _choice(raw.preset, PRESETS, DEFAULT_PRESET)
  var base = PRESETS[presetName]
  var s = { preset: presetName }
  for (var key in RANGES) s[key] = clampNumber(_has(raw, key) ? raw[key] : base[key], key, base[key])
  for (var i = 0; i < BOOL_KEYS.length; i++) s[BOOL_KEYS[i]] = _bool(raw[BOOL_KEYS[i]], base[BOOL_KEYS[i]])
  s.palette = _choice(raw.palette, PALETTES, base.palette)
  s.windowMotion = _choice(raw.windowMotion, WINDOW_MOTION, base.windowMotion)
  s.workspaceMotion = _choice(raw.workspaceMotion, WORKSPACE_MOTION, base.workspaceMotion)
  s.customColors = parseCustomColors(raw.customColors) || []
  s.plainApps = parsePlainApps(raw.plainApps) || []
  return s
}

var BOOL_KEYS = ["glow", "rotate", "shimmer", "batterySaver"]

// "#rrggbb" strings (or "rrggbb", in an array or one space/comma separated
// string) -> ["rrggbb", ...], or null unless there are 2 to 5 of them and
// every one is valid. All or nothing, so a typo can't silently drop a colour.
function parseCustomColors(value) {
  if (typeof value === "string" && value.length > 200) return null
  var items = typeof value === "string" ? value.split(/[\s,]+/) : _list(value)
  if (!items || items.length > 50) return null
  var out = []
  for (var i = 0; i < items.length; i++) {
    if (items[i] === "") continue
    var m = typeof items[i] === "string" ? /^#?([0-9A-Fa-f]{6})$/.exec(items[i].trim()) : null
    if (!m) return null
    out.push(m[1].toLowerCase())
  }
  return out.length >= CUSTOM_COLORS_MIN && out.length <= CUSTOM_COLORS_MAX ? out : null
}

// Window classes (an array, or one comma/newline separated string) -> a
// clean, deduplicated list, or null if any entry isn't a plain class name.
// [] is valid: no plain apps.
function parsePlainApps(value) {
  // Bounded before any work: shell.json is untrusted, and this runs on
  // every config change.
  if (typeof value === "string" && value.length > 4000) return null
  var items = typeof value === "string" ? value.split(/[,\n]/) : _list(value)
  if (!items || items.length > 200) return null
  var out = []
  for (var i = 0; i < items.length; i++) {
    if (typeof items[i] !== "string") return null
    var name = items[i].trim()
    if (name === "") continue
    if (!APP_CLASS_RE.test(name)) return null
    if (out.indexOf(name) < 0) out.push(name)
    if (out.length > PLAIN_APPS_MAX) return null
  }
  return out
}

// Battery saver: on battery, nothing that animates all the time.
function onBatterySettings(resolved) {
  var out = {}
  for (var key in resolved) if (_has(resolved, key)) out[key] = resolved[key]
  out.rotate = false
  out.shimmer = false
  return out
}

// Finds this plugin's entry in a bar config (shell.json's `bar`, as the
// shell facade's barConfig hands it over), or null when absent (absent means
// disabled). Omarchy also accepts a bare "com.eldtechnologies.juice" string
// in the layout: that reads as an entry with no settings (Omarchy's
// updateEntryInline can't write to it, so the panel's changes don't stick
// until it is an object).
function findEntry(barConfig) {
  var layout = barConfig && barConfig.layout
  if (!layout || typeof layout !== "object") return null
  for (var section in layout) {
    var items = _has(layout, section) ? _list(layout[section]) : null
    if (!items) continue
    for (var i = 0; i < items.length; i++) {
      var entry = items[i]
      if (entry === PLUGIN_ID) return { id: PLUGIN_ID }
      if (entry && entry.id === PLUGIN_ID) return entry
    }
  }
  return null
}

// Settings a user can override on top of a preset.
var OVERRIDE_KEYS = Object.keys(RANGES).concat(BOOL_KEYS, ["palette", "windowMotion", "workspaceMotion"])

// Part of a look (saved with "my looks") but not of a preset: they survive a
// preset change.
var LOOK_EXTRA_KEYS = ["customColors"]

// The inline settings of an entry, without its id (what updateEntryInline
// wants: it replaces the whole entry).
function entrySettings(entry) {
  var out = {}
  if (entry && typeof entry === "object")
    for (var key in entry)
      if (_has(entry, key) && key !== "id" && key !== "__proto__") out[key] = entry[key]
  return out
}

// The entry with one setting changed. Values go through the same checks as
// resolveSettings, so the panel can't store anything the generator wouldn't
// accept; unknown keys are refused. A value equal to the preset's own is
// dropped rather than stored, so a click that changes nothing doesn't pin
// an override that would outlive a later preset change.
function withSetting(entry, key, value) {
  var out = _withSetting(entry, key, value)
  var preset = PRESETS[resolveSettings(entry).preset]
  if (_has(preset, key) && out[key] === preset[key]) delete out[key]
  return out
}

function _withSetting(entry, key, value) {
  var out = entrySettings(entry)
  if (key === "showIcon") {
    out.showIcon = value === true
  } else if (_has(RANGES, key)) {
    out[key] = clampNumber(value, key, resolveSettings(entry)[key])
  } else if (BOOL_KEYS.indexOf(key) >= 0) {
    // Not a boolean (e.g. "true" from `omarchy bar set` without --json):
    // refused, as resolveSettings ignores it, rather than stored as false.
    if (typeof value === "boolean") out[key] = value
  } else if (key === "customColors") {
    var colors = parseCustomColors(value)
    if (colors) out.customColors = colors.map(function(hex) { return "#" + hex })
  } else if (key === "plainApps") {
    var apps = parsePlainApps(value)
    if (apps && apps.length > 0) out.plainApps = apps
    else if (apps) delete out.plainApps
  } else if (key === "palette" && _choice(value, PALETTES, null)) {
    out[key] = value
  } else if (key === "windowMotion" && _choice(value, WINDOW_MOTION, null)) {
    out[key] = value
  } else if (key === "workspaceMotion" && _choice(value, WORKSPACE_MOTION, null)) {
    out[key] = value
  }
  return out
}

// The entry switched to a preset: every override goes, other keys
// (showIcon, anything newer) stay.
function withPreset(entry, preset) {
  var out = entrySettings(entry)
  for (var i = 0; i < OVERRIDE_KEYS.length; i++) delete out[OVERRIDE_KEYS[i]]
  out.preset = _choice(preset, PRESETS, DEFAULT_PRESET)
  return out
}

// Whether the look differs from the preset's: an override counts only if
// its (clamped) value differs, so an old out-of-range value that now clamps
// to the preset's doesn't show as custom.
function isCustom(entry) {
  var s = resolveSettings(entry)
  var preset = PRESETS[s.preset]
  for (var i = 0; i < OVERRIDE_KEYS.length; i++)
    if (s[OVERRIDE_KEYS[i]] !== preset[OVERRIDE_KEYS[i]]) return true
  return false
}

function showIcon(entry) {
  return !(entry && entry.showIcon === false)
}

// --- My looks: named snapshots of a preset plus its overrides ---------------
//
// Stored on the entry as userPresets: [{ name, look: { preset, ...overrides,
// customColors? } }]. Names are only ever shown as plain text in the panel;
// they never reach the Lua.

// The look of an entry: its preset, the overrides that differ from it, and
// the custom colours. Everything validated.
function lookOf(entry) {
  var raw = entry !== null && typeof entry === "object" ? entry : {}
  var out = { preset: resolveSettings(raw).preset }
  var keys = OVERRIDE_KEYS.concat(LOOK_EXTRA_KEYS)
  for (var i = 0; i < keys.length; i++)
    if (_has(raw, keys[i])) out = withSetting(out, keys[i], raw[keys[i]])
  return out
}

function cleanPresetName(name) {
  if (typeof name !== "string") return ""
  // Control characters out, whitespace collapsed.
  var clean = name.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim()
  if (clean.length > 1000) clean = clean.slice(0, 1000)
  var chars = Array.from(clean)
  return chars.length <= USER_PRESET_NAME_MAX ? clean : chars.slice(0, USER_PRESET_NAME_MAX).join("").trim()
}

// The entry's saved looks, cleaned: valid names, unique, at most 8.
function userPresets(entry) {
  var list = (entry && _list(entry.userPresets)) || []
  var out = []
  var seen = {}
  for (var i = 0; i < list.length && out.length < USER_PRESETS_MAX; i++) {
    var item = list[i]
    if (!item || typeof item !== "object") continue
    var name = cleanPresetName(item.name)
    if (name === "" || _has(seen, name.toLowerCase())) continue
    seen[name.toLowerCase()] = true
    out.push({ name: name, look: lookOf(item.look) })
  }
  return out
}

function _sameLook(a, b) {
  var sa = resolveSettings(a)
  var sb = resolveSettings(b)
  var keys = ["preset"].concat(OVERRIDE_KEYS)
  for (var i = 0; i < keys.length; i++) if (sa[keys[i]] !== sb[keys[i]]) return false
  // Custom colours only matter while they are in use.
  if (sa.palette === "custom" && sa.customColors.join() !== sb.customColors.join()) return false
  return true
}

// The entry with the current look saved under `name` (replacing a look of
// the same name, case-insensitively). Unchanged when the name is empty or
// the list is full.
function withUserPreset(entry, name) {
  var clean = cleanPresetName(name)
  var out = entrySettings(entry)
  if (clean === "") return out
  var list = userPresets(entry)
  var kept = list.filter(function(p) { return p.name.toLowerCase() !== clean.toLowerCase() })
  if (kept.length === list.length && list.length >= USER_PRESETS_MAX) return out
  kept.push({ name: clean, look: lookOf(entry) })
  out.userPresets = kept
  return out
}

function withoutUserPreset(entry, name) {
  var out = entrySettings(entry)
  var kept = userPresets(entry).filter(function(p) { return p.name !== name })
  if (kept.length > 0) out.userPresets = kept
  else delete out.userPresets
  return out
}

// The entry switched to a saved look: like withPreset, then its overrides.
function withUserPresetApplied(entry, name) {
  var list = userPresets(entry)
  for (var i = 0; i < list.length; i++) {
    if (list[i].name !== name) continue
    var out = withPreset(entry, list[i].look.preset)
    delete out.customColors
    for (var key in list[i].look)
      if (_has(list[i].look, key) && key !== "preset") out[key] = list[i].look[key]
    return out
  }
  return entrySettings(entry)
}

// The name of the saved look the entry currently matches, or "".
function currentUserPreset(entry) {
  var list = userPresets(entry)
  for (var i = 0; i < list.length; i++) if (_sameLook(entry, list[i].look)) return list[i].name
  return ""
}

// --- Keeping settings across disable/enable ---------------------------------

// Bumped only if the saved format changes. An entry without it is fresh
// (just enabled, or from 0.1): the service restores the saved settings
// into it once, then marks it.
var SETTINGS_VERSION = 1

// Everything worth keeping from an entry (or a saved file), validated: the
// look, the plain apps and the saved looks. Not showIcon: a re-enabled
// plugin shows its icon, as Omarchy's defaults say.
function savedSettings(entry) {
  var out = lookOf(entry)
  if (entry && typeof entry === "object") {
    out = withSetting(out, "plainApps", entry.plainApps)
    var presets = userPresets(entry)
    if (presets.length > 0) out.userPresets = presets
  }
  return out
}

// A fresh entry with the saved settings put back.
function restoredEntry(entry, saved) {
  var out = entrySettings(entry)
  for (var i = 0; i < OVERRIDE_KEYS.length; i++) delete out[OVERRIDE_KEYS[i]]
  var keep = savedSettings(saved)
  for (var key in keep) if (_has(keep, key)) out[key] = keep[key]
  out.settingsVersion = SETTINGS_VERSION
  return out
}

function _hex2(n) {
  var v = Math.min(255, Math.max(0, Math.round(n)))
  return (v < 16 ? "0" : "") + v.toString(16)
}

function rgba(hex, alpha) {
  if (!/^[0-9a-f]{6}$/.test(hex)) hex = FALLBACK_ACCENT
  return "rgba(" + hex + _hex2(alpha * 255) + ")"
}

function _hsv(hex) {
  var r = parseInt(hex.substr(0, 2), 16) / 255
  var g = parseInt(hex.substr(2, 2), 16) / 255
  var b = parseInt(hex.substr(4, 2), 16) / 255
  var max = Math.max(r, g, b)
  var d = max - Math.min(r, g, b)
  var h = 0
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
  }
  return { h: (h * 60 + 360) % 360, s: max === 0 ? 0 : d / max, v: max }
}

function _fromHsv(h, s, v) {
  var c = v * s
  var x = c * (1 - Math.abs((h / 60) % 2 - 1))
  var m = v - c
  var rgb = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x]
    : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x]
  return _hex2((rgb[0] + m) * 255) + _hex2((rgb[1] + m) * 255) + _hex2((rgb[2] + m) * 255)
}

// Prism: the accent, then the same colour turned 120 and 240 degrees round
// the wheel, at the accent's brightness. A near-grey accent gets enough
// colour to have a hue to turn, and a very dark one enough light to show.
var PRISM_STEPS = [0, 120, 240]
function prismStops(accent) {
  if (!/^[0-9a-f]{6}$/.test(accent)) accent = FALLBACK_ACCENT
  var c = _hsv(accent)
  var sat = Math.max(c.s, 0.45)
  var val = Math.max(c.v, 0.55)
  var out = []
  for (var i = 0; i < PRISM_STEPS.length; i++)
    out.push(i === 0 && c.s >= 0.45 && c.v >= 0.55 ? accent : _fromHsv((c.h + PRISM_STEPS[i]) % 360, sat, val))
  return out
}

// The gradient's colours, as a closed loop (last = first). customColors
// (validated by parseCustomColors) are used for the custom palette.
function gradientStops(colors, paletteName, customColors) {
  if (paletteName === "custom") {
    var own = parseCustomColors(customColors)
    if (own) return own.concat([own[0]])
    paletteName = "aurora"
  }
  var accent = _has(colors, "accent") ? colors.accent : FALLBACK_ACCENT
  if (paletteName === "prism") {
    var prism = prismStops(accent)
    return prism.concat([prism[0]])
  }
  var spec = PALETTES[_has(PALETTES, paletteName) && PALETTES[paletteName] ? paletteName : "aurora"]
  var stops = []
  for (var i = 0; i < spec.length; i++) {
    var hex = accent
    for (var j = 0; j < spec[i].length; j++) {
      if (_has(colors, spec[i][j])) { hex = colors[spec[i][j]]; break }
    }
    stops.push(hex)
  }
  return stops
}

function _mixHex(a, b, t) {
  var out = ""
  for (var i = 0; i < 6; i += 2) {
    var x = parseInt(a.substr(i, 2), 16)
    var y = parseInt(b.substr(i, 2), 16)
    out += _hex2(x + (y - x) * t)
  }
  return out
}

// Every palette is a closed loop (last stop = first stop). Shimmer slides
// the stops along that loop: phase 0 is exactly gradientStops(), and phase
// 1 comes back round to it, so the colours flow without a seam.
function shimmerStops(colors, paletteName, phase, customColors) {
  var stops = gradientStops(colors, paletteName, customColors)
  var loop = stops.slice(0, stops.length - 1)
  var m = loop.length
  var p = Number(phase)
  if (!isFinite(p)) p = 0
  p = p - Math.floor(p)
  var out = []
  for (var i = 0; i < m; i++) {
    var pos = (i / m + p) * m
    var k = Math.floor(pos + 1e-9)
    var f = pos - k
    if (f < 1e-9) f = 0
    out.push(f === 0 ? loop[k % m] : _mixHex(loop[k % m], loop[(k + 1) % m], f))
  }
  out.push(out[0])
  return out
}

// One `hyprctl eval` chunk that moves the focused border (and glow) to the
// given shimmer phase. Hyprland eases each change under the `border` leaf.
function shimmerLua(colors, settings, phase) {
  var s = resolveSettings(settings)
  var stops = shimmerStops(colors || {}, s.palette, phase, s.customColors)
  var border = _luaGradient(stops, 1, s.angle, "")
  var lua = "hl.config({ general = { col = { active_border = " + border + " } }, "
    + "group = { col = { border_active = " + border + " } }"
  if (s.glow && s.glowStrength > 0)
    lua += ", decoration = { shadow = { color = " + _luaGradient(stops, s.glowStrength / 100, s.angle, "") + " } }"
  return lua + " })"
}

// One shimmer step per second; a full loop takes shimmerSeconds.
var SHIMMER_TICK_MS = 1000

function _fmt(n) {
  return String(n)
}

function _luaGradient(stops, alpha, angle, indent) {
  var parts = []
  for (var i = 0; i < stops.length; i++) parts.push("\"" + rgba(stops[i], alpha) + "\"")
  return "{\n" + indent + "  colors = { " + parts.join(", ") + " },\n"
    + indent + "  angle = " + _fmt(angle) + ",\n" + indent + "}"
}

function _animation(leaf, speed, bezier, style) {
  return "hl.animation({ leaf = \"" + leaf + "\", enabled = true, speed = " + _fmt(speed)
    + ", bezier = \"" + bezier + "\"" + (style ? ", style = \"" + style + "\"" : "") + " })"
}

// The same look as one `/eval` chunk, applied at once without a reload (a
// reload stalls the compositor and restarts every animation). Window rules
// are left out (eval would stack them; the file write that follows brings
// them), and turning off rotation is made explicit, since the file just
// leaves it out.
function liveLua(colors, settings) {
  var s = resolveSettings(settings)
  var body = generate(colors, s).split("\n").filter(function(line) {
    return line.indexOf("hl.window_rule(") !== 0 && line.indexOf("--") !== 0
  })
  if (!s.rotate || !(s.glow && s.glowStrength > 0)) {
    if (!s.rotate) body.push("hl.animation({ leaf = \"borderangle\", enabled = false })")
    body.push("hl.animation({ leaf = \"shadowangle\", enabled = false })")
  }
  return "(function()\n" + body.join("\n") + "\nend)()"
}

// colors (from parseColors) + settings (from resolveSettings) -> juice.lua text.
function generate(colors, settings) {
  var s = resolveSettings(settings)
  var stops = gradientStops(colors || {}, s.palette, s.customColors)
  var L = []

  L.push("-- Generated by " + PLUGIN_ID + ". Do not edit: the plugin rewrites this file.")
  L.push("-- Change the look in the Juice panel, or disable the plugin to get stock Omarchy back.")
  L.push("")
  var inactive = s.inactiveBorder > 0
  L.push("local active_border = " + _luaGradient(stops, 1, s.angle, ""))
  if (inactive) L.push("local inactive_border = " + _luaGradient(stops, s.inactiveBorder / 100, s.angle, ""))
  L.push("")
  L.push("hl.config({")
  L.push("  general = {")
  L.push("    border_size = " + _fmt(s.borderSize) + ",")
  L.push("    col = { active_border = active_border" + (inactive ? ", inactive_border = inactive_border" : "") + " },")
  L.push("  },")
  L.push("")
  L.push("  group = {")
  L.push("    col = { border_active = active_border" + (inactive ? ", border_inactive = inactive_border" : "") + " },")
  L.push("  },")
  L.push("")
  L.push("  decoration = {")
  L.push("    rounding = " + _fmt(s.rounding) + ",")
  L.push("    rounding_power = " + _fmt(s.roundingPower) + ",")
  if (s.dimInactive > 0) {
    L.push("    dim_inactive = true,")
    L.push("    dim_strength = " + _fmt(s.dimInactive / 100) + ",")
  }
  if (s.glow && s.glowStrength > 0) {
    L.push("")
    L.push("    shadow = {")
    L.push("      enabled = true,")
    L.push("      range = " + _fmt(s.glowRange) + ",")
    L.push("      render_power = 3,")
    L.push("      color = " + _luaGradient(stops, s.glowStrength / 100, s.angle, "      ") + ",")
    L.push("      color_inactive = \"rgba(00000000)\",")
    L.push("    },")
  }
  L.push("  },")
  L.push("})")

  L.push("")
  L.push("hl.curve(\"juiceLinear\", { type = \"bezier\", points = { { 0, 0 }, { 1, 1 } } })")
  L.push("hl.curve(\"juiceOut\", { type = \"bezier\", points = { { 0.23, 1 }, { 0.32, 1 } } })")
  if (s.rotate) {
    // Hyprland's animation speed is in units of 100 ms.
    var speed = Math.round(s.rotateSeconds * 10)
    L.push(_animation("borderangle", speed, "juiceLinear", "loop"))
    if (s.glow && s.glowStrength > 0) L.push(_animation("shadowangle", speed, "juiceLinear", "loop"))
  }
  var windowStyle = WINDOW_MOTION[s.windowMotion]
  if (windowStyle) {
    L.push(_animation("windowsIn", 4.1, "juiceOut", windowStyle))
    L.push(_animation("windowsOut", 1.49, "juiceLinear", windowStyle))
  }
  var workspaceStyle = WORKSPACE_MOTION[s.workspaceMotion]
  if (workspaceStyle) L.push(_animation("workspaces", 4, "juiceOut", workspaceStyle))
  if (s.plainApps.length > 0) {
    // Plain apps: one solid colour (so turning and shimmer don't show) and
    // no glow. Class names passed APP_CLASS_RE, so only regex dots and
    // pluses need escaping (doubled for the Lua string).
    var classes = s.plainApps.map(function(name) { return name.replace(/[.+]/g, "\\\\$&") })
    L.push("")
    L.push("hl.window_rule({ match = { class = \"^(" + classes.join("|") + ")$\" }, border_color = \""
      + rgba(stops[0], 1) + "\", no_shadow = true })")
  }
  L.push("")
  return L.join("\n")
}

if (typeof module !== "undefined") {
  module.exports = {
    PLUGIN_ID: PLUGIN_ID,
    PALETTES: PALETTES, PRESETS: PRESETS, RANGES: RANGES,
    WINDOW_MOTION: WINDOW_MOTION, WORKSPACE_MOTION: WORKSPACE_MOTION,
    parseColors: parseColors, resolveAliases: resolveAliases, themePalette: themePalette,
    OVERRIDE_KEYS: OVERRIDE_KEYS, entrySettings: entrySettings, withSetting: withSetting,
    withPreset: withPreset, isCustom: isCustom, showIcon: showIcon,
    resolveSettings: resolveSettings, findEntry: findEntry,
    clampNumber: clampNumber, rgba: rgba, gradientStops: gradientStops, generate: generate,
    BOOL_KEYS: BOOL_KEYS, parseCustomColors: parseCustomColors, parsePlainApps: parsePlainApps,
    onBatterySettings: onBatterySettings, lookOf: lookOf, userPresets: userPresets,
    cleanPresetName: cleanPresetName, withUserPreset: withUserPreset, withoutUserPreset: withoutUserPreset,
    withUserPresetApplied: withUserPresetApplied, currentUserPreset: currentUserPreset,
    SETTINGS_VERSION: SETTINGS_VERSION, savedSettings: savedSettings, restoredEntry: restoredEntry,
    USER_PRESETS_MAX: USER_PRESETS_MAX, PLAIN_APPS_MAX: PLAIN_APPS_MAX,
    shimmerStops: shimmerStops, shimmerLua: shimmerLua, liveLua: liveLua, SHIMMER_TICK_MS: SHIMMER_TICK_MS
  }
}
