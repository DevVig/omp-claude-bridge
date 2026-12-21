import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

test("OMP discovers the bridge without locally installed OMP peers", (t) => {
	const home = mkdtempSync(join(tmpdir(), "omp-bridge-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));

	// The checkout's devDependencies can mask imports that the installed host doesn't expose.
	const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
	cpSync(join(root, "src"), join(home, "src"), { recursive: true });
	for (const name of Object.keys(pkg.dependencies)) {
		const dest = join(home, "node_modules", name);
		mkdirSync(dirname(dest), { recursive: true });
		symlinkSync(join(root, "node_modules", name), dest, "junction");
	}

	const output = execFileSync("omp", ["models", "claude-bridge", "--json", "--no-extensions", "-e", pkg.omp.extensions[0]], {
		cwd: home,
		env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH },
		encoding: "utf8",
		timeout: 30_000,
	});
	const { models } = JSON.parse(output);
	assert.ok(models.some(({ selector }) => selector.startsWith("claude-bridge/claude-sonnet-")), "Missing Sonnet in the OMP model picker");
});
