#!/usr/bin/env node
// Create, list and restore refusal-purge config/rules/boost snapshots.
// Usage: node scripts/snapshot.mjs <create|list|restore> [--workspace <dir>] [--home <dir>]
//        [--name <name>] [--id <id>] [--global] [--json]

import os from "node:os"
import path from "node:path"
import { createSnapshot, listSnapshots, restoreSnapshot } from "../runtime/snapshot.ts"

const USAGE =
  "Usage: node scripts/snapshot.mjs <create|list|restore> [--workspace <dir>] [--home <dir>] [--name <name>] [--id <id>] [--global] [--json]"
const ACTIONS = new Set(["create", "list", "restore"])
const VALUE_OPTIONS = new Set(["--workspace", "--home", "--name", "--id"])

const argv = process.argv.slice(2)

function argError(message) {
  console.error("snapshot: " + message)
  console.error(USAGE)
  process.exit(2)
}

function oneLine(message) {
  return String(message ?? "")
    .replace(/\s*\r?\n\s*/g, " ")
    .trim()
}

function opError(error) {
  console.error("snapshot: " + oneLine(error?.message ?? error))
  process.exit(1)
}

const opts = {
  action: "",
  workspace: "",
  home: "",
  name: "",
  id: "",
  restoreGlobal: false,
  asJson: false,
  help: false,
}

for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]
  if (arg === "--json") {
    opts.asJson = true
  } else if (arg === "--global") {
    opts.restoreGlobal = true
  } else if (arg === "--help" || arg === "-h") {
    opts.help = true
  } else if (VALUE_OPTIONS.has(arg)) {
    const value = argv[i + 1]
    if (value === undefined || value === "" || value.startsWith("--")) argError(`missing value for ${arg}`)
    i++
    if (arg === "--workspace") opts.workspace = value
    else if (arg === "--home") opts.home = value
    else if (arg === "--name") opts.name = value
    else opts.id = value
  } else if (arg.startsWith("--workspace=")) {
    opts.workspace = arg.slice("--workspace=".length)
    if (!opts.workspace) argError("missing value for --workspace")
  } else if (arg.startsWith("--home=")) {
    opts.home = arg.slice("--home=".length)
    if (!opts.home) argError("missing value for --home")
  } else if (arg.startsWith("--name=")) {
    opts.name = arg.slice("--name=".length)
    if (!opts.name) argError("missing value for --name")
  } else if (arg.startsWith("--id=")) {
    opts.id = arg.slice("--id=".length)
    if (!opts.id) argError("missing value for --id")
  } else if (arg.startsWith("-")) {
    argError(`unknown option: ${arg}`)
  } else if (!opts.action) {
    if (!ACTIONS.has(arg)) argError(`unknown action: ${arg} (expected create, list or restore)`)
    opts.action = arg
  } else {
    argError(`unexpected argument: ${arg}`)
  }
}

if (opts.help) {
  console.log(USAGE)
  console.log("Create, list and restore refusal-purge config/rules/boost snapshots.")
  process.exit(0)
}
if (!opts.action) argError("missing action (create, list or restore)")

const workspace = opts.workspace ? path.resolve(opts.workspace) : process.cwd()
const home = opts.home ? path.resolve(opts.home) : os.homedir()

try {
  if (opts.action === "create") {
    const result = createSnapshot({
      workspaceDir: workspace,
      homeDir: home,
      name: opts.name || undefined,
    })
    const out = {
      action: "create",
      id: result.id,
      dir: result.dir,
      files: result.manifest.files.length,
      manifest: result.manifest,
    }
    if (opts.asJson) {
      console.log(JSON.stringify(out, null, 2))
    } else {
      console.log(`created ${result.id} (${out.files} files)`)
      console.log(`dir: ${result.dir}`)
    }
  } else if (opts.action === "list") {
    const snapshots = listSnapshots(workspace)
    if (opts.asJson) {
      console.log(JSON.stringify({ action: "list", snapshots }, null, 2))
    } else if (snapshots.length === 0) {
      console.log("no snapshots")
    } else {
      for (const snap of snapshots) {
        console.log(
          `${snap.id}  ${snap.createdAt}  ${snap.files} files${snap.name ? `  name=${snap.name}` : ""}`,
        )
      }
    }
  } else {
    if (!opts.id) argError("missing --id for restore")
    const result = restoreSnapshot({
      workspaceDir: workspace,
      snapshotId: opts.id,
      homeDir: home,
      restoreGlobal: opts.restoreGlobal,
    })
    if (opts.asJson) {
      console.log(JSON.stringify({ action: "restore", snapshotId: opts.id, restored: result.restored }, null, 2))
    } else if (result.restored.length === 0) {
      console.log("nothing restored")
    } else {
      for (const rel of result.restored) console.log(`restored ${rel}`)
    }
  }
} catch (error) {
  opError(error)
}
