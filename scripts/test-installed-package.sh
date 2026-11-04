#!/usr/bin/env bash
# Runs in an independent consumer; the same script exercises npm and pnpm shims.
set -euo pipefail
manager="${1:?expected npm or pnpm}"
candidate_dir="$(cd "${2:?expected artifact directory}" && pwd)"
spec="$(node --input-type=module - "$candidate_dir" <<'NODE'
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const directory = process.argv[2];
const receipt = JSON.parse(readFileSync(join(directory, 'receipt.json')));
const file = join(directory, receipt.filename);
assert.equal('sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64'), receipt.integrity);
if (process.env.GITHUB_SHA) assert.equal(receipt.commit, process.env.GITHUB_SHA);
console.log(file);
NODE
)"
consumer="$(mktemp -d)"
cd "$consumer"
echo '{"name":"pretty-aui-consumer","private":true,"type":"module"}' > package.json
case "$manager" in
  npm) npm install --no-audit --no-fund "$spec" ;;
  pnpm) pnpm add "$spec" ;;
  *) exit 2 ;;
esac
node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import { createChat } from 'pretty-aui';
import * as core from 'pretty-aui/core';
import { mountChat } from 'pretty-aui/standalone';
assert.equal(core.createChat, createChat);
assert.equal(typeof mountChat, 'function');
assert.throws(() => import.meta.resolve('react'), {code:'ERR_MODULE_NOT_FOUND'});
NODE
# Package scripts invoke the installed bin through the native npm/pnpm shell,
# including the .cmd shim on Windows.
node --input-type=module <<'NODE'
import fs from 'node:fs';
const pkg = JSON.parse(fs.readFileSync('package.json'));
pkg.scripts = { vendor: 'pretty-aui vendor public/standalone', check: 'pretty-aui vendor public/standalone --check' };
fs.writeFileSync('package.json', JSON.stringify(pkg));
NODE
"$manager" run vendor
"$manager" run check
case "$manager" in
  npm) npm install --no-audit --no-fund react@19 react-dom@19 ;;
  pnpm) pnpm add react@19 react-dom@19 ;;
esac
node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Chat } from 'pretty-aui/react';
assert.equal(typeof Chat, 'function');
assert.match(readFileSync(new URL(import.meta.resolve('pretty-aui/styles.css')), 'utf8'), /\.pretty-aui/);
NODE
if [[ -n "${GITHUB_ENV:-}" ]]; then
  node -e "require('node:fs').appendFileSync(process.env.GITHUB_ENV, 'PRETTY_AUI_DIST_ROOT=' + require('node:path').resolve('public') + '\\n')"
fi
