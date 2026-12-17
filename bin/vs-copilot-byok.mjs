#!/usr/bin/env node
// Small operator CLI around lib/sync.mjs: inspect the bridge, run one sync,
// or force the Visual Studio file back to its pre-Magpie state.
import process from "node:process";
import { status, syncOnce } from "../lib/sync.mjs";

const argv = process.argv.slice(2);
const flags = new Set(argv.filter((arg) => arg.startsWith("-")));
const command = argv.find((arg) => !arg.startsWith("-")) || "status";
const asJson = flags.has("--json");

function usage() {
  console.log(`Usage: magpie-vs-copilot-byok <command> [--json]

Commands:
  status    Show the agent state, bridge metadata and Visual Studio BYOK file
  sync      Reconcile the Visual Studio BYOK file with state.json once
  restore   Force-restore the Visual Studio BYOK file from backup
  help      Show this message

Environment overrides:
  MAGPIE_VS_COPILOT_CONFIG_DIR   Directory holding state.json / bridge.json / backup.json
  MAGPIE_VS_COPILOT_STATE_FILE   Agent state written by Magpie
  MAGPIE_VS_COPILOT_BRIDGE_FILE  Bridge metadata
  MAGPIE_VS_COPILOT_BACKUP_FILE  Backup of the BYOK file before the first write
  MAGPIE_VS_COPILOT_BYOK_FILE    Visual Studio's ConfiguredBringYourOwnModel_v2.json`);
}

function printStatus(info) {
  const { state, bridge, backup, target, paths } = info;
  const parts = [];
  parts.push(`state:   ${paths.state}`);
  parts.push(
    state.exists
      ? `         ${state.connected ? `connected, ${state.models} models, customURL ${state.customURL}` : state.valid ? "not connected" : `unreadable${state.error ? ` (${state.error})` : ""}`}${state.model ? `, model ${state.model}` : ""}`
      : "         missing",
  );
  parts.push(`bridge:  ${paths.bridge}${bridge.exists ? bridge.referenceId ? ` (referenceId ${bridge.referenceId})` : "" : " (missing)"}`);
  parts.push(
    `backup:  ${paths.backup}${backup.exists ? (backup.existed === false ? " (target did not exist)" : " (original saved)") : " (missing)"}`,
  );
  parts.push(`target:  ${paths.target}`);
  parts.push(
    target.exists
      ? `         ${target.valid ? `${target.providers} provider(s), ${target.magpieModels} Magpie model(s)${target.userModels ? `, ${target.userModels} added in Visual Studio` : ""}` : "unreadable"}`
      : "         missing",
  );
  console.log(parts.join("\n"));
}

function printResult(result) {
  const detail = Object.entries(result)
    .filter(([key, value]) => key !== "status" && value !== undefined && value !== null)
    .map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`);
  console.log(`${result.status}${detail.length ? ` (${detail.join(", ")})` : ""}`);
}

let exitCode = 0;

switch (command) {
  case "status": {
    const info = status();
    if (asJson) console.log(JSON.stringify(info, null, 2));
    else printStatus(info);
    break;
  }
  case "sync": {
    const result = syncOnce();
    if (asJson) console.log(JSON.stringify(result, null, 2));
    else printResult(result);
    if (result.status === "error") exitCode = 1;
    break;
  }
  case "restore": {
    const result = syncOnce({ disconnect: true });
    if (asJson) console.log(JSON.stringify(result, null, 2));
    else printResult(result);
    if (result.status === "error") exitCode = 1;
    break;
  }
  case "help":
  case "--help":
  case "-h": {
    usage();
    break;
  }
  default: {
    console.error(`Unknown command: ${command}\n`);
    usage();
    exitCode = 2;
  }
}

process.exitCode = exitCode;
