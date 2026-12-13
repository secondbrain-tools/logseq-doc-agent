import fs from "node:fs/promises";
import path from "node:path";
import type { ChannelName } from "../../../scripts/logseq/ensure-logseq";
import { primeGraphSelection } from "../../../scripts/logseq/graph-bootstrap";
import { ensureExternalPluginDir } from "../../../scripts/logseq/preferences";
import {
  getRuntimePaths,
  isRuntimeGraphInitialized,
  writeRuntimeInfo,
} from "../../../scripts/logseq/runtime-profile";
import { seedGraphTemplateFromPages } from "../../../scripts/logseq/graph-template-seeder";

interface E2eRuntimeDirs {
  runtimeDir: string;
  graphDir: string;
  homeDir: string;
  xdgDir: string;
}

async function ensureRuntimeDirs(dirs: E2eRuntimeDirs): Promise<void> {
  await fs.mkdir(dirs.graphDir, { recursive: true });
  await fs.mkdir(dirs.runtimeDir, { recursive: true });
  await fs.mkdir(dirs.homeDir, { recursive: true });
  await fs.mkdir(dirs.xdgDir, { recursive: true });
}

function assertGraphInitialized(homeDir: string, graphDir: string, channel: ChannelName): void {
  if (isRuntimeGraphInitialized(homeDir, graphDir, channel)) return;
  const initCommand =
    channel === "db" ? "npm run start:e2e:init:db" : "npm run start:e2e:init:legacy";
  throw new Error(
    `${channel.toUpperCase()} e2e graph is not initialized at ${graphDir}. Run: ${initCommand}`,
  );
}

async function seedMarkerExists(seededMarker: string): Promise<boolean> {
  try {
    await fs.access(seededMarker);
    return true;
  } catch {
    return false;
  }
}

async function primeGraphSelectionLogged(
  executablePath: string,
  dirs: Pick<E2eRuntimeDirs, "graphDir" | "homeDir" | "xdgDir">,
): Promise<void> {
  try {
    await primeGraphSelection({
      executablePath,
      graphDir: dirs.graphDir,
      homeDir: dirs.homeDir,
      xdgDir: dirs.xdgDir,
    });
  } catch (err) {
    console.warn(
      "primeGraphSelection failed (graph may already be registered or UI language mismatch):",
      (err as Error).message,
    );
  }
}

async function seedGraphOnce(
  channel: ChannelName,
  executablePath: string,
  dirs: E2eRuntimeDirs,
  graphTemplateDir: string,
): Promise<void> {
  const seededMarker = path.join(dirs.runtimeDir, ".graph-seeded");
  if (await seedMarkerExists(seededMarker)) {
    console.log(`${channel} test graph already primed and seeded — skipping.`);
    return;
  }

  await primeGraphSelectionLogged(executablePath, dirs);

  console.log(`Seeding ${channel} test graph from template pages via the Logseq API...`);
  await seedGraphTemplateFromPages({
    executablePath,
    graphDir: dirs.graphDir,
    homeDir: dirs.homeDir,
    xdgDir: dirs.xdgDir,
    templateDir: graphTemplateDir,
    openGraph: true,
  });
  await fs.writeFile(seededMarker, new Date().toISOString());
}

export default async function globalSetup() {
  const channel = (process.env.LOGSEQ_CHANNEL as ChannelName) || "legacy";
  const { runtimeDir, graphDir, homeDir, xdgDir, runtimeInfoPath } = getRuntimePaths(
    path.resolve("."),
    "e2e",
    channel,
  );
  const graphTemplateDir = path.resolve("tests/graph-template");

  console.log(`Preparing ${channel} e2e runtime at ${runtimeDir}...`);
  await ensureRuntimeDirs({ runtimeDir, graphDir, homeDir, xdgDir });
  assertGraphInitialized(homeDir, graphDir, channel);

  const executablePath = process.env.LOGSEQ_EXECUTABLE;

  if (!executablePath) {
    console.warn("LOGSEQ_EXECUTABLE is not set. Skipping Electron runtime config generation.");
    return;
  }

  ensureExternalPluginDir(homeDir, path.resolve("."));

  // Prime graph selection + seed template pages ONLY once.
  // Re-running changes block UUIDs which breaks chatlog ID remapping.
  await seedGraphOnce(channel, executablePath, { runtimeDir, graphDir, homeDir, xdgDir }, graphTemplateDir);

  writeRuntimeInfo(runtimeInfoPath, {
    executablePath,
    graphDir,
    homeDir,
    xdgDir,
    initializedAt: new Date().toISOString(),
  });
}
