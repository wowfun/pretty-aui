# Distribution

Install the published package with npm or pnpm. React hosts import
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
