// Run with: node --test tests/
import { test, after } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const J = require("../qml/Juice.js")
const here = path.dirname(fileURLToPath(import.meta.url))
const tokyoNight = fs.readFileSync(path.join(here, "fixtures/tokyo-night.colors.toml"), "utf8")

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "juice-test-"))
after(() => fs.rmSync(scratch, { recursive: true, force: true }))
let counter = 0
function scratchFile(name, text) {
  const file = path.join(scratch, `${counter++}-${name}`)
  fs.writeFileSync(file, text)
  return file
}

function luacOk(text) {
  const r = spawnSync("luac", ["-p", scratchFile("juice.lua", text)], { encoding: "utf8" })
  return r.status === 0 ? "" : r.stderr
}

// Runs the generated Lua against a stub `hl` and returns what it recorded.
const harness = scratchFile("harness.lua", `
  local calls = {}
  local function dump(v)
    if type(v) ~= "table" then return tostring(v) end
    local entries = {}
    for k, val in pairs(v) do entries[#entries + 1] = { tostring(k), val } end
    table.sort(entries, function(a, b) return a[1] < b[1] end)
    local out = {}
    for _, e in ipairs(entries) do out[#out + 1] = e[1] .. "=" .. dump(e[2]) end
    return "{" .. table.concat(out, ",") .. "}"
  end
  hl = {
    config = function(t) calls[#calls + 1] = "config" .. dump(t) end,
    animation = function(t) calls[#calls + 1] = "animation" .. dump(t) end,
    curve = function(name, t) calls[#calls + 1] = "curve:" .. name end,
    window_rule = function(t) calls[#calls + 1] = "window_rule" .. dump(t) end,
  }
  dofile(arg[1])
  for _, c in ipairs(calls) do print(c) end
`)
function runLua(text) {
  return execFileSync("lua", [harness, scratchFile("juice.lua", text)], { encoding: "utf8" })
}

test("the Lua stub prints false values", () => {
  assert.match(runLua("hl.config({ shadow = { enabled = false } })"), /enabled=false/)
})

test("parseColors reads key = \"#hex\" lines only", () => {
  const c = J.parseColors(tokyoNight)
  assert.equal(c.accent, "7aa2f7")
  assert.equal(c.bright_magenta, "bb9af7")
  assert.equal(c.mode, undefined)
  const odd = J.parseColors([
    "accent = '#ABCDEF' # comment",
    "blue = \"#11223344\"",
    "bad = \"#12345\"",
    "worse = \"#123456\"\nos.execute(\"rm -rf ~\")",
    "  spaced   =   \"#000000\"  ",
    "[section]",
    "evil = \"#123456\" ; os.exit()"
  ].join("\n"))
  assert.deepEqual(odd, { accent: "abcdef", blue: "112233", worse: "123456", spaced: "000000" })
})

test("parseColors accepts unquoted values (and, unlike Omarchy, drops a trailing comment)", () => {
  assert.deepEqual(J.parseColors("accent = #7AA2F7\nblue = #112233 # note\nbad = #12\nx = \"#112233'"),
    { accent: "7aa2f7", blue: "112233" })
})

test("themePalette resolves Omarchy's aliases, canonical names first", () => {
  // An ANSI-only (legacy) theme.
  const ansi = J.themePalette([1, 2, 3, 4, 5, 6, 7, 9, 13, 14].map(n => `color${n} = "#0000${String(n).padStart(2, "0")}"`).join("\n"))
  assert.equal(ansi.magenta, "000005")
  assert.equal(ansi.cyan, "000006")
  assert.equal(ansi.bright_magenta, "000013")
  assert.equal(ansi.foreground, "000007")
  assert.equal(ansi.accent, "000004", "no accent: falls back to blue")
  assert.deepEqual(J.gradientStops(ansi, "aurora"), ["000004", "000013", "000014", "000004"])

  // purple instead of magenta, legacy fg/bg, canonical beats alias.
  const p = J.themePalette(['accent = "#aa0000"', 'purple = "#bb00bb"', 'fg = "#eeeeee"', 'magenta = "#cc00cc"', 'color5 = "#010101"'].join("\n"))
  assert.equal(p.magenta, "cc00cc", "canonical wins over color5 and purple")
  assert.equal(p.foreground, "eeeeee")
  assert.equal(p.light_foreground, "eeeeee")
  assert.equal(p.accent, "aa0000")

  // Omarchy sets light_foreground from foreground, not from color7.
  const fg = J.themePalette('foreground = "#aaaaaa"\ncolor7 = "#bbbbbb"')
  assert.equal(fg.light_foreground, "aaaaaa")
  assert.equal(fg.foreground, "aaaaaa")
  assert.equal(J.themePalette('color7 = "#bbbbbb"').light_foreground, "bbbbbb", "color7 only: via foreground")

  // bright_foreground: color15 first, then foreground.
  assert.equal(J.themePalette('foreground = "#aaaaaa"\ncolor15 = "#cccccc"').bright_foreground, "cccccc")
  assert.equal(J.themePalette('foreground = "#aaaaaa"').bright_foreground, "aaaaaa")
  assert.equal(J.themePalette('bright_fg = "#dddddd"\ncolor15 = "#cccccc"').bright_foreground, "dddddd", "legacy short name wins")

  // A sparse theme: no invented greys, stops fall back to real colours.
  const sparse = J.themePalette('accent = "#ff8800"\nbackground = "#000000"\nforeground = "#ffffff"')
  assert.deepEqual(J.gradientStops(sparse, "aurora"), ["ff8800", "ff8800", "ff8800", "ff8800"])
  assert.equal(sparse.bright_magenta, undefined)
})

test("Tokyo Night resolves to the same gradient as before", () => {
  assert.deepEqual(J.gradientStops(J.themePalette(tokyoNight), "aurora"), ["7aa2f7", "bb9af7", "0db9d7", "7aa2f7"])
})

test("resolveSettings fills from the preset and clamps", () => {
  assert.deepEqual(J.resolveSettings(null), { preset: "juicy", ...J.PRESETS.juicy, customColors: [], plainApps: [] })
  const s = J.resolveSettings({ preset: "max", borderSize: 99, rounding: -4, rotateSeconds: "7.6", glow: "yes" })
  assert.equal(s.preset, "max")
  assert.equal(s.borderSize, 8)
  assert.equal(s.rounding, 0)
  assert.equal(s.rotateSeconds, 8, "whole seconds")
  assert.equal(s.glow, true, "non-boolean falls back to the preset")
  assert.equal(J.resolveSettings({ preset: "__proto__" }).preset, "juicy")
  assert.equal(J.resolveSettings({ palette: "constructor" }).palette, "aurora")
  assert.equal(J.resolveSettings({ borderSize: NaN }).borderSize, 3)
  assert.equal(J.resolveSettings({ borderSize: Infinity }).borderSize, 3)
})

test("findEntry finds the plugin in the bar layout", () => {
  assert.equal(J.findEntry(null), null)
  assert.equal(J.findEntry({ layout: "nope" }), null)
  assert.equal(J.findEntry({ layout: { right: "nope" } }), null)
  const bar = { id: J.PLUGIN_ID, preset: "subtle" }
  assert.equal(J.findEntry({ layout: { left: [{ id: "omarchy.menu" }], right: [{ id: "x" }, bar] } }), bar)
  assert.deepEqual(J.findEntry({ layout: { right: ["x", J.PLUGIN_ID] } }), { id: J.PLUGIN_ID }, "bare string entry")
})

test("panel helpers keep entries valid", () => {
  const entry = { id: J.PLUGIN_ID, preset: "max", showIcon: false, future: 1 }
  assert.deepEqual(J.entrySettings(entry), { preset: "max", showIcon: false, future: 1 })
  assert.equal(J.isCustom(entry), false)

  const bigger = J.withSetting(entry, "borderSize", 99)
  assert.deepEqual(bigger, { preset: "max", showIcon: false, future: 1, borderSize: 8 }, "clamped, no id")
  assert.equal(J.isCustom(bigger), true)
  assert.equal(J.withSetting(entry, "borderSize", "junk").borderSize, undefined, "bad value: the preset's, so not stored")
  assert.deepEqual(J.withSetting(entry, "palette", "nope"), J.entrySettings(entry), "bad choice refused")
  assert.deepEqual(J.withSetting(entry, "__proto__", 1), J.entrySettings(entry), "unknown key refused")
  assert.equal(J.withSetting(entry, "glow", "yes").glow, undefined, "booleans must be booleans: refused")
  assert.equal(J.withSetting(entry, "showIcon", true).showIcon, true)

  // A value equal to the preset's own is not stored (max: borderSize 4,
  // palette aurora), and clears an existing override.
  assert.deepEqual(J.withSetting(entry, "borderSize", 4), J.entrySettings(entry))
  assert.deepEqual(J.withSetting(entry, "palette", "aurora"), J.entrySettings(entry))
  assert.deepEqual(J.withSetting(bigger, "borderSize", 4), J.entrySettings(entry), "override back to the preset value: gone")
  assert.equal(J.isCustom(J.withSetting({ preset: "juicy" }, "glow", true)), false)
  assert.equal(J.isCustom({ preset: "subtle", rotateSeconds: 30 }), false, "clamps to subtle's 10 s: not custom")
  assert.equal(J.isCustom({ preset: "subtle", rotateSeconds: 4 }), true)

  const back = J.withPreset({ ...bigger, glow: false, palette: "ocean" }, "subtle")
  assert.deepEqual(back, { preset: "subtle", showIcon: false, future: 1 })
  assert.equal(J.withPreset(entry, "bogus").preset, "juicy")
  assert.equal(J.showIcon({}), true)
  assert.equal(J.showIcon({ showIcon: false }), false)
  assert.equal(J.showIcon(null), true)
})

test("generate produces valid Lua for every preset, palette and motion", () => {
  const colors = J.parseColors(tokyoNight)
  for (const preset of Object.keys(J.PRESETS))
    for (const palette of Object.keys(J.PALETTES))
      for (const windowMotion of Object.keys(J.WINDOW_MOTION))
        for (const workspaceMotion of Object.keys(J.WORKSPACE_MOTION)) {
          const lua = J.generate(colors, { preset, palette, windowMotion, workspaceMotion })
          assert.equal(luacOk(lua), "", `${preset}/${palette}/${windowMotion}/${workspaceMotion}`)
        }
})

test("generate output runs against a stub hl and sets the expected values", () => {
  const out = runLua(J.generate(J.parseColors(tokyoNight), {}))
  assert.match(out, /border_size=3/)
  assert.match(out, /rounding=8/)
  assert.match(out, /rgba\(7aa2f7ff\)/)
  assert.match(out, /rgba\(bb9af7ff\)/)
  assert.match(out, /rgba\(0db9d7ff\)/)
  assert.match(out, /color_inactive=rgba\(00000000\)/)
  assert.match(out, /leaf=borderangle.*speed=80.*style=loop/)
  assert.match(out, /leaf=shadowangle.*speed=80.*style=loop/)
  assert.doesNotMatch(out, /leaf=workspaces/)
})

test("toggles leave Omarchy's own values alone", () => {
  const lua = J.generate({}, { glow: false, rotate: false, dimInactive: 0 })
  assert.doesNotMatch(lua, /shadow|borderangle|shadowangle|dim_inactive|windowsIn|workspaces/)
  assert.equal(luacOk(lua), "")
})

test("missing palette keys fall back to accent, missing accent to a fixed colour", () => {
  assert.deepEqual(J.gradientStops({ accent: "112233" }, "aurora"), ["112233", "112233", "112233", "112233"])
  assert.deepEqual(J.gradientStops({}, "mono"), ["7aa2f7", "7aa2f7", "7aa2f7"])
})

test("hostile settings and colours never reach the Lua", () => {
  const hostile = "\"]] os.execute('touch /tmp/pwned') --[[\n"
  const settings = {}
  for (const key of ["preset", "palette", "windowMotion", "workspaceMotion", ...Object.keys(J.RANGES), ...J.BOOL_KEYS,
    "customColors", "plainApps"])
    settings[key] = hostile
  const lua = J.generate({ accent: hostile, magenta: "zz" }, settings)
  assert.equal(lua, J.generate({}, {}))
  assert.doesNotMatch(lua, /execute|pwned/)
  // Every quoted string is a known token: rgba(), a curve, a leaf or a style.
  const allowed = /^(rgba\([0-9a-f]{8}\)|juiceLinear|juiceOut|bezier|borderangle|shadowangle|windowsIn|windowsOut|workspaces|loop|popin 80%|slide|gnomed|slidevert|slidefade 20%)$/
  for (const preset of Object.keys(J.PRESETS))
    for (const m of J.generate(J.parseColors(tokyoNight), { preset, windowMotion: "slide", workspaceMotion: "slidefade" }).matchAll(/"([^"]*)"/g))
      assert.match(m[1], allowed)
})

test("every palette is a closed loop, so shimmer has no seam", () => {
  for (const [name, spec] of Object.entries(J.PALETTES))
    if (spec) assert.deepEqual(spec[0], spec[spec.length - 1], name)
  const custom = J.gradientStops({}, "custom", ["112233", "445566"])
  assert.deepEqual(custom, ["112233", "445566", "112233"], "custom colours are closed into a loop")
})

test("shimmerStops starts and ends at the base gradient and blends in between", () => {
  const colors = J.parseColors(tokyoNight)
  for (const palette of Object.keys(J.PALETTES)) {
    const base = J.gradientStops(colors, palette)
    assert.deepEqual(J.shimmerStops(colors, palette, 0), base, palette)
    assert.deepEqual(J.shimmerStops(colors, palette, 1), base, palette)
    assert.deepEqual(J.shimmerStops(colors, palette, 2.5), J.shimmerStops(colors, palette, 0.5), palette)
    for (let phase = 0; phase < 1; phase += 0.05) {
      const stops = J.shimmerStops(colors, palette, phase)
      assert.equal(stops.length, base.length)
      assert.equal(stops[0], stops[stops.length - 1], `${palette} @ ${phase}: first = last`)
      for (const hex of stops) assert.match(hex, /^[0-9a-f]{6}$/)
    }
  }
  // Halfway between accent (7aa2f7) and bright_magenta (bb9af7) on aurora.
  assert.equal(J.shimmerStops(colors, "aurora", 1 / 6)[0], "9b9ef7")
})

test("shimmerStops shrugs off a bad phase", () => {
  const colors = J.parseColors(tokyoNight)
  const base = J.gradientStops(colors, "aurora")
  for (const bad of [NaN, Infinity, -Infinity, "x", null, undefined])
    assert.deepEqual(J.shimmerStops(colors, "aurora", bad), base, String(bad))
  assert.deepEqual(J.shimmerStops(colors, "aurora", -0.25), J.shimmerStops(colors, "aurora", 0.75))
})

test("shimmerLua is valid Lua that only touches the border, group border and glow", () => {
  const colors = J.parseColors(tokyoNight)
  for (const preset of Object.keys(J.PRESETS))
    for (const palette of Object.keys(J.PALETTES))
      for (const phase of [0, 0.3, 0.999]) {
        const lua = J.shimmerLua(colors, { preset, palette }, phase)
        assert.equal(luacOk(lua), "", `${preset}/${palette}/${phase}`)
        for (const m of lua.matchAll(/"([^"]*)"/g)) assert.match(m[1], /^rgba\([0-9a-f]{8}\)$/)
      }
  const out = runLua(J.shimmerLua(colors, {}, 0.5))
  assert.match(out, /^config\{decoration=\{shadow=\{color=.*general=\{col=\{active_border=.*group=\{col=\{border_active=/)
  assert.doesNotMatch(J.shimmerLua(colors, { glow: false }, 0.5), /shadow/)
})

test("shimmer settings resolve per preset and clamp", () => {
  assert.equal(J.resolveSettings({ preset: "subtle" }).shimmer, false)
  assert.equal(J.resolveSettings({}).shimmer, true)
  assert.equal(J.resolveSettings({ shimmerSeconds: 1 }).shimmerSeconds, 6)
  assert.equal(J.resolveSettings({ shimmer: "on" }).shimmer, true, "non-boolean falls back")
})

// Hyprland 0.56's own limits (src/config/values/ConfigValues.cpp and
// LuaBindingsConfigRules.cpp: animation speed 0 < s <= 100). A value outside
// them is a config error on the user's screen.
const HYPRLAND_LIMITS = {
  border_size: [0, 20], rounding: [0, 20], rounding_power: [2, 10],
  range: [0, 100], render_power: [1, 4], dim_strength: [0, 1], speed: [0.0001, 100],
  angle: [0, 359]
}
// Hyprland's Int options reject a decimal (juice also keeps angles whole).
const INTEGER_OPTIONS = ["border_size", "rounding", "range", "render_power", "angle"]
// Which options must appear for given settings, so a regression that drops
// one (the glow block, the rotation) fails here instead of passing silently.
function expectedOptions(settings) {
  const s = J.resolveSettings(settings)
  const out = ["border_size", "rounding", "rounding_power", "angle"]
  if (s.glow && s.glowStrength > 0) out.push("range", "render_power")
  if (s.dimInactive > 0) out.push("dim_strength")
  if (s.rotate) out.push("speed")
  return out
}

test("every generated value is inside Hyprland's limits, for presets and extremes", () => {
  const colors = J.themePalette(tokyoNight)
  const cases = Object.keys(J.PRESETS).map((preset) => ({ preset }))
  for (const key of Object.keys(J.RANGES))
    for (const v of [-1e9, J.RANGES[key][0], J.RANGES[key][1], 1e9])
      cases.push({ preset: "max", windowMotion: "slide", workspaceMotion: "slide", [key]: v })
  for (const settings of cases) {
    const lua = J.generate(colors, settings) + "\n" + J.shimmerLua(colors, settings, 0.3)
    for (const [option, [min, max]] of Object.entries(HYPRLAND_LIMITS)) {
      const found = [...lua.matchAll(new RegExp(`\\b${option} = ([^,\\s}]+)`, "g"))]
      if (expectedOptions(settings).includes(option)) assert.ok(found.length > 0, `${option} missing for ${JSON.stringify(settings)}`)
      for (const m of found) {
        const n = Number(m[1])
        assert.ok(Number.isFinite(n) && n >= min && n <= max, `${option} = ${m[1]} for ${JSON.stringify(settings)}`)
        if (INTEGER_OPTIONS.includes(option)) assert.ok(Number.isInteger(n), `${option} = ${m[1]} must be an integer`)
      }
    }
  }
})

test("custom colours: 2 to 5 valid #rrggbb, all or nothing", () => {
  assert.deepEqual(J.parseCustomColors("#FF5F6D #ffc371,47cacc"), ["ff5f6d", "ffc371", "47cacc"])
  assert.deepEqual(J.parseCustomColors(["#112233", "445566"]), ["112233", "445566"])
  for (const bad of ["#112233", "#112233 #44556", "#112233 red", "#1 #2", "#112233 #112233 #112233 #112233 #112233 #112233",
    ["#112233", 5], null, 7, {}, "#112233\");os.exit(\"#445566"])
    assert.equal(J.parseCustomColors(bad), null, JSON.stringify(bad))
  const colors = J.parseColors(tokyoNight)
  assert.deepEqual(J.gradientStops(colors, "custom", []), J.gradientStops(colors, "aurora"), "no custom colours: aurora")
  const lua = J.generate(colors, { palette: "custom", customColors: "#ff5f6d #47cacc" })
  assert.match(lua, /"rgba\(ff5f6dff\)", "rgba\(47caccff\)", "rgba\(ff5f6dff\)"/)
  assert.equal(J.withSetting({}, "customColors", "#ABCDEF #123456").customColors.join(), "#abcdef,#123456")
  assert.equal(J.withSetting({}, "customColors", "junk").customColors, undefined, "invalid: refused")
  for (const phase of [0, 0.4])
    assert.equal(luacOk(J.shimmerLua(colors, { palette: "custom", customColors: ["#ff0000", "#00ff00", "#0000ff"] }, phase)), "")
})

test("plain apps: class names only, escaped for Hyprland's regex", () => {
  assert.deepEqual(J.parsePlainApps("mpv, org.gnome.Nautilus,\nsteam_app_570, mpv"), ["mpv", "org.gnome.Nautilus", "steam_app_570"])
  assert.deepEqual(J.parsePlainApps(""), [])
  for (const bad of ["mpv; rm", "a\"b", "a\\b", "a)|.*(", "x]]", ["ok", 3], "é", "a".repeat(65), 5,
    Array.from({ length: 21 }, (_, i) => `app${i}`)])
    assert.equal(J.parsePlainApps(bad), null, JSON.stringify(bad))
  const lua = J.generate(J.parseColors(tokyoNight), { plainApps: ["org.gnome.Nautilus", "c++app", "Steam Game"] })
  assert.equal(luacOk(lua), "")
  const out = runLua(lua)
  assert.match(out, /window_rule\{border_color=rgba\(7aa2f7ff\),match=\{class=\^\(org\\\.gnome\\\.Nautilus\|c\\\+\\\+app\|Steam Game\)\$\},no_shadow=true\}/)
  assert.doesNotMatch(J.generate({}, {}), /window_rule/, "none: no rule")
  assert.equal(J.withSetting({ plainApps: ["mpv"] }, "plainApps", "").plainApps, undefined, "emptied: key gone")
  assert.deepEqual(J.withSetting({ plainApps: ["mpv"] }, "plainApps", "bad;name").plainApps, ["mpv"], "invalid: unchanged")
})

test("unfocused border: the gradient at the chosen opacity, or Omarchy's own at 0", () => {
  const colors = J.parseColors(tokyoNight)
  assert.doesNotMatch(J.generate(colors, {}), /inactive_border|border_inactive/)
  const out = runLua(J.generate(colors, { inactiveBorder: 40 }))
  assert.match(out, /inactive_border=\{angle=45,colors=\{1=rgba\(7aa2f766\)/)
  assert.match(out, /border_inactive=\{angle=45,colors=\{1=rgba\(7aa2f766\)/)
  assert.equal(J.resolveSettings({ preset: "max" }).inactiveBorder, 30)
  assert.equal(J.resolveSettings({ inactiveBorder: 400 }).inactiveBorder, 100)
})

test("battery saver drops only the motion that runs all the time", () => {
  const s = J.resolveSettings({ preset: "max" })
  assert.equal(s.batterySaver, true)
  const saved = J.onBatterySettings(s)
  assert.equal(saved.rotate, false)
  assert.equal(saved.shimmer, false)
  assert.equal(saved.glow, true)
  assert.equal(saved.windowMotion, "popin")
  assert.equal(s.rotate, true, "the original is untouched")
  assert.doesNotMatch(J.generate({}, saved), /borderangle|shadowangle/)
  assert.equal(J.resolveSettings({ batterySaver: "no" }).batterySaver, true, "non-boolean falls back")
})

test("my looks: save, match, apply, delete", () => {
  let entry = { preset: "max", borderSize: 6, palette: "custom", customColors: ["#112233", "#445566"], showIcon: false }
  entry = J.withUserPreset(entry, "  Night\n  mode ")
  assert.deepEqual(J.userPresets(entry), [{ name: "Night mode", look: {
    preset: "max", borderSize: 6, palette: "custom", customColors: ["#112233", "#445566"] } }])
  assert.equal(J.currentUserPreset(entry), "Night mode")

  let other = J.withPreset(entry, "subtle")
  assert.equal(J.currentUserPreset(other), "")
  assert.equal(other.showIcon, false, "showIcon is not part of a look")
  other = J.withUserPresetApplied(other, "Night mode")
  assert.equal(J.currentUserPreset(other), "Night mode")
  assert.equal(J.resolveSettings(other).borderSize, 6)
  assert.deepEqual(J.resolveSettings(other).customColors, ["112233", "445566"])

  assert.equal(J.withUserPreset(entry, "night MODE").userPresets.length, 1, "same name (any case) replaces")
  assert.equal(J.withUserPreset(entry, "   ").userPresets.length, 1, "empty name: unchanged")
  assert.equal(J.withoutUserPreset(entry, "Night mode").userPresets, undefined)

  let full = {}
  for (let i = 0; i < J.USER_PRESETS_MAX; i++) full = J.withUserPreset(full, `look ${i}`)
  assert.equal(J.withUserPreset(full, "one more").userPresets.length, J.USER_PRESETS_MAX, "full: refused")
  assert.equal(J.userPresets({ userPresets: [{ name: "x".repeat(99), look: {} }] })[0].name.length, 24)
  assert.deepEqual(J.userPresets({ userPresets: [null, 5, { name: 3 }, { name: "ok", look: { borderSize: "__proto__", palette: "x" } }] }),
    [{ name: "ok", look: { preset: "juicy" } }], "junk dropped, bad values cleaned")
})

test("saved settings survive disable/enable, cleaned, without showIcon", () => {
  const entry = { id: J.PLUGIN_ID, preset: "max", rounding: 3, showIcon: false, plainApps: ["mpv"], settingsVersion: 1,
    userPresets: [{ name: "a", look: { preset: "subtle" } }], future: "x" }
  const saved = J.savedSettings(entry)
  assert.deepEqual(saved, { preset: "max", rounding: 3, plainApps: ["mpv"], userPresets: [{ name: "a", look: { preset: "subtle" } }] })
  const restored = J.restoredEntry({ id: J.PLUGIN_ID, preset: "juicy", showIcon: true, glow: false }, saved)
  assert.deepEqual(restored, { preset: "max", showIcon: true, rounding: 3, plainApps: ["mpv"],
    userPresets: [{ name: "a", look: { preset: "subtle" } }], settingsVersion: J.SETTINGS_VERSION })
  const hostile = J.restoredEntry({}, { preset: "evil", borderSize: "1; os.exit()", plainApps: "a\"b", palette: "custom",
    customColors: "#zzzzzz #000000", userPresets: "nope", settingsVersion: 99 })
  assert.deepEqual(hostile, { preset: "juicy", settingsVersion: J.SETTINGS_VERSION, palette: "custom" })
  assert.equal(J.generate({}, hostile), J.generate({}, { palette: "aurora" }))
})

test("booleans stored as text are dropped, never turned into false", () => {
  const entry = { preset: "juicy", glow: "true", rotate: "true", shimmer: 1 }
  const restored = J.restoredEntry(entry, entry)
  for (const key of ["glow", "rotate", "shimmer"]) assert.equal(_hasOwn(restored, key), false, key)
  assert.equal(J.resolveSettings(restored).glow, true)
  assert.equal(J.withSetting({}, "glow", "false").glow, undefined)
  assert.equal(J.withSetting({ preset: "subtle" }, "glow", true).glow, true)
})
function _hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k) }

test("huge or hostile list settings are refused quickly", () => {
  const start = Date.now()
  const many = Array.from({ length: 150000 }, (_, i) => `a${i}`)
  assert.equal(J.parsePlainApps(many.join(",")), null)
  assert.equal(J.parsePlainApps(many), null)
  assert.equal(J.parseCustomColors("#112233 ".repeat(100000)), null)
  assert.equal(J.resolveSettings({ plainApps: many, customColors: many }).plainApps.length, 0)
  assert.deepEqual(J.userPresets({ userPresets: many }), [])
  assert.ok(Date.now() - start < 500, `took ${Date.now() - start} ms`)
  assert.equal(J.parsePlainApps(Array.from({ length: 21 }, (_, i) => `x${i}`)), null, "21 apps: refused")
  assert.equal(J.parsePlainApps(Array.from({ length: 20 }, (_, i) => `x${i}`)).length, 20)
})

test("a __proto__ key in the settings changes nothing", () => {
  const entry = JSON.parse('{"preset":"max","__proto__":{"palette":"ocean","glow":false,"plainApps":["evil"]}}')
  const copy = J.entrySettings(entry)
  assert.equal(Object.getPrototypeOf(copy), Object.prototype)
  assert.equal(copy.palette, undefined)
  assert.deepEqual(J.restoredEntry({}, entry), { preset: "max", settingsVersion: J.SETTINGS_VERSION })
})

test("look names are cut at 24 characters, not mid-character", () => {
  const name = J.cleanPresetName("🌈".repeat(30))
  assert.equal(Array.from(name).length, 24)
  assert.doesNotMatch(name, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/, "no lone surrogate")
})

test("liveLua is one valid chunk with the same look, minus window rules", () => {
  const colors = J.parseColors(tokyoNight)
  for (const preset of Object.keys(J.PRESETS))
    for (const settings of [{ preset }, { preset, rotate: false }, { preset, glow: false, plainApps: ["mpv"] }]) {
      const lua = J.liveLua(colors, settings)
      assert.equal(luacOk("return " + lua), "", JSON.stringify(settings))
      assert.doesNotMatch(lua, /window_rule/)
      const out = runLua(lua)
      const file = runLua(J.generate(colors, settings)).split("\n").filter((l) => !l.startsWith("window_rule"))
      for (const line of file) if (line) assert.ok(out.includes(line), `${line} missing live`)
    }
  assert.match(runLua(J.liveLua(colors, { rotate: false })), /animation\{enabled=false,leaf=borderangle\}/)
  assert.match(runLua(J.liveLua(colors, { glow: false })), /animation\{enabled=false,leaf=shadowangle\}/)
  assert.doesNotMatch(J.liveLua(colors, {}), /enabled = false/, "nothing turned off for the full look")
})

test("prism spreads the accent round the colour wheel, in any theme", () => {
  const hue = (hex) => {
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.substr(i, 2), 16) / 255)
    const max = Math.max(r, g, b), d = max - Math.min(r, g, b)
    if (d === 0) return null
    const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
    return (h * 60 + 360) % 360
  }
  for (const accent of ["7aa2f7", "8bc9eb", "ff0000", "808080", "000000", "ffffff"]) {
    const stops = J.gradientStops({ accent }, "prism")
    assert.equal(stops.length, 4, accent)
    assert.equal(stops[0], stops[3], `${accent}: closed loop`)
    for (const hex of stops) assert.match(hex, /^[0-9a-f]{6}$/)
    const hues = stops.slice(0, 3).map(hue)
    assert.ok(hues.every((h) => h !== null), `${accent}: every stop has a hue`)
    for (let i = 1; i < 3; i++) {
      const gap = (hues[i] - hues[0] + 360) % 360
      assert.ok(Math.abs(gap - 120 * i) <= 3, `${accent}: stop ${i} is ${gap} degrees round`)
    }
  }
  assert.equal(J.gradientStops({ accent: "7aa2f7" }, "prism")[0], "7aa2f7", "a colourful accent is kept as is")
  assert.deepEqual(J.gradientStops({ accent: "zz" }, "prism"), J.gradientStops({}, "prism"), "bad accent: the fallback's")
  const lua = J.generate(J.parseColors(tokyoNight), { palette: "prism" })
  assert.equal(luacOk(lua), "")
  assert.match(lua, /"rgba\(7aa2f7ff\)", "rgba\(f77aa2ff\)", "rgba\(a2f77aff\)", "rgba\(7aa2f7ff\)"/)
  assert.equal(luacOk(J.shimmerLua(J.parseColors(tokyoNight), { palette: "prism" }, 0.4)), "")
})
