#!/usr/bin/env bash
# Runs in an independent consumer outside the workspace; exercises npm and pnpm shims across all 5 co-versioned tarballs.
set -euo pipefail
manager="${1:?expected npm or pnpm}"
candidate_dir="$(cd "${2:?expected artifact directory}" && pwd)"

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
assert.equal(tarballs.length, 5, `Expected 5 packed tarballs in ${directory}`);

const packages = tarballs.map((filename) => {
  const file = join(directory, filename);
  const manifest = JSON.parse(
    execFileSync('tar', ['-xOzf', file, 'package/package.json'], {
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
import * as core from '@pretty-aui/core';
import * as wikilink from '@pretty-aui/wikilink';
import * as session from '@pretty-aui/session';
import * as acp from '@pretty-aui/acp';
import * as acpHttp from '@pretty-aui/acp/http';

assert.equal(typeof core.computePlacement, 'function');
assert.equal(typeof wikilink.scanWikilinks, 'function');
assert.equal(typeof session.createConversationStore, 'function');
assert.equal(typeof acp.createAcpController, 'function');
assert.equal(typeof acpHttp.createStreamableHttpConnector, 'function');
assert.equal(globalThis.__zod_globalConfig?.jitless, true);
assert.throws(() => import.meta.resolve('react'), { code: 'ERR_MODULE_NOT_FOUND' });
NODE

# Exercise installed CLI bin shims (including .cmd on Windows) for vendor, init, add, and diff --check
node --input-type=module <<'NODE'
import fs from 'node:fs';
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
pkg.scripts = {
  vendor: 'pretty-aui vendor public/vendor',
  vendorCheck: 'pretty-aui vendor public/vendor --check',
  initUi: 'pretty-aui init --lang js --import-mode vendor --vendor-dir public/vendor --ui-dir public/ui --css-dir public/styles',
  addUi: 'pretty-aui add dialog hover-preview session-panel',
  diffCheck: 'pretty-aui diff --check'
};
fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2));
NODE

"$manager" run vendor
"$manager" run vendorCheck
"$manager" run initUi
"$manager" run addUi
"$manager" run diffCheck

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
NODE

if [[ "${PRETTY_AUI_RETAIN_VENDOR_FIXTURE:-}" == "1" && -n "${GITHUB_ENV:-}" ]]; then
  retained_vendor="$candidate_dir/retained-vendor"
  rm -rf "$retained_vendor"
  cp -R public/vendor "$retained_vendor"
  node -e "require('node:fs').appendFileSync(process.env.GITHUB_ENV, 'PRETTY_AUI_DIST_ROOT=' + require('node:path').resolve(process.argv[1]) + '\\n')" "$retained_vendor"
fi
