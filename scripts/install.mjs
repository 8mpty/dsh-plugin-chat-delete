#!/usr/bin/env node
/**
 * Install (or uninstall) dsh-plugin-chat-delete into one DSH profile.
 *
 * The package has no dependency tree: the host half imports only Node
 * builtins and the browser half requests only baseline client modules, so
 * installing is a directory copy plus one loader entry. This script does both
 * idempotently, so a profile never ends up with duplicate entries.
 *
 * Usage:
 *   node scripts/install.mjs --profile web
 *   node scripts/install.mjs --profile desktop
 *   node scripts/install.mjs --profile web --home C:\path\to\dsh-home
 *   node scripts/install.mjs --profile web --uninstall
 */

import { access, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(here, "..");
const PACKAGE_NAME = "dsh-plugin-chat-delete";
const MARKER = "# chat-delete plugin";
const ENTRY = [
	"",
	`${MARKER} (added by ${PACKAGE_NAME}/scripts/install.mjs; remove this block to disable)`,
	"- insert:",
	"    - id: chat-delete",
	`      name: ${PACKAGE_NAME}`,
	""
].join("\n");
const COPY = ["lib", "package.json", "README.md"];

/**
 * Print usage and exit.
 * @param code - process exit code.
 */
function usage(code) {
	const text = [
		"Usage: node scripts/install.mjs --profile <web|desktop> [--home <dsh-home>] [--uninstall]",
		"",
		"  --profile    profile to install into (its directory must already exist)",
		"  --home       DSH home; defaults to $DSH_HOME or ~/.dsh",
		"  --uninstall  remove the package directory and its loader entry"
	].join("\n");
	(code === 0 ? console.log : console.error)(text);
	process.exit(code);
}

/**
 * Parse `--flag value` arguments.
 * @param argv - process arguments.
 * @returns the parsed options.
 */
function parseArgs(argv) {
	const parsed = { profile: undefined, home: undefined, uninstall: false };
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === "--help" || arg === "-h") usage(0);
		if (arg === "--uninstall") {
			parsed.uninstall = true;
			continue;
		}
		if (arg === "--profile" || arg === "--home") {
			const value = argv[index + 1];
			if (value === undefined || value.startsWith("--")) {
				console.error(`install: ${arg} needs a value`);
				usage(1);
			}
			parsed[arg === "--profile" ? "profile" : "home"] = value;
			index += 1;
			continue;
		}
		console.error(`install: unknown argument "${arg}"`);
		usage(1);
	}
	return parsed;
}

/**
 * Whether a path exists.
 * @param path - path to test.
 * @returns true when it exists.
 */
async function exists(path) {
	try {
		await access(path);
		return true;
	} catch {
		return false;
	}
}

/**
 * Read one profile's manifest, failing with a clear message when the profile
 * was never initialized.
 * @param profileDir - absolute profile directory.
 * @returns the parsed manifest.
 */
async function readManifest(profileDir) {
	const manifestPath = join(profileDir, "package.json");
	if (!(await exists(manifestPath))) {
		throw new Error(`profile is not initialized (no ${manifestPath}); boot it once first`);
	}
	return JSON.parse(await readFile(manifestPath, "utf8"));
}

/**
 * Install the package into one profile.
 *
 * Two install paths exist and must not be mixed: the Plugins dialog installs
 * this package as a *bundle* (the launcher applies `cordis.patch.yml` and
 * records the name in the profile's `bundles` list), while this script copies
 * the directory and appends its own loader entry. If the profile already
 * selects the bundle, the dialog owns the installation and this script leaves
 * everything alone instead of creating a duplicate `chat-delete` row.
 *
 * @param profileDir - absolute profile directory.
 * @param manifest - that profile's parsed manifest.
 */
async function install(profileDir, manifest) {
	const bundles = manifest?.dsh?.profile?.bundles ?? [];
	if (bundles.includes(PACKAGE_NAME)) {
		console.log(`install: ${PACKAGE_NAME} is already selected as a profile bundle; manage it from Plugins — nothing to do`);
		return;
	}
	if (!bundles.includes("@deepseek-ai/dsh-web-app")) {
		console.warn("install: warning — this profile has no dsh-web-app bundle, so the sidebar UI will not appear");
	}
	const target = join(profileDir, "node_modules", PACKAGE_NAME);
	await mkdir(target, { recursive: true });
	for (const entry of COPY) {
		await cp(join(packageRoot, entry), join(target, entry), { recursive: true });
	}

	const patchPath = join(profileDir, "cordis.patch.yml");
	const existing = (await exists(patchPath)) ? await readFile(patchPath, "utf8") : "";
	if (existing.includes("id: chat-delete")) {
		console.log("install: loader entry already present");
	} else {
		await writeFile(patchPath, `${existing.replace(/\s*$/u, "")}\n${ENTRY}`, "utf8");
		console.log("install: added the loader entry to cordis.patch.yml");
	}
	console.log(`install: package copied to ${target}`);
	console.log("install: reload the Web GUI page (or quit and reopen the Desktop app) to pick it up");
}

/**
 * Remove the package and its loader entry from one profile.
 *
 * A bundle selection is owned by the plugin manager (dependency, bundle list,
 * and pnpm-managed files), so this script refuses that case rather than
 * half-removing it; the Plugins dialog has an uninstall action for it.
 *
 * @param profileDir - absolute profile directory.
 * @param manifest - that profile's parsed manifest.
 */
async function uninstall(profileDir, manifest) {
	if ((manifest?.dsh?.profile?.bundles ?? []).includes(PACKAGE_NAME)) {
		console.log(`uninstall: ${PACKAGE_NAME} is selected as a profile bundle; remove it from Plugins instead`);
		return;
	}
	await rm(join(profileDir, "node_modules", PACKAGE_NAME), { recursive: true, force: true });
	const patchPath = join(profileDir, "cordis.patch.yml");
	if (!(await exists(patchPath))) return;
	const text = await readFile(patchPath, "utf8");
	const pattern = new RegExp(`\\n?${MARKER}[^\\n]*\\n- insert:\\n {4}- id: chat-delete\\n {6}name: ${PACKAGE_NAME}\\n?`, "u");
	if (!pattern.test(text)) {
		console.log("uninstall: package removed; no marked loader entry found (remove it by hand if present)");
		return;
	}
	await writeFile(patchPath, `${text.replace(pattern, "\n").replace(/\n{3,}/u, "\n\n").trimEnd()}\n`, "utf8");
	console.log("uninstall: package removed and loader entry deleted");
	console.log("uninstall: reload the Web GUI page (or quit and reopen the Desktop app)");
}

const args = parseArgs(process.argv.slice(2));
if (args.profile === undefined) {
	console.error("install: --profile is required");
	usage(1);
}
const home = resolve(args.home ?? process.env.DSH_HOME ?? join(homedir(), ".dsh"));
const profileDir = join(home, "profiles", args.profile);
try {
	const manifest = await readManifest(profileDir);
	if (args.uninstall) await uninstall(profileDir, manifest);
	else await install(profileDir, manifest);
} catch (error) {
	console.error(`install: ${error instanceof Error ? error.message : String(error)}`);
	process.exit(1);
}
