#!/usr/bin/env node
// Checks that package.json, server.json, and (when given) a release tag agree,
// so the MCP Registry can verify ownership of the npm package.
//
// Usage: node scripts/check-registry-metadata.mjs [vX.Y.Z]

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const REGISTRY_NAMESPACE = "io.github.WackEarl/";
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;

/**
 * @param {object} pkg contents of package.json
 * @param {object} server contents of server.json
 * @param {string} [tag] release tag, for example "v0.2.0"
 * @returns {string[]} list of problems; empty when everything matches
 */
export function checkRegistryMetadata(pkg, server, tag) {
  const errors = [];

  if (!pkg.mcpName) {
    errors.push('package.json is missing "mcpName" (required by the MCP Registry for npm packages).');
  } else if (pkg.mcpName !== server.name) {
    errors.push(`package.json mcpName "${pkg.mcpName}" does not match server.json name "${server.name}".`);
  }

  if (typeof server.name !== "string" || !server.name.startsWith(REGISTRY_NAMESPACE)) {
    errors.push(`server.json name "${server.name}" is outside the ${REGISTRY_NAMESPACE}* namespace.`);
  }

  if (!SEMVER.test(pkg.version ?? "")) {
    errors.push(`package.json version "${pkg.version}" is not a semantic version.`);
  }
  if (server.version !== pkg.version) {
    errors.push(`server.json version "${server.version}" does not match package.json version "${pkg.version}".`);
  }

  const packages = Array.isArray(server.packages) ? server.packages : [];
  const npmPackages = packages.filter((p) => p.registryType === "npm");
  if (npmPackages.length === 0) {
    errors.push("server.json has no npm package entry.");
  }
  for (const p of npmPackages) {
    if (p.identifier !== pkg.name) {
      errors.push(`server.json npm identifier "${p.identifier}" does not match package.json name "${pkg.name}".`);
    }
    if (p.version !== pkg.version) {
      errors.push(`server.json npm package version "${p.version}" does not match package.json version "${pkg.version}".`);
    }
  }

  const descriptionLength = [...(server.description ?? "")].length;
  if (descriptionLength === 0 || descriptionLength > 100) {
    errors.push(`server.json description must be 1 to 100 characters (got ${descriptionLength}).`);
  }

  if (tag !== undefined) {
    if (!tag.startsWith("v")) {
      errors.push(`Release tag "${tag}" must start with "v".`);
    } else if (tag.slice(1) !== pkg.version) {
      errors.push(`Release tag "${tag}" does not match package.json version "${pkg.version}".`);
    }
  }

  return errors;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const server = JSON.parse(readFileSync(new URL("../server.json", import.meta.url), "utf8"));
  const tag = process.argv[2];
  const errors = checkRegistryMetadata(pkg, server, tag);
  if (errors.length > 0) {
    for (const e of errors) console.error(`error: ${e}`);
    process.exit(1);
  }
  console.log(
    `ok: ${server.name} ${server.version} -> npm ${pkg.name}@${pkg.version}${tag ? ` (tag ${tag})` : ""}`,
  );
}
