#!/usr/bin/env node

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import extract from "extract-zip";

export type ChannelName = "legacy" | "db";
type SupportedPlatform = "linux" | "darwin";
type SupportedArch = "x64" | "arm64";
type PlatformKey = `${SupportedPlatform}-${SupportedArch}`;
type Strategy = "appimage" | "zip";

interface SharedChannelConfig {
  repo?: string;
  strategyOverrides?: Partial<Record<PlatformKey, Strategy>>;
  assetNameOverrides?: Partial<Record<PlatformKey, string>>;
  binaryRelativePathOverrides?: Partial<Record<PlatformKey, string>>;
  workflowArtifactNameIncludesOverrides?: Partial<Record<PlatformKey, string>>;
}

interface ReleaseChannelConfig extends SharedChannelConfig {
  source?: "release";
  tag: string;
}

interface WorkflowChannelConfig extends SharedChannelConfig {
  source: "workflow";
  workflow: string;
}

interface LocalChannelConfig extends SharedChannelConfig {
  source: "local";
  directory: string;
}

type ChannelConfig = ReleaseChannelConfig | WorkflowChannelConfig | LocalChannelConfig;
type SetupConfig = Record<ChannelName, ChannelConfig>;

interface WorkflowRunSummary {
  id: number;
  head_sha: string;
  created_at: string;
  html_url: string;
}

interface WorkflowArtifactSummary {
  id: number;
  name: string;
  archive_download_url: string;
  expired: boolean;
}

interface ParsedArgs {
  channel: ChannelName;
  configPath: string;
  cacheDir: string;
}

function requireSupportedPlatform(platform: string): SupportedPlatform {
  if (platform === "linux" || platform === "darwin") {
    return platform;
  }
  throw new Error(
    `Unsupported platform: ${platform}. This script currently supports linux and darwin.`,
  );
}

function requireSupportedArch(arch: string): SupportedArch {
  if (arch === "x64" || arch === "arm64") {
    return arch;
  }
  throw new Error(
    `Unsupported architecture: ${arch}. This script currently supports x64 and arm64.`,
  );
}

function detectTarget(): {
  platform: SupportedPlatform;
  arch: SupportedArch;
  key: PlatformKey;
} {
  const platform = requireSupportedPlatform(os.platform());
  const arch = requireSupportedArch(os.arch());

  return {
    platform,
    arch,
    key: `${platform}-${arch}` as PlatformKey,
  };
}

async function loadConfig(configPath: string): Promise<SetupConfig> {
  const raw = await fsp.readFile(configPath, "utf8");
  return JSON.parse(stripJsonComments(raw)) as SetupConfig;
}

interface StripJsonState {
  result: string;
  inString: boolean;
  stringDelimiter: string;
  escaping: boolean;
  inLineComment: boolean;
  inBlockComment: boolean;
}

/** Consumes one char inside a line comment; ends the comment at a newline. Returns extra advance. */
function handleLineCommentChar(state: StripJsonState, char: string): number {
  if (char === "\n") {
    state.inLineComment = false;
    state.result += char;
  }
  return 0;
}

/** Consumes one char inside a block comment; ends it at a closing delimiter. Returns extra advance. */
function handleBlockCommentChar(state: StripJsonState, char: string, next: string): number {
  if (char === "*" && next === "/") {
    state.inBlockComment = false;
    return 1;
  }
  return 0;
}

/** Consumes one char inside a string literal, tracking escapes. Returns extra advance. */
function handleStringChar(state: StripJsonState, char: string): number {
  state.result += char;
  if (state.escaping) {
    state.escaping = false;
    return 0;
  }
  if (char === "\\") {
    state.escaping = true;
    return 0;
  }
  if (char === state.stringDelimiter) {
    state.inString = false;
    state.stringDelimiter = "";
  }
  return 0;
}

/** Detects the start of a // or /* comment. Returns extra advance, or null when not a comment. */
function handleCommentStart(state: StripJsonState, char: string, next: string): number | null {
  if (char !== "/") {
    return null;
  }
  if (next === "/") {
    state.inLineComment = true;
    return 1;
  }
  if (next === "*") {
    state.inBlockComment = true;
    return 1;
  }
  return null;
}

/** Detects the start of a quoted string. Returns extra advance, or null when not a quote. */
function handleStringStart(state: StripJsonState, char: string): number | null {
  if (char !== '"' && char !== "'") {
    return null;
  }
  state.inString = true;
  state.stringDelimiter = char;
  state.result += char;
  return 0;
}

/** Consumes one char outside comments and strings. Returns extra advance. */
function handlePlainChar(state: StripJsonState, char: string, next: string): number {
  const commentAdvance = handleCommentStart(state, char, next);
  if (commentAdvance !== null) {
    return commentAdvance;
  }
  const stringAdvance = handleStringStart(state, char);
  if (stringAdvance !== null) {
    return stringAdvance;
  }
  state.result += char;
  return 0;
}

/** Consumes one char according to the current strip state. Returns extra advance (0 or 1). */
function stepStripChar(state: StripJsonState, char: string, next: string): number {
  if (state.inLineComment) {
    return handleLineCommentChar(state, char);
  }
  if (state.inBlockComment) {
    return handleBlockCommentChar(state, char, next);
  }
  if (state.inString) {
    return handleStringChar(state, char);
  }
  return handlePlainChar(state, char, next);
}

function stripJsonComments(input: string): string {
  const state: StripJsonState = {
    result: "",
    inString: false,
    stringDelimiter: "",
    escaping: false,
    inLineComment: false,
    inBlockComment: false,
  };

  for (let i = 0; i < input.length; i += 1) {
    i += stepStripChar(state, input[i], input[i + 1]);
  }

  return state.result;
}

function defaultStrategy(platform: SupportedPlatform): Strategy {
  return platform === "linux" ? "appimage" : "zip";
}

const DEFAULT_ASSET_NAMES: Record<string, (arch: SupportedArch, tag: string) => string> = {
  "linux-appimage": (arch, tag) => `Logseq-linux-${arch}-${tag}.AppImage`,
  "linux-zip": (arch, tag) => `Logseq-linux-${arch}-${tag}.zip`,
  "darwin-zip": (arch, tag) => `Logseq-darwin-${arch}-${tag}.zip`,
};

function defaultAssetName(input: {
  platform: SupportedPlatform;
  arch: SupportedArch;
  tag: string;
  strategy: Strategy;
}): string {
  const { platform, arch, tag, strategy } = input;
  const pattern = DEFAULT_ASSET_NAMES[`${platform}-${strategy}`];
  if (!pattern) {
    throw new Error(
      `No default asset pattern for ${platform}/${arch}/${strategy}. Use assetNameOverrides.`,
    );
  }
  return pattern(arch, tag);
}

const DEFAULT_BINARY_RELATIVE_PATHS: Record<string, (assetName: string) => string> = {
  "linux-appimage": (assetName) => assetName,
  "darwin-zip": () => "Logseq.app/Contents/MacOS/Logseq",
};

function defaultBinaryRelativePath(input: {
  platform: SupportedPlatform;
  strategy: Strategy;
  assetName: string;
}): string {
  const { platform, strategy, assetName } = input;
  const resolver = DEFAULT_BINARY_RELATIVE_PATHS[`${platform}-${strategy}`];
  if (!resolver) {
    throw new Error(
      `No default binary path for ${platform}/${strategy}. Use binaryRelativePathOverrides.`,
    );
  }
  return resolver(assetName);
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await fsp.access(p, fs.constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function downloadFile(url: string, destination: string): Promise<void> {
  const response = await fetch(url, { redirect: "follow" });

  if (!response.ok || !response.body) {
    throw new Error(`Download failed: ${response.status} ${response.statusText} for ${url}`);
  }

  await fsp.mkdir(path.dirname(destination), { recursive: true });

  const nodeStream = Readable.fromWeb(response.body as globalThis.ReadableStream);
  await pipeline(nodeStream, fs.createWriteStream(destination));
}

async function sha256File(filePath: string): Promise<string> {
  const hash = crypto.createHash("sha256");
  await pipeline(fs.createReadStream(filePath), hash);
  return hash.digest("hex");
}

async function runAppImageExtract(appImagePath: string, targetDir: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(appImagePath, ["--appimage-extract"], {
      cwd: targetDir,
      stdio: "inherit",
      env: {
        ...process.env,
      },
    });

    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(
        new Error(
          `AppImage extraction failed for ${appImagePath} with exit code ${code ?? "unknown"}`,
        ),
      );
    });
  });
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "logseq-doc-agent",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    redirect: "follow",
  });

  if (!response.ok) {
    throw new Error(
      `GitHub API request failed: ${response.status} ${response.statusText} for ${url}`,
    );
  }

  return (await response.json()) as T;
}

async function listFilesRecursive(dir: string): Promise<string[]> {
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFilesRecursive(fullPath)));
      continue;
    }
    files.push(fullPath);
  }

  return files;
}

function getPlatformAliases(platform: SupportedPlatform) {
  return platform === "linux" ? ["linux"] : ["darwin", "mac", "macos", "osx"];
}

function getArchAliases(arch: SupportedArch) {
  return arch === "x64" ? ["x64", "amd64", "x86_64"] : ["arm64", "aarch64"];
}

function scoreForAliases(normalizedName: string, aliases: string[], weight: number): number {
  for (const alias of aliases) {
    if (normalizedName.includes(alias)) {
      return weight;
    }
  }
  return 0;
}

function scoreNameForTarget(name: string, platform: SupportedPlatform, arch: SupportedArch) {
  const normalized = name.toLowerCase();
  return (
    scoreForAliases(normalized, getPlatformAliases(platform), 10) +
    scoreForAliases(normalized, getArchAliases(arch), 5)
  );
}

async function findMatchingFiles(
  dir: string,
  predicate: (filePath: string) => boolean,
): Promise<string[]> {
  if (!(await fileExists(dir))) {
    return [];
  }
  const files = await listFilesRecursive(dir);
  return files.filter(predicate);
}

async function findExplicitOverrideCandidate(
  rootDir: string,
  key: PlatformKey,
  cfg: SharedChannelConfig,
): Promise<string | null> {
  const explicitRelativePath = cfg.binaryRelativePathOverrides?.[key];
  if (!explicitRelativePath) {
    return null;
  }
  const explicitPath = path.join(rootDir, explicitRelativePath);
  return (await fileExists(explicitPath)) ? explicitPath : null;
}

async function findLinuxAppImageCandidate(
  rootDir: string,
  platform: SupportedPlatform,
  arch: SupportedArch,
): Promise<string | null> {
  const appImages = await findMatchingFiles(rootDir, (filePath) => filePath.endsWith(".AppImage"));
  if (appImages.length === 0) {
    return null;
  }
  appImages.sort(
    (a, b) =>
      scoreNameForTarget(path.basename(b), platform, arch) -
      scoreNameForTarget(path.basename(a), platform, arch),
  );
  return appImages[0];
}

async function findMacExecutableCandidate(rootDir: string): Promise<string | null> {
  const macExecutables = await findMatchingFiles(rootDir, (filePath) =>
    filePath.endsWith(path.join("Logseq.app", "Contents", "MacOS", "Logseq")),
  );
  return macExecutables.length > 0 ? macExecutables[0] : null;
}

async function findPlatformExecutableCandidate(
  rootDir: string,
  platform: SupportedPlatform,
  arch: SupportedArch,
): Promise<string | null> {
  if (platform === "linux") {
    return findLinuxAppImageCandidate(rootDir, platform, arch);
  }
  if (platform === "darwin") {
    return findMacExecutableCandidate(rootDir);
  }
  return null;
}

async function findZipFallbackCandidate(
  rootDir: string,
  platform: SupportedPlatform,
  strategy: Strategy,
): Promise<string | null> {
  if (strategy !== "zip") {
    return null;
  }
  const fallbackRelativePath = defaultBinaryRelativePath({
    platform,
    strategy,
    assetName: "artifact.zip",
  });
  const fallbackPath = path.join(rootDir, fallbackRelativePath);
  return (await fileExists(fallbackPath)) ? fallbackPath : null;
}

async function findExecutableCandidate(input: {
  rootDir: string;
  platform: SupportedPlatform;
  arch: SupportedArch;
  key: PlatformKey;
  strategy: Strategy;
  cfg: SharedChannelConfig;
}): Promise<string | null> {
  const { rootDir, platform, arch, key, strategy, cfg } = input;

  const explicitPath = await findExplicitOverrideCandidate(rootDir, key, cfg);
  if (explicitPath) {
    return explicitPath;
  }

  const platformCandidate = await findPlatformExecutableCandidate(rootDir, platform, arch);
  if (platformCandidate) {
    return platformCandidate;
  }

  return findZipFallbackCandidate(rootDir, platform, strategy);
}

async function extractZipArchivesUntilExecutable(input: {
  rootDir: string;
  platform: SupportedPlatform;
  arch: SupportedArch;
  key: PlatformKey;
  strategy: Strategy;
  cfg: SharedChannelConfig;
}): Promise<string | null> {
  const { rootDir, platform, arch, key, strategy, cfg } = input;

  const explicitAssetName = cfg.assetNameOverrides?.[key];
  const zipCandidates = await findMatchingFiles(rootDir, (filePath) => {
    if (!filePath.endsWith(".zip")) return false;
    if (path.basename(filePath).startsWith("_workflow-artifact")) return false;
    if (explicitAssetName) return path.basename(filePath) === explicitAssetName;
    return true;
  });

  zipCandidates.sort(
    (a, b) =>
      scoreNameForTarget(path.basename(b), platform, arch) -
      scoreNameForTarget(path.basename(a), platform, arch),
  );

  for (const zipCandidate of zipCandidates) {
    const extractDir = path.join(rootDir, "__inner__", path.basename(zipCandidate, ".zip"));
    await fsp.mkdir(extractDir, { recursive: true });
    await extract(zipCandidate, { dir: extractDir });

    const executablePath = await findExecutableCandidate({
      rootDir: extractDir,
      platform,
      arch,
      key,
      strategy,
      cfg,
    });

    if (executablePath) {
      return executablePath;
    }
  }

  return null;
}

async function materializeAppImageExecutable(input: {
  appImagePath: string;
  cacheDir: string;
  channel: ChannelName;
  key: PlatformKey;
}): Promise<string> {
  const { appImagePath, cacheDir, channel, key } = input;
  const digest = await sha256File(appImagePath);
  const baseName = path.basename(appImagePath, ".AppImage");
  const extractionRoot = path.join(
    cacheDir,
    channel,
    "appimage",
    key,
    `${baseName}-${digest.slice(0, 16)}`,
  );
  const metadataPath = path.join(extractionRoot, ".appimage-source.json");
  const appRunPath = path.join(extractionRoot, "squashfs-root", "AppRun");

  if ((await fileExists(appRunPath)) && (await fileExists(metadataPath))) {
    return appRunPath;
  }

  await fsp.rm(extractionRoot, { recursive: true, force: true });
  await fsp.mkdir(extractionRoot, { recursive: true });

  console.error(
    `[setup-logseq] extracting AppImage ${path.basename(appImagePath)} -> ${extractionRoot}`,
  );
  await runAppImageExtract(appImagePath, extractionRoot);

  if (!(await fileExists(appRunPath))) {
    throw new Error(
      `Expected AppRun not found after extracting ${appImagePath} into ${extractionRoot}`,
    );
  }

  await fsp.chmod(appRunPath, 0o755).catch(() => {});
  await fsp.writeFile(
    metadataPath,
    JSON.stringify(
      {
        appImagePath,
        sha256: digest,
        extractedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );

  return appRunPath;
}

async function fetchLatestWorkflowRun(repo: string, workflow: string): Promise<WorkflowRunSummary> {
  const runs = await fetchJson<{ workflow_runs: WorkflowRunSummary[] }>(
    `https://api.github.com/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/runs?status=success&per_page=20`,
  );

  const run = runs.workflow_runs.find((candidate) => Boolean(candidate.id));
  if (!run) {
    throw new Error(`No successful workflow run found for ${repo}/${workflow}`);
  }

  return run;
}

async function fetchWorkflowArtifacts(
  repo: string,
  runId: number,
): Promise<WorkflowArtifactSummary[]> {
  const response = await fetchJson<{ artifacts: WorkflowArtifactSummary[] }>(
    `https://api.github.com/repos/${repo}/actions/runs/${runId}/artifacts?per_page=100`,
  );
  return response.artifacts.filter((artifact) => !artifact.expired);
}

function findExplicitWorkflowArtifact(input: {
  artifacts: WorkflowArtifactSummary[];
  key: PlatformKey;
  cfg: SharedChannelConfig;
}): WorkflowArtifactSummary | undefined {
  const explicitNeedle = input.cfg.workflowArtifactNameIncludesOverrides?.[input.key];
  if (!explicitNeedle) {
    return undefined;
  }
  return input.artifacts.find((artifact) => artifact.name.includes(explicitNeedle));
}

function chooseWorkflowArtifact(input: {
  artifacts: WorkflowArtifactSummary[];
  platform: SupportedPlatform;
  arch: SupportedArch;
  key: PlatformKey;
  cfg: SharedChannelConfig;
}): WorkflowArtifactSummary {
  const { artifacts, platform, arch, key, cfg } = input;

  const explicitMatch = findExplicitWorkflowArtifact({ artifacts, key, cfg });
  if (explicitMatch) {
    return explicitMatch;
  }

  const ranked = [...artifacts].sort(
    (a, b) =>
      scoreNameForTarget(b.name, platform, arch) - scoreNameForTarget(a.name, platform, arch),
  );
  const best = ranked[0];
  if (!best) {
    throw new Error("Workflow run produced no downloadable artifacts.");
  }

  return best;
}

function resolveReleaseStrategy(input: {
  platform: SupportedPlatform;
  key: PlatformKey;
  cfg: Pick<SharedChannelConfig, "strategyOverrides">;
}): Strategy {
  return input.cfg.strategyOverrides?.[input.key] ?? defaultStrategy(input.platform);
}

function resolveReleaseAssetName(
  input: {
    platform: SupportedPlatform;
    key: PlatformKey;
    cfg: SharedChannelConfig & { tag: string };
  },
  strategy: Strategy,
): string {
  return (
    input.cfg.assetNameOverrides?.[input.key] ??
    defaultAssetName({
      platform: input.platform,
      arch: input.key.endsWith("arm64") ? "arm64" : "x64",
      tag: input.cfg.tag,
      strategy,
    })
  );
}

function resolveReleaseBinaryRelativePath(
  input: {
    platform: SupportedPlatform;
    key: PlatformKey;
    cfg: Pick<SharedChannelConfig, "binaryRelativePathOverrides">;
  },
  strategy: Strategy,
  assetName: string,
): string {
  return (
    input.cfg.binaryRelativePathOverrides?.[input.key] ??
    defaultBinaryRelativePath({
      platform: input.platform,
      strategy,
      assetName,
    })
  );
}

function resolveReleaseNames(input: {
  platform: SupportedPlatform;
  key: PlatformKey;
  cfg: SharedChannelConfig & { tag: string };
}): {
  strategy: Strategy;
  assetName: string;
  binaryRelativePath: string;
} {
  const strategy = resolveReleaseStrategy(input);
  const assetName = resolveReleaseAssetName(input, strategy);
  const binaryRelativePath = resolveReleaseBinaryRelativePath(input, strategy, assetName);
  return { strategy, assetName, binaryRelativePath };
}

async function downloadReleaseAsset(input: {
  installDir: string;
  channel: ChannelName;
  cfg: SharedChannelConfig & { tag: string };
  assetName: string;
}): Promise<string> {
  const { installDir, channel, cfg, assetName } = input;
  const repo = cfg.repo ?? "logseq/logseq";
  const assetUrl = `https://github.com/${repo}/releases/download/${encodeURIComponent(
    cfg.tag,
  )}/${encodeURIComponent(assetName)}`;
  const downloadedAssetPath = path.join(installDir, assetName);

  if (await fileExists(downloadedAssetPath)) {
    console.error(`[setup-logseq] using cached asset ${downloadedAssetPath}`);
    return downloadedAssetPath;
  }

  console.error(`[setup-logseq] downloading ${channel}:${cfg.tag} -> ${assetName}`);
  await downloadFile(assetUrl, downloadedAssetPath);
  return downloadedAssetPath;
}

async function unpackReleaseAsset(input: {
  downloadedAssetPath: string;
  installDir: string;
  assetName: string;
  strategy: Strategy;
}): Promise<void> {
  if (input.strategy === "zip") {
    console.error(`[setup-logseq] extracting ${input.assetName}`);
    await extract(input.downloadedAssetPath, { dir: input.installDir });
  } else if (input.strategy === "appimage") {
    await fsp.chmod(input.downloadedAssetPath, 0o755);
  }
}

async function verifyInstalledExecutable(executablePath: string, key: PlatformKey): Promise<void> {
  if (await fileExists(executablePath)) {
    return;
  }
  throw new Error(
    `Expected executable not found after install: ${executablePath}\n` +
      `Set binaryRelativePathOverrides.${key} if this release layout differs.`,
  );
}

async function resolveCachedReleaseExecutable(input: {
  executablePath: string;
  strategy: Strategy;
  assetName: string;
  installDir: string;
  cacheDir: string;
  channel: ChannelName;
  key: PlatformKey;
}): Promise<{
  executablePath: string;
  assetName: string;
  strategy: Strategy;
  installDir: string;
} | null> {
  if (!(await fileExists(input.executablePath))) {
    return null;
  }
  const resolvedExecutablePath =
    input.strategy === "appimage"
      ? await materializeAppImageExecutable({
          appImagePath: input.executablePath,
          cacheDir: input.cacheDir,
          channel: input.channel,
          key: input.key,
        })
      : input.executablePath;
  return {
    executablePath: resolvedExecutablePath,
    assetName: input.assetName,
    strategy: input.strategy,
    installDir: input.installDir,
  };
}

async function ensureExecutable(input: {
  installDir: string;
  cacheDir: string;
  platform: SupportedPlatform;
  arch: SupportedArch;
  channel: ChannelName;
  cfg: SharedChannelConfig & { tag: string };
  key: PlatformKey;
}): Promise<{
  executablePath: string;
  assetName: string;
  strategy: Strategy;
  installDir: string;
}> {
  const { installDir, cacheDir, platform, channel, key } = input;
  const { strategy, assetName, binaryRelativePath } = resolveReleaseNames(input);
  const executablePath = path.join(installDir, binaryRelativePath);

  const cached = await resolveCachedReleaseExecutable({
    executablePath,
    strategy,
    assetName,
    installDir,
    cacheDir,
    channel,
    key,
  });
  if (cached) {
    return cached;
  }

  await fsp.mkdir(installDir, { recursive: true });

  const downloadedAssetPath = await downloadReleaseAsset({
    installDir,
    channel,
    cfg: input.cfg,
    assetName,
  });
  await unpackReleaseAsset({ downloadedAssetPath, installDir, assetName, strategy });
  await verifyInstalledExecutable(executablePath, key);

  if (platform === "darwin") {
    await fsp.chmod(executablePath, 0o755).catch(() => {});
  }

  const resolvedExecutablePath =
    strategy === "appimage"
      ? await materializeAppImageExecutable({
          appImagePath: executablePath,
          cacheDir,
          channel,
          key,
        })
      : executablePath;

  return { executablePath: resolvedExecutablePath, assetName, strategy, installDir };
}

/** Materializes AppImage executables into a runnable wrapper; other paths pass through. */
async function materializeAppImageIfNeeded(input: {
  executablePath: string;
  strategy: Strategy;
  cacheDir: string;
  channel: ChannelName;
  key: PlatformKey;
}): Promise<string> {
  if (input.strategy !== "appimage" || !input.executablePath.endsWith(".AppImage")) {
    return input.executablePath;
  }
  return materializeAppImageExecutable({
    appImagePath: input.executablePath,
    cacheDir: input.cacheDir,
    channel: input.channel,
    key: input.key,
  });
}

/** Makes the executable bit runnable where the target supports it (linux or macOS app bundle). */
async function chmodExecutableIfDirect(
  executablePath: string,
  platform: SupportedPlatform,
): Promise<void> {
  if (platform === "linux" || executablePath.endsWith(path.join("MacOS", "Logseq"))) {
    await fsp.chmod(executablePath, 0o755).catch(() => {});
  }
}

async function resolveCachedWorkflowExecutable(input: {
  cacheDir: string;
  platform: SupportedPlatform;
  arch: SupportedArch;
  channel: ChannelName;
  key: PlatformKey;
  strategy: Strategy;
  cfg: WorkflowChannelConfig;
  installDir: string;
  metadataPath: string;
}): Promise<string | null> {
  const cachedExecutablePath = await findExecutableCandidate({
    rootDir: input.installDir,
    platform: input.platform,
    arch: input.arch,
    key: input.key,
    strategy: input.strategy,
    cfg: input.cfg,
  });

  if (!cachedExecutablePath || !(await fileExists(input.metadataPath))) {
    return null;
  }

  return materializeAppImageIfNeeded({
    executablePath: cachedExecutablePath,
    strategy: input.strategy,
    cacheDir: input.cacheDir,
    channel: input.channel,
    key: input.key,
  });
}

async function findExecutableInWorkflowStage(input: {
  stageDir: string;
  platform: SupportedPlatform;
  arch: SupportedArch;
  key: PlatformKey;
  strategy: Strategy;
  cfg: WorkflowChannelConfig;
  artifactName: string;
}): Promise<string> {
  let executablePath = await findExecutableCandidate({
    rootDir: input.stageDir,
    platform: input.platform,
    arch: input.arch,
    key: input.key,
    strategy: input.strategy,
    cfg: input.cfg,
  });

  if (!executablePath) {
    executablePath = await extractZipArchivesUntilExecutable({
      rootDir: input.stageDir,
      platform: input.platform,
      arch: input.arch,
      key: input.key,
      strategy: input.strategy,
      cfg: input.cfg,
    });
  }

  if (!executablePath) {
    throw new Error(
      `Could not resolve executable from workflow artifact "${input.artifactName}" for ${input.platform}/${input.arch}. ` +
        `Set workflowArtifactNameIncludesOverrides.${input.key}, assetNameOverrides.${input.key}, or binaryRelativePathOverrides.${input.key} if needed.`,
    );
  }

  return executablePath;
}

async function installWorkflowArtifact(input: {
  installDir: string;
  cacheDir: string;
  platform: SupportedPlatform;
  arch: SupportedArch;
  channel: ChannelName;
  key: PlatformKey;
  strategy: Strategy;
  cfg: WorkflowChannelConfig;
  repo: string;
  run: WorkflowRunSummary;
  metadataPath: string;
}): Promise<{ executablePath: string; artifactName: string }> {
  await fsp.rm(input.installDir, { recursive: true, force: true });
  await fsp.mkdir(input.installDir, { recursive: true });

  const artifacts = await fetchWorkflowArtifacts(input.repo, input.run.id);
  const artifact = chooseWorkflowArtifact({
    artifacts,
    platform: input.platform,
    arch: input.arch,
    key: input.key,
    cfg: input.cfg,
  });

  const workflowArchivePath = path.join(input.installDir, "_workflow-artifact.zip");
  console.error(
    `[setup-logseq] downloading workflow artifact ${input.cfg.workflow}#${input.run.id} -> ${artifact.name}`,
  );
  await downloadFile(artifact.archive_download_url, workflowArchivePath);

  const stageDir = path.join(input.installDir, "__outer__");
  await fsp.mkdir(stageDir, { recursive: true });
  await extract(workflowArchivePath, { dir: stageDir });

  let executablePath = await findExecutableInWorkflowStage({
    stageDir,
    platform: input.platform,
    arch: input.arch,
    key: input.key,
    strategy: input.strategy,
    cfg: input.cfg,
    artifactName: artifact.name,
  });

  await chmodExecutableIfDirect(executablePath, input.platform);
  executablePath = await materializeAppImageIfNeeded({
    executablePath,
    strategy: input.strategy,
    cacheDir: input.cacheDir,
    channel: input.channel,
    key: input.key,
  });

  await fsp.writeFile(
    input.metadataPath,
    JSON.stringify(
      {
        repo: input.repo,
        workflow: input.cfg.workflow,
        runId: input.run.id,
        headSha: input.run.head_sha,
        artifactName: artifact.name,
        runUrl: input.run.html_url,
        resolvedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );

  return { executablePath, artifactName: artifact.name };
}

function workflowResult(input: {
  executablePath: string;
  strategy: Strategy;
  installDir: string;
  cfg: WorkflowChannelConfig;
  run: WorkflowRunSummary;
  artifactName: string;
}): {
  executablePath: string;
  strategy: Strategy;
  installDir: string;
  workflow: string;
  runId: number;
  headSha: string;
  artifactName: string;
  runUrl: string;
} {
  return {
    executablePath: input.executablePath,
    strategy: input.strategy,
    installDir: input.installDir,
    workflow: input.cfg.workflow,
    runId: input.run.id,
    headSha: input.run.head_sha,
    artifactName: input.artifactName,
    runUrl: input.run.html_url,
  };
}

async function resolveWorkflowRun(input: {
  cfg: WorkflowChannelConfig;
}): Promise<{ repo: string; run: WorkflowRunSummary }> {
  const repo = input.cfg.repo ?? "logseq/logseq";
  return { repo, run: await fetchLatestWorkflowRun(repo, input.cfg.workflow) };
}

async function ensureWorkflowExecutable(input: {
  cacheDir: string;
  platform: SupportedPlatform;
  arch: SupportedArch;
  channel: ChannelName;
  cfg: WorkflowChannelConfig;
  key: PlatformKey;
}): Promise<{
  executablePath: string;
  strategy: Strategy;
  installDir: string;
  workflow: string;
  runId: number;
  headSha: string;
  artifactName: string;
  runUrl: string;
}> {
  const { cacheDir, platform, channel, cfg, key } = input;
  const { repo, run } = await resolveWorkflowRun({ cfg });
  const installDir = path.join(cacheDir, channel, "workflow", cfg.workflow, String(run.id), key);
  const metadataPath = path.join(installDir, ".workflow-run.json");
  const strategy = resolveReleaseStrategy({ platform, key, cfg });

  const cachedExecutablePath = await resolveCachedWorkflowExecutable({
    ...input,
    strategy,
    installDir,
    metadataPath,
  });

  if (cachedExecutablePath) {
    return workflowResult({
      executablePath: cachedExecutablePath,
      strategy,
      installDir,
      cfg,
      run,
      artifactName: "cached",
    });
  }

  const installed = await installWorkflowArtifact({
    ...input,
    installDir,
    strategy,
    repo,
    run,
    metadataPath,
  });

  return workflowResult({
    executablePath: installed.executablePath,
    strategy,
    installDir,
    cfg,
    run,
    artifactName: installed.artifactName,
  });
}

/** Applies the chmod + AppImage materialization steps shared by local candidate paths. */
async function finalizeLocalExecutable(input: {
  executablePath: string;
  strategy: Strategy;
  cacheDir: string;
  channel: ChannelName;
  key: PlatformKey;
  platform: SupportedPlatform;
  installDir: string;
  sourceDirectory: string;
}): Promise<{
  executablePath: string;
  strategy: Strategy;
  installDir: string;
  sourceDirectory: string;
}> {
  await chmodExecutableIfDirect(input.executablePath, input.platform);
  return {
    executablePath: await materializeAppImageIfNeeded({
      executablePath: input.executablePath,
      strategy: input.strategy,
      cacheDir: input.cacheDir,
      channel: input.channel,
      key: input.key,
    }),
    strategy: input.strategy,
    installDir: input.installDir,
    sourceDirectory: input.sourceDirectory,
  };
}

async function copyLocalZipsToInstallDir(
  sourceDirectory: string,
  installDir: string,
): Promise<void> {
  const zipCandidates = await findMatchingFiles(sourceDirectory, (filePath) =>
    filePath.endsWith(".zip"),
  );
  for (const zipCandidate of zipCandidates) {
    await fsp.copyFile(zipCandidate, path.join(installDir, path.basename(zipCandidate)));
  }
}

function buildLocalBetaHelpMessage(
  input: {
    sourceDirectory: string;
    platform: SupportedPlatform;
    key: PlatformKey;
  },
  reason: string,
): string {
  const platformHint =
    input.platform === "linux"
      ? "Logseq-linux-x86_64-*.AppImage"
      : "Logseq-darwin-*.zip or Logseq.app";
  return (
    `${reason}\n` +
    `Please download the beta for your system from the Logseq GitHub repo and place it under ${input.sourceDirectory}.\n` +
    `Expected something like "${platformHint}", or provide binaryRelativePathOverrides.${input.key}.`
  );
}

async function ensureLocalSourceDir(input: {
  sourceDirectory: string;
  help: (reason: string) => string;
}): Promise<void> {
  if (await fileExists(input.sourceDirectory)) {
    return;
  }
  await fsp.mkdir(input.sourceDirectory, { recursive: true });
  throw new Error(
    input.help(
      `Configured local binary directory did not exist, so it was created automatically: ${input.sourceDirectory}`,
    ),
  );
}

async function ensureLocalExecutable(input: {
  cacheDir: string;
  configDir: string;
  platform: SupportedPlatform;
  arch: SupportedArch;
  channel: ChannelName;
  cfg: LocalChannelConfig;
  key: PlatformKey;
}): Promise<{
  executablePath: string;
  strategy: Strategy;
  installDir: string;
  sourceDirectory: string;
}> {
  const { cacheDir, configDir, platform, arch, channel, cfg, key } = input;
  const sourceDirectory = path.resolve(configDir, cfg.directory);
  const strategy = resolveReleaseStrategy({ platform, key, cfg });
  const installDir = path.join(cacheDir, channel, "local", key);
  const help = (reason: string) =>
    buildLocalBetaHelpMessage({ sourceDirectory, platform, key }, reason);
  const localSearch = { platform, arch, key, strategy, cfg };
  const localInstall = {
    strategy,
    cacheDir,
    channel,
    key,
    platform,
    installDir,
    sourceDirectory,
  };

  await ensureLocalSourceDir({ sourceDirectory, help });

  const directExecutablePath = await findExecutableCandidate({
    rootDir: sourceDirectory,
    ...localSearch,
  });

  if (directExecutablePath) {
    return finalizeLocalExecutable({ ...localInstall, executablePath: directExecutablePath });
  }

  await fsp.rm(installDir, { recursive: true, force: true });
  await fsp.mkdir(installDir, { recursive: true });
  await copyLocalZipsToInstallDir(sourceDirectory, installDir);

  const extractedExecutablePath = await extractZipArchivesUntilExecutable({
    rootDir: installDir,
    ...localSearch,
  });

  if (extractedExecutablePath) {
    return finalizeLocalExecutable({ ...localInstall, executablePath: extractedExecutablePath });
  }

  throw new Error(
    help(`No compatible local Logseq binary found in ${sourceDirectory} for ${platform}/${arch}.`),
  );
}

export async function ensureLogseq(args: ParsedArgs): Promise<any> {
  const target = detectTarget();
  const config = await loadConfig(args.configPath);
  const channelCfg = config[args.channel];
  const configDir = path.dirname(args.configPath);

  if (!channelCfg) {
    throw new Error(`Missing config for channel "${args.channel}" in ${args.configPath}`);
  }

  if (channelCfg.source === "workflow") {
    const result = await ensureWorkflowExecutable({
      cacheDir: args.cacheDir,
      platform: target.platform,
      arch: target.arch,
      channel: args.channel,
      cfg: channelCfg,
      key: target.key,
    });

    return {
      channel: args.channel,
      source: "workflow",
      workflow: result.workflow,
      workflowRunId: result.runId,
      workflowHeadSha: result.headSha,
      workflowArtifactName: result.artifactName,
      workflowRunUrl: result.runUrl,
      platform: target.platform,
      arch: target.arch,
      installDir: result.installDir,
      executablePath: result.executablePath,
      strategy: result.strategy,
      assetName: result.artifactName,
    };
  }

  if (channelCfg.source === "local") {
    const result = await ensureLocalExecutable({
      cacheDir: args.cacheDir,
      configDir,
      platform: target.platform,
      arch: target.arch,
      channel: args.channel,
      cfg: channelCfg,
      key: target.key,
    });

    return {
      channel: args.channel,
      source: "local",
      directory: result.sourceDirectory,
      platform: target.platform,
      arch: target.arch,
      installDir: result.installDir,
      executablePath: result.executablePath,
      strategy: result.strategy,
      assetName: path.basename(result.executablePath),
    };
  }

  const installDir = path.join(args.cacheDir, args.channel, channelCfg.tag, target.key);

  const result = await ensureExecutable({
    installDir,
    cacheDir: args.cacheDir,
    platform: target.platform,
    arch: target.arch,
    channel: args.channel,
    cfg: channelCfg,
    key: target.key,
  });

  return {
    channel: args.channel,
    source: "release",
    tag: channelCfg.tag,
    platform: target.platform,
    arch: target.arch,
    installDir: result.installDir,
    executablePath: result.executablePath,
    strategy: result.strategy,
    assetName: result.assetName,
  };
}
