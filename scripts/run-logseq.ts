// scripts/run-logseq.ts
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import { ensureLogseq, type ChannelName } from "./logseq/ensure-logseq";
import { ensureExternalPluginDir } from "./logseq/preferences";
import {
  getLogseqEnvironmentsRoot,
  getRuntimePaths,
  isRuntimeGraphInitialized,
  writeRuntimeInfo,
  type RuntimeMode,
} from "./logseq/runtime-profile";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const channel: ChannelName = (process.argv[2] as ChannelName) || "legacy";
const mode: "dev" | RuntimeMode = process.argv.includes("--mcp")
  ? "mcp"
  : process.argv.includes("--e2e")
    ? "e2e"
    : "dev";

const runtimePaths = mode === "dev" ? null : getRuntimePaths(rootDir, mode, channel);

const environmentsRoot = getLogseqEnvironmentsRoot(rootDir);
const logseqDir = runtimePaths?.runtimeDir ?? path.join(environmentsRoot, "dev");
const homeDir = runtimePaths?.homeDir ?? path.join(logseqDir, "home");
const xdgDir = runtimePaths?.xdgDir ?? path.join(logseqDir, "xdg");
const graphDir = runtimePaths?.graphDir ?? path.resolve(rootDir, "tests/devgraph");

fs.mkdirSync(homeDir, { recursive: true });
fs.mkdirSync(xdgDir, { recursive: true });
fs.mkdirSync(graphDir, { recursive: true });

/** Only the runtime-info path is needed when persisting init status on close. */
interface RuntimePathsSnapshot {
  runtimeInfoPath: string;
}

interface LaunchContext {
  runtimePaths: RuntimePathsSnapshot | null;
  executablePath: string;
  graphDir: string;
  homeDir: string;
  xdgDir: string;
  channel: ChannelName;
  mode: "dev" | RuntimeMode;
}

function writeLaunchWrapper(logseqDir: string, executablePath: string): string {
  const launchWrapperPath = path.join(logseqDir, "launch-logseq.sh");
  fs.writeFileSync(
    launchWrapperPath,
    `#!/usr/bin/env bash
set -euo pipefail
exec ${JSON.stringify(executablePath)} --no-sandbox --disable-gpu --disable-software-rasterizer "$@"
`,
    { mode: 0o755 },
  );
  return launchWrapperPath;
}

function buildSpawnEnv(appDir: string | null, homeDir: string, xdgDir: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...(appDir ? { APPDIR: appDir } : {}),
    HOME: homeDir,
    XDG_CONFIG_HOME: xdgDir,
  };
}

function logInitializationMode(
  mode: "dev" | RuntimeMode,
  alreadyInitialized: boolean,
  graphDir: string,
  homeDir: string,
): void {
  if (mode === "dev") return;
  if (alreadyInitialized) {
    console.log(
      `[run-logseq] Graph already initialized at ${graphDir}. Launching without graph argument (Logseq will read it from ${homeDir}/.logseq/graphs/)...`,
    );
  } else {
    console.log(
      `[run-logseq] Manual initialization mode (${mode}). Please select the graph directory if prompted: ${graphDir}`,
    );
  }
}

function reportRuntimeStatus(ctx: LaunchContext): void {
  if (!ctx.runtimePaths) return;

  if (isRuntimeGraphInitialized(ctx.homeDir, ctx.graphDir, ctx.channel)) {
    writeRuntimeInfo(ctx.runtimePaths.runtimeInfoPath, {
      executablePath: ctx.executablePath,
      graphDir: ctx.graphDir,
      homeDir: ctx.homeDir,
      xdgDir: ctx.xdgDir,
      initializedAt: new Date().toISOString(),
    });
    console.log(`[run-logseq] ${ctx.mode} graph initialization detected and saved.`);
  } else {
    console.warn(
      `[run-logseq] ${ctx.mode} graph initialization was not detected. Re-run this command and select the graph directory: ${ctx.graphDir}`,
    );
  }
}

function handleLogseqClose(code: number | null, ctx: LaunchContext): void {
  reportRuntimeStatus(ctx);
  console.log(`[run-logseq] Logseq exited with code ${code}`);
  process.exit(code ?? 0);
}

async function main() {
  console.log(`[run-logseq] Setting up Logseq (${channel}) with isolated data in ${logseqDir}...`);

  const result = await ensureLogseq({
    channel,
    configPath: path.resolve(rootDir, "logseq-versions.jsonc"),
    cacheDir: path.resolve(environmentsRoot, "app"),
  });

  const executablePath = result.executablePath;
  const appDir = path.basename(executablePath) === "AppRun" ? path.dirname(executablePath) : null;
  console.log(`[run-logseq] Resolved Logseq executable to: ${executablePath}`);

  const launchPath = writeLaunchWrapper(logseqDir, executablePath);
  ensureExternalPluginDir(homeDir, rootDir);

  const alreadyInitialized = Boolean(runtimePaths) && isRuntimeGraphInitialized(homeDir, graphDir, channel);

  logInitializationMode(mode, alreadyInitialized, graphDir, homeDir);
  console.log(`[run-logseq] Launching Logseq...`);

  const spawnArgs = alreadyInitialized ? [] : [graphDir];
  const logseqProcess = spawn(launchPath, spawnArgs, {
    stdio: "inherit",
    env: buildSpawnEnv(appDir, homeDir, xdgDir),
    cwd: rootDir,
  });

  const ctx: LaunchContext = { runtimePaths, executablePath, graphDir, homeDir, xdgDir, channel, mode };
  logseqProcess.on("close", (code) => handleLogseqClose(code, ctx));

  logseqProcess.on("error", (err) => {
    console.error("[run-logseq] Failed to start Logseq:", err);
    process.exit(1);
  });
}

main().catch((err) => {
  console.error("[run-logseq] Error:", err);
  process.exit(1);
});
