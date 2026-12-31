#!/usr/bin/env bash
# Runs in an independent consumer outside the workspace; exercises npm and pnpm shims across all 6 co-versioned tarballs.
set -euo pipefail
manager="${1:?expected npm or pnpm}"
candidate_dir="$(cd "${2:?expected artifact directory}" && pwd)"

if [[ ! -f "$candidate_dir/SHA256SUMS.txt" ]]; then
  echo "Error: missing required checksum manifest $candidate_dir/SHA256SUMS.txt" >&2
  exit 1
fi
(cd "$candidate_dir" && sha256sum -c SHA256SUMS.txt)

consumer="$(mktemp -d)"
cleanup_consumer() {
  rm -rf "$consumer"
}
trap cleanup_consumer EXIT
cd "$consumer"

mapfile_specs="$(node --input-type=module - "$candidate_dir" "$manager" <<'NODE'
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const directory = process.argv[2];
const mgr = process.argv[3];
const tarballs = readdirSync(directory)
  .filter((name) => name.endsWith('.tgz'))
  .sort();
assert.equal(tarballs.length, 6, `Expected 6 packed tarballs in ${directory}`);

const packages = tarballs.map((filename) => {
  const file = join(directory, filename);
  const manifest = JSON.parse(
    execFileSync('tar', ['-xOzf', filename, 'package/package.json'], {
      cwd: directory,
      encoding: 'utf8',
    }),
  );
  return { name: manifest.name, file };
});

if (mgr === 'pnpm') {
  const yamlLines = ['overrides:'];
  for (const pkg of packages) {
    yamlLines.push(`  ${JSON.stringify(pkg.name)}: ${JSON.stringify('file:' + pkg.file)}`);
  }
  writeFileSync('pnpm-workspace.yaml', `${yamlLines.join('\n')}\n`);
}
writeFileSync(
  'package.json',
  JSON.stringify(
    {
      name: 'pretty-aui-consumer',
      private: true,
      type: 'module',
    },
    null,
    2,
  ),
);

for (const pkg of packages) {
  console.log(pkg.file);
}
NODE
)"

specs=()
while IFS= read -r line; do
  [[ -n "$line" ]] && specs+=("$line")
done <<< "$mapfile_specs"

case "$manager" in
  npm) npm install --no-audit --no-fund "${specs[@]}" ;;
  pnpm) pnpm add "${specs[@]}" ;;
  *) exit 2 ;;
esac

node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as design from '@pretty-aui/design';
import * as core from '@pretty-aui/core';
import * as wikilink from '@pretty-aui/wikilink';
import * as session from '@pretty-aui/session';
import * as acp from '@pretty-aui/acp';
import * as acpHttp from '@pretty-aui/acp/http';

assert.equal(design.TOKEN_CONTRACT_VERSION, '1.0.0');
const lightJsonPath = fileURLToPath(import.meta.resolve('@pretty-aui/design/tokens.light.dtcg.json'));
const darkJsonPath = fileURLToPath(import.meta.resolve('@pretty-aui/design/tokens.dark.dtcg.json'));
const resolverPath = fileURLToPath(import.meta.resolve('@pretty-aui/design/tokens.resolver.json'));
assert.equal(JSON.parse(readFileSync(lightJsonPath, 'utf8')).$schema, design.DTCG_FORMAT_SCHEMA);
assert.equal(JSON.parse(readFileSync(darkJsonPath, 'utf8')).$schema, design.DTCG_FORMAT_SCHEMA);
assert.equal(JSON.parse(readFileSync(resolverPath, 'utf8')).version, '2025.10');

assert.equal(typeof core.computePlacement, 'function');
assert.equal(typeof wikilink.scanWikilinks, 'function');
assert.equal(typeof session.createConversationStore, 'function');
assert.equal(typeof acp.createAcpController, 'function');
assert.equal(typeof acpHttp.createStreamableHttpConnector, 'function');
assert.equal(globalThis.__zod_globalConfig?.jitless, true);
assert.throws(() => import.meta.resolve('react'), { code: 'ERR_MODULE_NOT_FOUND' });
NODE

# Exercise installed CLI bin shims across BOTH JS/vendor and TS/package targets, plus negative CLI exits
node --input-type=module <<'NODE'
import fs from 'node:fs';
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
pkg.scripts = {
  version: 'pretty-aui --version',
  vendor: 'pretty-aui vendor public/vendor',
  vendorCheck: 'pretty-aui vendor public/vendor --check',
  initVendor: 'pretty-aui init --target web-dom --lang js --import-mode vendor --vendor-dir public/vendor --ui-dir public/ui --css-dir public/styles',
  addVendor: 'pretty-aui add dialog hover-preview session-panel',
  diffVendor: 'pretty-aui diff dialog hover-preview session-panel --check',
  initPkg: 'pretty-aui init --target web-dom --lang ts --import-mode package --ui-dir src/ui --css-dir src/styles --config pretty-aui.pkg.json',
  addPkg: 'pretty-aui add dialog hover-preview session-panel --config pretty-aui.pkg.json',
  checkPkg: 'pretty-aui check --config pretty-aui.pkg.json',
  diffPkg: 'pretty-aui diff --check --config pretty-aui.pkg.json'
};
fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2));
NODE

"$manager" run version
"$manager" run vendor
"$manager" run vendorCheck
"$manager" run initVendor
"$manager" run addVendor
"$manager" run diffVendor
"$manager" run initPkg
"$manager" run addPkg
"$manager" run checkPkg
"$manager" run diffPkg

# Negative exit checks: unknown target and missing recipe must exit non-zero
set +e
npx --no-install pretty-aui init --target nonexistent-target --config bad.json >/dev/null 2>&1
unknown_target_rc=$?
npx --no-install pretty-aui add nonexistent-recipe >/dev/null 2>&1
missing_recipe_rc=$?
set -e
test "$unknown_target_rc" -eq 2
test "$missing_recipe_rc" -eq 2

node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import fs from 'node:fs';
assert(fs.existsSync('public/vendor/pretty-aui.js'));
assert(fs.existsSync('public/vendor/LICENSE'));
assert(fs.existsSync('public/vendor/THIRD_PARTY_LICENSES.txt'));
assert(fs.existsSync('public/ui/dialog.js'));
assert(fs.existsSync('public/ui/hover-preview.js'));
assert(fs.existsSync('public/ui/session-panel.js'));
assert(fs.existsSync('public/styles/tokens.css'));
assert(fs.existsSync('src/ui/session-panel.ts'));
assert(fs.existsSync('src/ui/THIRD_PARTY_NOTICES.md'));
assert(fs.existsSync('src/styles/tokens.css'));
NODE

if [[ "${PRETTY_AUI_RETAIN_VENDOR_FIXTURE:-}" == "1" && -n "${GITHUB_ENV:-}" ]]; then
  retained_vendor="$candidate_dir/retained-vendor"
  rm -rf "$retained_vendor"
  cp -R public/vendor "$retained_vendor"
  node -e "require('node:fs').appendFileSync(process.env.GITHUB_ENV, 'PRETTY_AUI_DIST_ROOT=' + require('node:path').resolve(process.argv[1]) + '\\n')" "$retained_vendor"
fi
