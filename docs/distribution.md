# Distribution

Install the release candidate with `npm install pretty-aui@rc` or `pnpm add pretty-aui@rc`. React hosts import
`pretty-aui/react` and `pretty-aui/styles.css` and provide React and React DOM.
The framework-neutral root and core entries and the browser standalone bundle
work without those peers.

## Vendoring standalone

Run `pretty-aui vendor <directory> [--check]` from the host project. The
destination is relative to the current directory unless absolute. The CLI
copies the standalone entry, its relative chunks, source maps, project license
and generated third-party notices from its own installed package. Serve
`pretty-aui.js` as an ES module and redistribute the entire directory.

Choose a dedicated directory. A missing or empty directory can be initialized.
Existing exports are recognized by their generated third-party notice and
standalone layout (entry, maps, licenses and JavaScript chunks). The command
refuses unknown files, links, filesystem roots and paths overlapping its
source. An interrupted first export can be resumed. Matching files receive no
writes. Updates replace individual changed files in place, install the entry
after its dependencies, and remove obsolete chunks last. Run the command
again after an interruption or after releasing a locked file.

`--check` reports missing, changed and extra paths without writing. An exact
match or successful export exits with code 0. Drift and filesystem errors
exit with code 1. Invalid arguments exit with code 2.

## Publishing

Use the CI artifact named `pretty-aui-package` from the release commit on
`main`. The receipt records the package filename, Git commit and SHA-512 SRI.
CI installs that tarball with npm and pnpm on Ubuntu and Windows, using the
Node.js version in `.node-version`. Download the artifact after those installs
and the Chromium tests pass. Verify
its hash locally, then install that file in the downstream checkout and run
the vendor and application checks. Keep this file for publication.

Run `npm publish --dry-run <tarball>` and check the bin and repository
metadata. Tag the tested commit with `v<version>` and check the README image
at that tag. Publish the verified file using
`npm publish <tarball> --access public --tag rc --registry=https://registry.npmjs.org`.
For release candidates, mark the GitHub Release as a prerelease. Reserve the
`latest` dist-tag for stable releases.
Compare the registry's `dist.integrity` to the receipt, check the dist-tag,
and install from the public registry in fresh npm and pnpm consumer caches.
Attach the receipt and installation details to the GitHub Release. If a
published package needs correction, validate and publish a new patch version
and deprecate the affected version.
