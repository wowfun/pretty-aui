import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { runAddCommand } from "./add.js";
import {
  CliUsageError,
  loadTargetsIndex,
  resolveRegisteredTarget,
  type PrettyAuiConfig,
} from "./config.js";
import { runDiffCommand } from "./diff.js";
import { atomicWriteIfChanged, type AtomicWriteOptions } from "./fs-replace.js";
import { runSyncCommand } from "./sync.js";
import { runVendorCommand } from "./vendor.js";

export interface CliIo {
  readonly cwd?: string;
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
  readonly writeOptions?: AtomicWriteOptions;
}

const BOOLEAN_FLAGS = new Set(["check", "overwrite", "help", "version"]);

function parseBooleanValue(flagName: string, raw: string): boolean {
  if (raw === "true") return true;
  if (raw === "false") return false;
  throw new Error(
    `Invalid value "${raw}" for boolean option "--${flagName}" (expected true or false)`,
  );
}

function parseFlags(args: readonly string[]): {
  positionals: string[];
  flags: Map<string, string | boolean>;
} {
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean>();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const eqIndex = arg.indexOf("=");
    if (eqIndex !== -1) {
      const key = arg.slice(2, eqIndex);
      const val = arg.slice(eqIndex + 1);
      if (BOOLEAN_FLAGS.has(key)) {
        flags.set(key, parseBooleanValue(key, val));
      } else {
        flags.set(key, val);
      }
      continue;
    }
    const key = arg.slice(2);
    if (BOOLEAN_FLAGS.has(key)) {
      flags.set(key, true);
      continue;
    }
    const next = args[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags.set(key, next);
      i += 1;
    } else {
      throw new Error(`Missing value for option "--${key}"`);
    }
  }
  return { positionals, flags };
}

export async function runCli(
  argv: readonly string[],
  io: CliIo = {},
): Promise<number> {
  const cwd = io.cwd ? resolve(io.cwd) : process.cwd();
  const stdout = io.stdout ?? ((line: string) => console.log(line));
  const stderr = io.stderr ?? ((line: string) => console.error(line));

  const helpText =
    "Usage: pretty-aui <init|add|diff|sync|check|vendor> [options]\n" +
    "  --version, -v\n" +
    "  init [--target web-dom] [--lang ts|js] [--import-mode package|vendor] [--vendor-dir <dir>] [--ui-dir <dir>] [--css-dir <dir>] [--overwrite]\n" +
    "  add <recipes...> [--overwrite] [--config <path>]\n" +
    "  diff [recipes...] [--check] [--config <path>]\n" +
    "  sync [--overwrite] [--config <path>]\n" +
    "  check [--config <path>]\n" +
    "  vendor <dir> [--target web-dom] [--packages core,wikilink,session,acp | --entries @pretty-aui/core/dom,...] [--overwrite] [--check]\n" +
    "    Synchronizes <dir> to the exact selected ESM closure, pruning unmodified extra vendor files while refusing to overwrite or delete modified/unknown files without --overwrite.";

  const [subcommand, ...rest] = argv;
  if (
    subcommand === "--version" ||
    subcommand === "-v" ||
    subcommand === "version"
  ) {
    const index = await loadTargetsIndex();
    stdout(index.version);
    return 0;
  }
  if (!subcommand || subcommand === "--help" || subcommand === "-h") {
    stdout(helpText);
    return subcommand ? 0 : 2;
  }
  if (rest.includes("--help") || rest.includes("-h")) {
    stdout(helpText);
    return 0;
  }

  let parsed;
  try {
    parsed = parseFlags(rest);
  } catch (err) {
    stderr(err instanceof Error ? err.message : String(err));
    return 2;
  }

  const configFlag = parsed.flags.get("config");
  const configPath =
    typeof configFlag === "string"
      ? resolve(cwd, configFlag)
      : resolve(cwd, "pretty-aui.json");

  const assertAllowedFlags = (allowed: readonly string[]): boolean => {
    const allowedSet = new Set(allowed);
    for (const key of parsed.flags.keys()) {
      if (!allowedSet.has(key)) {
        stderr(`Unknown option "--${key}" for "${subcommand}"`);
        return false;
      }
    }
    return true;
  };

  try {
    if (subcommand === "init") {
      if (
        !assertAllowedFlags([
          "target",
          "lang",
          "import-mode",
          "vendor-dir",
          "ui-dir",
          "css-dir",
          "overwrite",
          "config",
        ])
      ) {
        return 2;
      }
      const targetRaw = String(parsed.flags.get("target") ?? "web-dom").trim();
      if (!targetRaw) {
        stderr("Invalid empty --target value");
        return 2;
      }
      const descriptor = await resolveRegisteredTarget(targetRaw, "init");

      const langRaw = parsed.flags.get("lang") ?? "ts";
      if (
        (langRaw !== "ts" && langRaw !== "js") ||
        !descriptor.languages.includes(langRaw)
      ) {
        stderr(
          `Invalid --lang "${String(langRaw)}" for target "${targetRaw}" (supported: ${descriptor.languages.join(", ")})`,
        );
        return 2;
      }
      const modeRaw = parsed.flags.get("import-mode") ?? "package";
      if (
        (modeRaw !== "package" && modeRaw !== "vendor") ||
        !descriptor.importModes.includes(modeRaw)
      ) {
        stderr(
          `Invalid --import-mode "${String(modeRaw)}" for target "${targetRaw}" (supported: ${descriptor.importModes.join(", ")})`,
        );
        return 2;
      }
      const uiDir = String(parsed.flags.get("ui-dir") ?? "src/ui");
      const cssDir = String(parsed.flags.get("css-dir") ?? "src/ui/styles");
      const vendorDirRaw = parsed.flags.get("vendor-dir");
      if (
        modeRaw === "vendor" &&
        (typeof vendorDirRaw !== "string" || !vendorDirRaw.trim())
      ) {
        stderr(`--vendor-dir is required when --import-mode is "vendor"`);
        return 2;
      }

      if (parsed.flags.get("overwrite") !== true) {
        let exists = false;
        try {
          await access(configPath);
          exists = true;
        } catch {}
        if (exists) {
          stderr(`${configPath} already exists (pass --overwrite to replace).`);
          return 1;
        }
      }

      const config: PrettyAuiConfig = {
        schemaVersion: 1,
        target: targetRaw,
        lang: langRaw,
        importMode: modeRaw,
        uiDir,
        cssDir,
        ...(typeof vendorDirRaw === "string" && vendorDirRaw.trim()
          ? { vendorDir: vendorDirRaw }
          : {}),
      };
      await atomicWriteIfChanged(
        configPath,
        `${JSON.stringify(config, null, 2)}\n`,
        io.writeOptions,
      );
      stdout(`Initialized ${configPath}`);
      return 0;
    }

    if (subcommand === "add") {
      if (!assertAllowedFlags(["overwrite", "config"])) return 2;
      return await runAddCommand({
        configPath,
        recipes: parsed.positionals,
        overwrite: parsed.flags.get("overwrite") === true,
        stdout,
        stderr,
        ...(io.writeOptions ? { writeOptions: io.writeOptions } : {}),
      });
    }

    if (subcommand === "diff") {
      if (!assertAllowedFlags(["check", "config"])) return 2;
      return await runDiffCommand({
        configPath,
        recipes: parsed.positionals,
        check: parsed.flags.get("check") === true,
        stdout,
        stderr,
      });
    }

    if (subcommand === "vendor") {
      if (
        !assertAllowedFlags([
          "target",
          "packages",
          "entries",
          "overwrite",
          "check",
        ])
      ) {
        return 2;
      }
      const target = parsed.positionals[0];
      if (!target || parsed.positionals.length > 1) {
        stderr(
          "Usage: pretty-aui vendor <directory> [--target web-dom] [--packages ... | --entries ...] [--overwrite] [--check]",
        );
        return 2;
      }
      const targetFlag = parsed.flags.get("target");
      if (targetFlag !== undefined && typeof targetFlag !== "string") {
        stderr("Invalid --target value");
        return 2;
      }
      const pkgFlag = parsed.flags.get("packages");
      if (pkgFlag !== undefined && typeof pkgFlag !== "string") {
        stderr("Invalid --packages value");
        return 2;
      }
      const entriesFlag = parsed.flags.get("entries");
      if (entriesFlag !== undefined && typeof entriesFlag !== "string") {
        stderr("Invalid --entries value");
        return 2;
      }
      return await runVendorCommand({
        ...(typeof entriesFlag === "string" ? { entriesFlag } : {}),
        targetDir: resolve(cwd, target),
        ...(typeof targetFlag === "string" ? { targetId: targetFlag } : {}),
        ...(typeof pkgFlag === "string" ? { packagesFlag: pkgFlag } : {}),
        overwrite: parsed.flags.get("overwrite") === true,
        check: parsed.flags.get("check") === true,
        stdout,
        stderr,
        ...(io.writeOptions ? { writeOptions: io.writeOptions } : {}),
      });
    }

    if (subcommand === "sync" || subcommand === "check") {
      const allowed =
        subcommand === "check" ? ["config"] : ["overwrite", "config"];
      if (!assertAllowedFlags(allowed)) return 2;
      if (parsed.positionals.length > 0) {
        stderr(`Unexpected positional arguments for "${subcommand}"`);
        return 2;
      }
      return await runSyncCommand({
        configPath,
        check: subcommand === "check",
        overwrite: parsed.flags.get("overwrite") === true,
        stdout,
        stderr,
        ...(io.writeOptions ? { writeOptions: io.writeOptions } : {}),
      });
    }

    stderr(`Unknown subcommand "${subcommand}"`);
    return 2;
  } catch (err) {
    stderr(err instanceof Error ? err.message : String(err));
    return err instanceof CliUsageError ? 2 : 1;
  }
}

export * from "./config.js";
export * from "./diff.js";
export * from "./fs-replace.js";
export * from "./sync.js";
export * from "./vendor.js";
export * from "./add.js";
