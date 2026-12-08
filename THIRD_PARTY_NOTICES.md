# Third-Party Notices

## Donor Code Attribution

Portions of `@pretty-aui/wikilink` (OFM syntax rules, preview allowlist sanitization, relationship graph interaction rules, and heading outline tracking) and the corresponding `pretty-aui` registry recipes are adapted from `jekyll-obsidian`:

```text
MIT License

Copyright (c) 2026 jekyll-obsidian contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Runtime Package Dependencies

- `@pretty-aui/core`, `@pretty-aui/wikilink`, `@pretty-aui/session`, and `pretty-aui` (CLI) ship zero external runtime dependencies.
- `@pretty-aui/acp` depends on `@agentclientprotocol/sdk` (Apache-2.0 / MIT) and `zod` (MIT). `pretty-aui` ships `THIRD_PARTY_NOTICES.md` and `dist/vendor/THIRD_PARTY_LICENSES.txt`, and `pretty-aui vendor` writes `LICENSE` and `THIRD_PARTY_LICENSES.txt` (including donor and bundled runtime notices) into the target directory.
