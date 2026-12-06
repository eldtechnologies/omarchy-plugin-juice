// Tests for bin/juice-hook. Run with: node --test tests/
import { test, after } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const here = path.dirname(fileURLToPath(import.meta.url))
const hookScript = path.join(here, "../bin/juice-hook")
const ID = "com.eldtechnologies.juice"
const MARKER = "-- com.eldtechnologies.juice (generated look; harmless if the file is missing)"
const HOOK = 'pcall(require, "hypr.juice")'

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "juice-hook-test-"))
after(() => fs.rmSync(scratch, { recursive: true, force: true }))
let counter = 0
function freshDir() {
  const dir = path.join(scratch, String(counter++))
  fs.mkdirSync(dir)
  // A fake hyprctl that logs its arguments instead of reloading Hyprland.
  fs.mkdirSync(path.join(dir, "bin"))
  fs.writeFileSync(path.join(dir, "bin/hyprctl"), `#!/bin/sh\necho "$@" >> "${dir}/hyprctl.log"\n`, { mode: 0o755 })
  return dir
}

// Runs the script the way the service does: its text through `sh -c`.
function hook(dir, ...args) {
  return spawnSync("sh", ["-c", fs.readFileSync(hookScript, "utf8"), "juice-hook", ...args], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${path.join(dir, "bin")}:${process.env.PATH}` }
  })
}

const backups = (dir) => fs.readdirSync(dir).filter((n) => n.includes(".bak.juice."))
const hooked = (text) => `${text}\n${MARKER}\n${HOOK}\n`

const stock = `-- Add any other personal Hyprland configuration below.
-- o.window("qemu", { workspace = "5" })
`

test("add appends once with a backup; remove restores the file exactly", () => {
  const dir = freshDir()
  const f = path.join(dir, "hyprland.lua")
  fs.writeFileSync(f, stock, { mode: 0o600 })

  assert.equal(hook(dir, "add", f).status, 10, "added")
  assert.equal(fs.readFileSync(f, "utf8"), hooked(stock))
  assert.equal(backups(dir).length, 1)
  assert.equal(fs.readFileSync(path.join(dir, backups(dir)[0]), "utf8"), stock)

  assert.equal(hook(dir, "add", f).status, 0, "already present")
  assert.equal(fs.readFileSync(f, "utf8"), hooked(stock), "idempotent")
  assert.equal(backups(dir).length, 1, "no backup when nothing changes")

  assert.equal(hook(dir, "remove", f).status, 0)
  assert.equal(fs.readFileSync(f, "utf8"), stock)
  assert.equal(fs.statSync(f).mode & 0o777, 0o600)
  assert.equal(backups(dir).length, 2, "remove backs up too")
})

test("remove keeps the user's own blank lines", () => {
  for (const original of [
    "config\n\n",
    "config\n\n\n\n",
    "a\n\n-- user comment\n\n",
    ""
  ]) {
    const dir = freshDir()
    const f = path.join(dir, "hyprland.lua")
    fs.writeFileSync(f, original)
    hook(dir, "add", f)
    hook(dir, "remove", f)
    assert.equal(fs.readFileSync(f, "utf8"), original, JSON.stringify(original))
  }
})

test("add starts on a fresh line when the file has no trailing newline", () => {
  const dir = freshDir()
  const f = path.join(dir, "hyprland.lua")
  fs.writeFileSync(f, "config")
  hook(dir, "add", f)
  assert.equal(fs.readFileSync(f, "utf8"), `config\n\n${MARKER}\n${HOOK}\n`)
  hook(dir, "remove", f)
  assert.equal(fs.readFileSync(f, "utf8"), "config\n")
})

test("remove drops a hook line even without its marker", () => {
  const dir = freshDir()
  const f = path.join(dir, "hyprland.lua")
  fs.writeFileSync(f, `${stock}${HOOK}\n`)
  hook(dir, "remove", f)
  assert.equal(fs.readFileSync(f, "utf8"), stock)
})

test("backups are pruned to the newest five", () => {
  const dir = freshDir()
  const f = path.join(dir, "hyprland.lua")
  fs.writeFileSync(f, stock)
  for (let i = 0; i < 8; i++) {
    hook(dir, "add", f)
    hook(dir, "remove", f)
  }
  assert.equal(backups(dir).length, 5)
  assert.equal(fs.readFileSync(f, "utf8"), stock)
})

test("a fresh backup survives pruning even when the file has an old mtime", () => {
  const dir = freshDir()
  const f = path.join(dir, "hyprland.lua")
  fs.writeFileSync(f, stock)
  for (let i = 0; i < 6; i++) {
    hook(dir, "add", f)
    hook(dir, "remove", f)
  }
  // As if restored from an old backup with cp -p.
  const old = new Date("2020-01-01T00:00:00Z")
  fs.utimesSync(f, old, old)
  fs.writeFileSync(f, "-- restored marker-free content\n")
  fs.utimesSync(f, old, old)
  hook(dir, "add", f)
  const newest = backups(dir).map((n) => fs.readFileSync(path.join(dir, n), "utf8"))
  assert.ok(newest.includes("-- restored marker-free content\n"), "the backup just made is kept")
  assert.equal(backups(dir).length, 5)
})

test("an unwritable hyprland.lua is left alone and gets no backup", { skip: process.getuid() === 0 }, () => {
  const dir = freshDir()
  const f = path.join(dir, "hyprland.lua")
  fs.writeFileSync(f, stock, { mode: 0o444 })
  for (let i = 0; i < 3; i++) assert.equal(hook(dir, "add", f).status, 1)
  assert.equal(backups(dir).length, 0)
  assert.equal(fs.readFileSync(f, "utf8"), stock)
})

test("add and remove write through a symlinked hyprland.lua", () => {
  const dir = freshDir()
  const real = path.join(dir, "dotfiles-hyprland.lua")
  const link = path.join(dir, "hyprland.lua")
  fs.writeFileSync(real, stock)
  fs.symlinkSync(real, link)
  hook(dir, "add", link)
  assert.ok(fs.lstatSync(link).isSymbolicLink())
  assert.equal(fs.readFileSync(real, "utf8"), hooked(stock))
  hook(dir, "remove", link)
  assert.ok(fs.lstatSync(link).isSymbolicLink())
  assert.equal(fs.readFileSync(real, "utf8"), stock)
})

test("a missing hyprland.lua is left alone", () => {
  const dir = freshDir()
  const f = path.join(dir, "hyprland.lua")
  assert.equal(hook(dir, "add", f).status, 11, "no hyprland.lua")
  assert.equal(hook(dir, "remove", f).status, 0)
  assert.equal(fs.existsSync(f), false)
})

test("unknown commands fail with usage", () => {
  const r = hook(freshDir(), "frobnicate")
  assert.equal(r.status, 2)
  assert.match(r.stderr, /usage/)
})

function teardownFixture(shellJsonText) {
  const dir = freshDir()
  const files = {
    shell: path.join(dir, "shell.json"),
    juice: path.join(dir, "juice.lua"),
    hypr: path.join(dir, "hyprland.lua"),
    log: path.join(dir, "hyprctl.log")
  }
  fs.writeFileSync(files.shell, shellJsonText)
  fs.writeFileSync(files.juice, "-- generated\n")
  fs.writeFileSync(files.hypr, hooked(stock))
  const run = () => hook(dir, "teardown", files.shell, files.juice, files.hypr, ID, "0")
  const kept = () => fs.existsSync(files.juice) && fs.readFileSync(files.hypr, "utf8") === hooked(stock) && !fs.existsSync(files.log)
  return { files, run, kept }
}

test("teardown keeps everything while the plugin is enabled", () => {
  const { run, kept } = teardownFixture(JSON.stringify({ version: 1, plugins: [{ id: ID, preset: "max" }] }))
  assert.equal(run().status, 0)
  assert.ok(kept())
})

test("teardown keeps everything when shell.json can't be read (mid-write, broken, missing)", () => {
  for (const text of ["", "{\"version\": 1, \"plugins\": [", "not json"]) {
    const { run, kept } = teardownFixture(text)
    assert.equal(run().status, 0)
    assert.ok(kept(), JSON.stringify(text))
  }
  const { files, run, kept } = teardownFixture("{}")
  fs.rmSync(files.shell)
  run()
  assert.ok(kept(), "missing shell.json")
})

test("teardown removes the file and hook and reloads once the entry is gone", () => {
  const { files, run } = teardownFixture(JSON.stringify({ version: 1, plugins: [{ id: "someone.else" }] }))
  assert.equal(run().status, 0)
  assert.equal(fs.existsSync(files.juice), false)
  assert.equal(fs.readFileSync(files.hypr, "utf8"), stock)
  assert.equal(fs.readFileSync(files.log, "utf8"), "reload\n")
})

test("teardown also treats disabledPlugins as disabled", () => {
  const { files, run } = teardownFixture(JSON.stringify({ version: 1, plugins: [{ id: ID }], disabledPlugins: [ID] }))
  run()
  assert.equal(fs.existsSync(files.juice), false)
  assert.equal(fs.readFileSync(files.hypr, "utf8"), stock)
})

test("teardown keeps everything while the entry is in the bar layout", () => {
  for (const right of [[{ id: "x" }, { id: ID, showIcon: false }], ["x", ID]]) {
    const { run, kept } = teardownFixture(JSON.stringify({ version: 1, bar: { layout: { right } }, plugins: [] }))
    run()
    assert.ok(kept(), JSON.stringify(right))
  }
})

test("teardown ignores the id anywhere else, and odd layout shapes", () => {
  for (const config of [
    { version: 1, bar: { id: ID, layout: { right: [] } }, plugins: [] },
    { version: 1, bar: { layout: "nope" }, plugins: [] },
    { version: 1, bar: { layout: { right: "nope", left: ["other"] } }, plugins: [] },
    { version: 1, note: { id: ID } },
    { version: 1, bar: { layout: { right: [] } }, plugins: [ID] }
  ]) {
    const { files, run } = teardownFixture(JSON.stringify(config))
    run()
    assert.equal(fs.existsSync(files.juice), false, JSON.stringify(config))
  }
})

test("purge always removes the file and hook and reloads", () => {
  const { files } = teardownFixture("{}")
  const dir = path.dirname(files.shell)
  assert.equal(hook(dir, "purge", files.juice, files.hypr).status, 0)
  assert.equal(fs.existsSync(files.juice), false)
  assert.equal(fs.readFileSync(files.hypr, "utf8"), stock)
  assert.equal(fs.readFileSync(files.log, "utf8"), "reload\n")
  assert.equal(hook(dir, "purge", files.juice, files.hypr).status, 0, "idempotent")
})

test("add clears an orphan marker left by a failed append", () => {
  const dir = freshDir()
  const f = path.join(dir, "hyprland.lua")
  fs.writeFileSync(f, `${stock}\n${MARKER}\n`)
  assert.equal(hook(dir, "add", f).status, 10)
  assert.equal(fs.readFileSync(f, "utf8"), hooked(stock))
  assert.equal(backups(dir).length, 1, "one write, one backup")
  hook(dir, "remove", f)
  assert.equal(fs.readFileSync(f, "utf8"), stock)
})

test("remove drops an orphan marker on its own (marker starts with --)", () => {
  const dir = freshDir()
  const f = path.join(dir, "hyprland.lua")
  fs.writeFileSync(f, `${stock}\n${MARKER}\n`)
  assert.equal(hook(dir, "remove", f).status, 0)
  assert.equal(fs.readFileSync(f, "utf8"), stock)
})

test("write replaces juice.lua atomically with the exact text", () => {
  const dir = freshDir()
  const f = path.join(dir, "juice.lua")
  const text = "-- generated\nhl.config({ general = { border_size = 3 } })\n-- 'quotes' \"and\" $dollars `ticks` \\back\n"
  assert.equal(hook(dir, "write", f, text).status, 0)
  assert.equal(fs.readFileSync(f, "utf8"), text)
  assert.equal(fs.statSync(f).mode & 0o777, 0o644)
  const inode = fs.statSync(f).ino
  assert.equal(hook(dir, "write", f, "second\n").status, 0)
  assert.equal(fs.readFileSync(f, "utf8"), "second\n")
  assert.notEqual(fs.statSync(f).ino, inode, "a new inode: temp + rename")
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.startsWith(".juice.lua.tmp.")), [], "no temp files left")
})

test("write clears only its own stale temp files", () => {
  const dir = freshDir()
  const old = new Date(Date.now() - 5 * 60 * 1000)
  for (const name of [".juice.lua.tmp.AbC123", ".juice.lua.tmp.fresh1", ".juice.lua.backup", ".juice.lua.old-v1"])
    fs.writeFileSync(path.join(dir, name), "x")
  for (const name of [".juice.lua.tmp.AbC123", ".juice.lua.backup", ".juice.lua.old-v1"])
    fs.utimesSync(path.join(dir, name), old, old)
  assert.equal(hook(dir, "write", path.join(dir, "juice.lua"), "ok\n").status, 0)
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.startsWith(".juice.lua.")).sort(),
    [".juice.lua.backup", ".juice.lua.old-v1", ".juice.lua.tmp.fresh1"], "stale own temp gone; user files and a fresh temp stay")
})

test("write fails cleanly when the folder is missing", () => {
  const dir = freshDir()
  assert.notEqual(hook(dir, "write", path.join(dir, "nope", "juice.lua"), "x").status, 0)
})

test("save creates a private folder and writes the settings privately", () => {
  const dir = freshDir()
  const f = path.join(dir, "state", ID, "settings.json")
  const text = '{\n  "preset": "max"\n}\n'
  assert.equal(hook(dir, "save", f, text).status, 0)
  assert.equal(fs.readFileSync(f, "utf8"), text)
  assert.equal(fs.statSync(f).mode & 0o777, 0o600)
  assert.equal(fs.statSync(path.dirname(f)).mode & 0o777, 0o700)
  assert.equal(hook(dir, "save", f, "{}\n").status, 0, "again, into the existing folder")
  assert.equal(fs.readFileSync(f, "utf8"), "{}\n")
  assert.deepEqual(fs.readdirSync(path.dirname(f)), ["settings.json"], "no temp files left")
})

function savedFixture() {
  const { files } = teardownFixture(JSON.stringify({ version: 1, plugins: [] }))
  const dir = path.dirname(files.shell)
  const saved = path.join(dir, "state", ID, "settings.json")
  const pluginDir = path.join(dir, "plugin")
  fs.mkdirSync(path.dirname(saved), { recursive: true })
  fs.writeFileSync(saved, "{}\n")
  fs.mkdirSync(pluginDir)
  fs.writeFileSync(path.join(pluginDir, "manifest.json"), "{}")
  const run = () => hook(dir, "teardown", files.shell, files.juice, files.hypr, ID, "0", saved, pluginDir)
  return { files, saved, pluginDir, run }
}

test("teardown keeps the saved settings when the plugin is only disabled", () => {
  const { files, saved, run } = savedFixture()
  assert.equal(run().status, 0)
  assert.equal(fs.existsSync(files.juice), false, "still tore down the look")
  assert.ok(fs.existsSync(saved))
})

test("teardown deletes the saved settings once the plugin is removed", () => {
  const { saved, pluginDir, run } = savedFixture()
  fs.rmSync(pluginDir, { recursive: true })
  assert.equal(run().status, 0)
  assert.equal(fs.existsSync(saved), false)
  assert.equal(fs.existsSync(path.dirname(saved)), false, "and its folder")
})

test("teardown keeps the saved settings while the plugin is enabled, even if removed", () => {
  const { files, saved, pluginDir } = savedFixture()
  fs.writeFileSync(files.shell, JSON.stringify({ version: 1, plugins: [{ id: ID }] }))
  fs.rmSync(pluginDir, { recursive: true })
  const dir = path.dirname(files.shell)
  hook(dir, "teardown", files.shell, files.juice, files.hypr, ID, "0", saved, pluginDir)
  assert.ok(fs.existsSync(saved))
})

test("save tightens an existing folder and refuses a symlinked one", () => {
  const dir = freshDir()
  const state = path.join(dir, "state")
  fs.mkdirSync(state, { mode: 0o755 })
  assert.equal(hook(dir, "save", path.join(state, "settings.json"), "{}\n").status, 0)
  assert.equal(fs.statSync(state).mode & 0o777, 0o700)

  const elsewhere = path.join(dir, "elsewhere")
  fs.mkdirSync(elsewhere)
  fs.symlinkSync(elsewhere, path.join(dir, "linked"))
  const r = hook(dir, "save", path.join(dir, "linked", "settings.json"), "{}\n")
  assert.notEqual(r.status, 0)
  assert.deepEqual(fs.readdirSync(elsewhere), [], "nothing written through the link")
})

test("teardown keeps the saved settings when it isn't told the plugin folder", () => {
  const { files, saved } = savedFixture()
  const dir = path.dirname(files.shell)
  hook(dir, "teardown", files.shell, files.juice, files.hypr, ID, "0", saved, "")
  assert.ok(fs.existsSync(saved))
})

test("teardown deletes nothing through a symlinked settings folder", () => {
  const { files, saved, pluginDir } = savedFixture()
  const dir = path.dirname(files.shell)
  const real = path.dirname(saved)
  const linked = path.join(dir, "linked")
  fs.symlinkSync(real, linked)
  fs.rmSync(pluginDir, { recursive: true })
  hook(dir, "teardown", files.shell, files.juice, files.hypr, ID, "0", path.join(linked, "settings.json"), pluginDir)
  assert.ok(fs.existsSync(saved), "the file behind the link is kept")
  assert.ok(fs.lstatSync(linked).isSymbolicLink())
})
