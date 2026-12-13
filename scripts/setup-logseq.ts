#!/usr/bin/env node

import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureLogseq, type ChannelName } from "./logseq/ensure-logseq";
import { getLogseqEnvironmentsRoot } from "./logseq/runtime-profile";

interface ParsedArgs {
  channel: ChannelName;
  configPath?: string;
  cacheDir?: string;
}

/** CLI flags that take a value, mapped to the ParsedArgs field they populate. */
const VALUE_OPTIONS: Record<string, "configPath" | "cacheDir"> = {
  "--config": "configPath",
  "--cache-dir": "cacheDir",
};

function parseChannel(channelArg: string | undefined): ChannelName {
  if (channelArg !== "legacy" && channelArg !== "db") {
    throw new Error(`First argument must be "legacy" or "db". Got: ${channelArg ?? "<missing>"}`);
  }
  return channelArg;
}

function parseOptions(rest: string[], parsed: ParsedArgs): void {
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    const field = VALUE_OPTIONS[arg];

    if (field === undefined) {
      throw new Error(`Unknown argument: ${arg}`);
    }

    const value = rest[i + 1];
    if (!value) throw new Error(`${arg} requires a value`);

    parsed[field] = path.resolve(value);
    i += 1;
  }
}

function parseArgs(argv: string[]): ParsedArgs {
  const [channelArg, ...rest] = argv;
  const parsed: ParsedArgs = { channel: parseChannel(channelArg) };
  parseOptions(rest, parsed);
  return parsed;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const rootDir = path.resolve(__dirname, "..");
  const result = await ensureLogseq({
    channel: args.channel,
    configPath: args.configPath || "./logseq-versions.jsonc",
    cacheDir: args.cacheDir || path.join(getLogseqEnvironmentsRoot(rootDir), "app"),
  });
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
