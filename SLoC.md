# Codebase SLoC Summary (Antigravity-ZWAppsScanner)

Measured directly from repository source, test, and documentation files via shared/test/Update-RepoSlocDoc.ps1 (or test/Update-RepoSlocDoc.ps1 in PluginCommon).

## Measurement Scope

- Included code languages: PowerShell (ps1, psm1, psd1), JavaScript/ESM (js, mjs), Python (py), C# (cs), HTML (html), CSS (css), and YAML (yml, yaml).
- Excluded paths and non-code assets: .git, dist, node_modules, Python caches, shared submodule in consumer repositories, SLoC.md itself, and non-code config/data/binary assets (json, toml, svg, png, LICENSE, .gitignore, .gitmodules).
- Comment stripping: PowerShell uses the PowerShell AST Parser tokenizer, Python uses stdlib tokenize.generate_tokens with a state-machine fallback, and JavaScript/ESM, C#, CSS, HTML, and YAML use deterministic character-level state machines (preserving string literals, template interpolations, regex literals, and YAML block scalars).
- Documentation metrics: physical lines and full-text word tokens across included Markdown files (excluding SLoC.md).

## Overview

| Category | Files | SLoC (with comments) | SLoC (without comments) | Lines | Words |
| :--- | ---: | ---: | ---: | ---: | ---: |
| Implementation | 16 | 4264 | 4108 | — | — |
| Tests | 7 | 2197 | 2129 | — | — |
| Documentation | 6 | — | — | 274 | 2924 |

## Per-Feature Breakdown

| Feature / Module | Implementation Files | Implementation SLoC (with comments) | Tests Files | Tests SLoC (with comments) |
| :--- | ---: | ---: | ---: | ---: |
| Node.js Subnet Scanner, State Store & Sidecar API | 4 | 1772 | 2 | 1057 |
| Sidecar Web UI & Screenshots | 8 | 2331 | 2 | 694 |
| Registration, Lint, CI & Test Orchestration | 4 | 161 | 3 | 446 |
