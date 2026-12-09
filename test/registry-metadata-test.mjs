import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkRegistryMetadata } from "../scripts/check-registry-metadata.mjs";

const read = (name) => JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), "utf8"));
const basePkg = read("package.json");
const baseServer = read("server.json");

let passed = 0;
let failed = 0;

function test(name, fn) {
  const pkg = structuredClone(basePkg);
  const server = structuredClone(baseServer);
  try {
    fn(pkg, server);
    passed++;
    console.log(`  ok   ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL ${name}: ${err.message}`);
  }
}

const hasError = (errors, fragment) =>
  assert.ok(
    errors.some((e) => e.includes(fragment)),
    `expected an error containing "${fragment}", got ${JSON.stringify(errors)}`,
  );

console.log("Registry metadata checks");

test("repository metadata is consistent", (pkg, server) => {
  assert.deepEqual(checkRegistryMetadata(pkg, server), []);
});

test("matching release tag is accepted", (pkg, server) => {
  assert.deepEqual(checkRegistryMetadata(pkg, server, `v${pkg.version}`), []);
});

test("missing mcpName is rejected", (pkg, server) => {
  delete pkg.mcpName;
  hasError(checkRegistryMetadata(pkg, server), 'missing "mcpName"');
});

test("mcpName different from server name is rejected", (pkg, server) => {
  pkg.mcpName = "io.github.someone-else/wiki-go-mcp";
  hasError(checkRegistryMetadata(pkg, server), "does not match server.json name");
});

test("server name outside the owner namespace is rejected", (pkg, server) => {
  server.name = "io.github.someone-else/wiki-go-mcp";
  pkg.mcpName = server.name;
  hasError(checkRegistryMetadata(pkg, server), "outside the io.github.WackEarl/* namespace");
});

test("lowercase namespace does not count as the owner namespace", (pkg, server) => {
  server.name = "io.github.wackearl/wiki-go-mcp";
  pkg.mcpName = server.name;
  hasError(checkRegistryMetadata(pkg, server), "outside the io.github.WackEarl/* namespace");
});

test("server version different from package version is rejected", (pkg, server) => {
  server.version = "9.9.9";
  hasError(checkRegistryMetadata(pkg, server), 'server.json version "9.9.9"');
});

test("npm package version different from package version is rejected", (pkg, server) => {
  server.packages[0].version = "9.9.9";
  hasError(checkRegistryMetadata(pkg, server), 'npm package version "9.9.9"');
});

test("npm identifier different from package name is rejected", (pkg, server) => {
  server.packages[0].identifier = "other-package";
  hasError(checkRegistryMetadata(pkg, server), 'npm identifier "other-package"');
});

test("missing npm package entry is rejected", (pkg, server) => {
  server.packages = [];
  hasError(checkRegistryMetadata(pkg, server), "no npm package entry");
});

test("description longer than 100 characters is rejected", (pkg, server) => {
  server.description = "x".repeat(101);
  hasError(checkRegistryMetadata(pkg, server), "1 to 100 characters (got 101)");
});

test("release tag for another version is rejected", (pkg, server) => {
  hasError(checkRegistryMetadata(pkg, server, "v9.9.9"), 'does not match package.json version');
});

test("release tag without v prefix is rejected", (pkg, server) => {
  hasError(checkRegistryMetadata(pkg, server, pkg.version), 'must start with "v"');
});

console.log(`\nResult: ${passed} ok, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
