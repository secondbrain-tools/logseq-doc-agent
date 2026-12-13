#!/usr/bin/env tsx

/**
 * validate.ts — Pre-commit / CI validation pipeline.
 *
 * Fixes are always applied where possible (format, lint).
 *
 * Two-phase execution:
 *   Phase 1 — Quick steps (always run, stop at first failure):
 *     Format → Lint → Spell → Dead code → Circular deps → ArchUnit → Type check
 *   Phase 2 — Slow steps (run one at a time after phase 1 passes):
 *     Build → Coverage → E2E (legacy) → E2E (db)
 * Optional:
 *     Audit
 *
 * Usage:
 *   npx tsx scripts/validate.ts                  # both phases, no audit
 *   npx tsx scripts/validate.ts --quick          # phase 1 only, no audit
 *   npx tsx scripts/validate.ts --with-audit     # include dependency audit
 *   npx tsx scripts/validate.ts --skip-e2e       # skip both e2e steps
 *   npx tsx scripts/validate.ts --only=Lint      # run a single step (with fix)
 */

import { execSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { styleText } from "node:util";

// ── Types ────────────────────────────────────────────────────────────────────

interface Step {
  name: string;
  command: string;
  commandArgs: string[];
}

interface ReviewOptions {
  quick: boolean;
  skipE2e: boolean;
  withAudit: boolean;
  skipUnit: boolean;
  only?: string;
}

// ── Config ───────────────────────────────────────────────────────────────────

const GREEN = styleText("green", "✓");
const RED = styleText("red", "✗");
const YELLOW = styleText("yellow", "⚠");
const BOLD = (s: string) => styleText("bold", s);
const DIM = (s: string) => styleText("dim", s);

const AUDIT_LEVEL = "high";
const COVERAGE_THRESHOLD_PCT = 60;

const QUICK_STEPS: Step[] = [
  {
    name: "Format",
    command: "npx",
    commandArgs: ["biome", "format", "--write", "."],
  },
  {
    name: "Lint",
    command: "npx",
    commandArgs: ["oxlint", "--fix", "."],
  },
  {
    name: "Spell",
    command: "npx",
    commandArgs: [
      "cspell",
      "--no-progress",
      "--no-summary",
      "src/**",
      "scripts/**",
      "tests/**",
      "*.md",
    ],
  },
  {
    name: "Dead code",
    command: "npx",
    commandArgs: ["ts-prune"],
  },
  {
    name: "Circular deps",
    command: "npx",
    commandArgs: ["madge", "--circular", "--extensions", "ts,svelte", "src/"],
  },
  {
    name: "ArchUnit",
    command: "npm",
    commandArgs: ["run", "test:arch"],
  },
  {
    name: "Type check",
    command: "npm",
    commandArgs: ["run", "check"],
  },
];

const OPTIONAL_QUICK_STEPS: Step[] = [
  {
    name: "Audit",
    command: "npm",
    commandArgs: ["audit", "--audit-level", AUDIT_LEVEL],
  },
];

const SLOW_STEPS: Step[] = [
  {
    name: "Build",
    command: "npm",
    commandArgs: ["run", "build"],
  },
  {
    name: "Coverage",
    command: "npx",
    commandArgs: ["vitest", "run", "--coverage"],
  },
  {
    name: "E2E (legacy)",
    command: "npm",
    commandArgs: ["run", "test:e2e:legacy"],
  },
  {
    name: "E2E (db)",
    command: "npm",
    commandArgs: ["run", "test:e2e:db"],
  },
];

const ALL_STEPS = [...QUICK_STEPS, ...OPTIONAL_QUICK_STEPS, ...SLOW_STEPS];

// ── Helpers ──────────────────────────────────────────────────────────────────

function parseArgs(): ReviewOptions {
  const raw = process.argv.slice(2);
  return {
    quick: raw.includes("--quick"),
    skipE2e: raw.includes("--skip-e2e"),
    withAudit: raw.includes("--with-audit"),
    skipUnit: raw.includes("--skip-unit"),
    only: raw.find((a) => a.startsWith("--only="))?.split("=")[1],
  };
}

async function runStep(step: Step): Promise<number> {
  process.stdout.write(`${DIM("…")} ${step.name.padEnd(28)} `);
  const { code, stdout, stderr } = await exec(step.command, step.commandArgs);

  if (code === 0) {
    console.log(GREEN);
    return 0;
  }

  console.log(`${RED} failed (exit ${code})`);
  if (stdout.trim()) console.log(stdout.trimEnd());
  if (stderr.trim()) console.error(stderr.trimEnd());
  return code;
}

function exec(
  command: string,
  args: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: process.cwd(),
      stdio: "pipe",
      env: { ...process.env, FORCE_COLOR: "1" },
    });

    let stdout = "";
    let stderr = "";

    child.stdout?.on("data", (d) => (stdout += d.toString()));
    child.stderr?.on("data", (d) => (stderr += d.toString()));

    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    child.on("error", (err) => {
      resolve({ code: 1, stdout: "", stderr: `spawn failed: ${err.message}` });
    });
  });
}

// ── Coverage (special handling) ──────────────────────────────────────────────

function getChangedSourceFiles(): string[] {
  const stdout = execSync("git diff HEAD --name-only --diff-filter=ACMR", { encoding: "utf-8" });
  return stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .filter((f: string) => /^src\/.*\.(ts|svelte)$/.test(f))
    .filter((f: string) => !f.endsWith(".test.ts"))
    .filter((f: string) => !f.endsWith(".prompt.ts"))
    .filter((f: string) => !f.endsWith("built-in-prompts.ts"));
}

/** Returns true if the diff for a file only touches comment lines (no code changes). */
function isCommentOnlyDiff(file: string): boolean {
  try {
    const diff = execSync(`git diff HEAD -- ${file}`, { encoding: "utf-8" });
    const changedLines = diff
      .split("\n")
      .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
      .map((l) => l.slice(1).trim());
    if (changedLines.length === 0) return false;
    return changedLines.every(
      (l) => l === "" || l.startsWith("//") || l.startsWith("/*") || l.startsWith("*"),
    );
  } catch {
    return false;
  }
}

interface CoverageSummaryEntry {
  lines?: { pct?: number };
}

type CoverageSummary = Record<string, CoverageSummaryEntry>;

async function runCoverageTests(): Promise<boolean> {
  const { code, stdout, stderr } = await exec("npx", [
    "vitest",
    "run",
    "--coverage",
    "--exclude",
    "tests/architecture/**",
    "--coverage.reporter=json-summary",
    "--reporter=verbose",
  ]);

  if (code !== 0) {
    console.log(`${RED} Tests failed`);
    if (stdout.trim()) console.log(stdout.trimEnd());
    if (stderr.trim()) console.error(stderr.trimEnd());
    return false;
  }
  return true;
}

function readCoverageSummary(): CoverageSummary | null {
  const summaryPath = resolve(process.cwd(), "coverage/coverage-summary.json");
  if (!existsSync(summaryPath)) {
    console.log(`${YELLOW} No coverage summary generated`);
    return null;
  }
  return JSON.parse(readFileSync(summaryPath, "utf-8"));
}

function logCoverageForKey(summary: CoverageSummary, key: string): boolean {
  const pct = summary[key]?.lines?.pct ?? 0;
  const status = pct >= COVERAGE_THRESHOLD_PCT ? GREEN : RED;
  console.log(`  ${status} ${key.replace(process.cwd(), "")}  ${pct.toFixed(1)}% lines`);
  return pct >= COVERAGE_THRESHOLD_PCT;
}

function reportCoverageKeys(summary: CoverageSummary, normalized: string, keys: string[]): boolean {
  if (keys.length === 0) {
    console.log(`  ${DIM("?")} ${normalized} — no coverage data (untested?)`);
    return false;
  }

  let allAboveThreshold = true;
  for (const key of keys) {
    if (!logCoverageForKey(summary, key)) {
      allAboveThreshold = false;
    }
  }
  return allAboveThreshold;
}

function reportFileCoverage(summary: CoverageSummary, file: string): boolean {
  const normalized = file.startsWith("src/") ? file : `src/${file.replace(/^src\//, "")}`;
  const keys = Object.keys(summary).filter(
    (k) => k.includes(normalized) || k.endsWith(`/${normalized}`),
  );
  return reportCoverageKeys(summary, normalized, keys);
}

function getCoverageChangedFiles(): string[] {
  return getChangedSourceFiles().filter((f) => !isCommentOnlyDiff(f));
}

function reportChangedFilesCoverage(changedFiles: string[], summary: CoverageSummary): boolean {
  let allAboveThreshold = true;
  for (const file of changedFiles) {
    if (!reportFileCoverage(summary, file)) {
      allAboveThreshold = false;
    }
  }
  return allAboveThreshold;
}

async function checkCoverage(): Promise<boolean> {
  const changedFiles = getCoverageChangedFiles();

  if (changedFiles.length === 0) {
    console.log(`${GREEN} ${BOLD("Coverage")}${DIM(" — no uncommitted source changes, skipping")}`);
    return true;
  }

  console.log(`${DIM("…")} Coverage${DIM(` — ${changedFiles.length} uncommitted file(s)`)}`);

  if (!(await runCoverageTests())) {
    return false;
  }

  const summary = readCoverageSummary();
  if (!summary) {
    return true;
  }

  return reportChangedFilesCoverage(changedFiles, summary);
}

// ── Tool availability ───────────────────────────────────────────────────────

async function checkTools(): Promise<void> {
  const tools = [
    { name: "Biome", check: ["npx", "biome", "--version"] },
    { name: "oxlint", check: ["npx", "oxlint", "--version"] },
    { name: "cspell", check: ["npx", "cspell", "--version"] },
  ];

  for (const tool of tools) {
    const { code } = await exec(tool.check[0], tool.check.slice(1));
    if (code !== 0) {
      console.log(`${YELLOW} ${tool.name} not found — install it to enable that check`);
    }
  }
}

function fail(msg: string): never {
  console.log(`\n${RED} ${BOLD("Validation failed")} at "${msg}". Fix the issue and re-run.\n`);
  process.exit(1);
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function runSelectedStep(step: Step): Promise<void> {
  if (step.name === "Coverage") {
    const ok = await checkCoverage();
    if (!ok) fail(step.name);
    return;
  }
  const code = await runStep(step);
  if (code !== 0) fail(step.name);
}

async function runOnlyMode(opts: ReviewOptions): Promise<void> {
  const found = ALL_STEPS.find((s) => s.name.toLowerCase() === opts.only!.toLowerCase());
  if (!found) {
    console.error(
      `${RED} Unknown step: "${opts.only}". Available: ${ALL_STEPS.map((s) => s.name).join(", ")}`,
    );
    process.exit(1);
  }
  console.log(`\n${BOLD("▶ validate")}  ${DIM(`--only=${found.name}`)}\n`);
  await checkTools();
  await runSelectedStep(found);
  console.log(`\n${GREEN} ${BOLD("All checks passed")}\n`);
}

function buildStepLists(opts: ReviewOptions): { quick: Step[]; slow: Step[] } {
  let quick = [...QUICK_STEPS];
  let slow = [...SLOW_STEPS];

  if (opts.withAudit) {
    quick = [...quick, ...OPTIONAL_QUICK_STEPS];
  }
  if (opts.skipUnit) {
    slow = slow.filter((s) => s.name !== "Coverage");
  }
  if (opts.skipE2e) {
    slow = slow.filter((s) => !s.name.startsWith("E2E"));
  }
  return { quick, slow };
}

function logSkippedSlowSteps(slow: Step[]): void {
  if (slow.length < SLOW_STEPS.length) {
    const skipped = SLOW_STEPS.filter((s) => !slow.includes(s));
    console.log(`${DIM("⏭")} Skipping slow: ${skipped.map((s) => s.name).join(", ")}\n`);
  }
}

async function runQuickSteps(quick: Step[]): Promise<void> {
  console.log(`${DIM("── Quick ──")}`);
  for (const step of quick) {
    const code = await runStep(step);
    if (code !== 0) fail(step.name);
  }
}

async function runSlowSteps(slow: Step[]): Promise<void> {
  if (slow.length > 0) {
    console.log(`\n${DIM("── Slow ──")}`);
  }
  for (const step of slow) {
    await runSelectedStep(step);
  }
}

async function main() {
  const opts = parseArgs();

  // ── --only mode ──────────────────────────────────────────────────────────
  if (opts.only) {
    await runOnlyMode(opts);
    return;
  }

  const { quick, slow } = buildStepLists(opts);

  const modeLabel = opts.quick ? "quick" : "full";
  console.log(`\n${BOLD("▶ validate")}  ${DIM(modeLabel)}\n`);

  logSkippedSlowSteps(slow);

  await checkTools();

  const start = performance.now();

  // ── Phase 1: Quick steps ─────────────────────────────────────────────────
  await runQuickSteps(quick);

  if (opts.quick) {
    const elapsed = ((performance.now() - start) / 1000).toFixed(1);
    console.log(`\n${GREEN} ${BOLD("Quick validation passed")}  ${DIM(`(${elapsed}s)`)}\n`);
    return;
  }

  // ── Phase 2: Slow steps (one at a time) ──────────────────────────────────
  await runSlowSteps(slow);

  const elapsed = ((performance.now() - start) / 1000).toFixed(1);
  console.log(`\n${GREEN} ${BOLD("All checks passed")}  ${DIM(`(${elapsed}s)`)}\n`);
}

main().catch((err) => {
  console.error(`${RED} Unexpected error:`, err);
  process.exit(1);
});
