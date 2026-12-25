<div align="center">

<p><a href="README.md">简体中文</a> · <strong>English</strong></p>

<h1>Cuigengji (催更姬)</h1>
<p><strong>Turn DeepSeek Harness into your novel-writing companion</strong></p>
<p>Draft chapters · Map plot arcs · Organize characters &amp; lore · Keep creative memory<br>Write long-form fiction together with AI inside DSH.</p>

<a href="https://www.bilibili.com/video/BV1G5sA6oELn/">
  <img src=".github/assets/writing-duo.png" width="680" alt="DeepSeek whale and Cuigengji reviewing a manuscript together; click to watch the walkthrough on Bilibili">
</a>

<p>
  <a href="#install-in-dsh"><strong>Get Started</strong></a> ·
  <a href="https://www.bilibili.com/video/BV1G5sA6oELn/"><strong>Watch Demo (CN)</strong></a> ·
  <a href="#videos--tutorials">Videos</a>
</p>

<p>
  <a href="https://github.com/mistnest/dsh-cuigengji-plugin/releases/latest"><img src="https://img.shields.io/github/v/release/mistnest/dsh-cuigengji-plugin?label=release&amp;color=2563eb" alt="Latest Stable Release"></a>
  <a href="https://www.npmjs.com/package/dsh-cuigengji-plugin"><img src="https://img.shields.io/badge/npm-dsh--cuigengji--plugin-cb3837" alt="npm package"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-16a085" alt="MIT License"></a>
</p>

</div>

**Halfway through a chapter, you want to brainstorm the next beat with AI — without re-explaining your characters and backstory from scratch.**

Cuigengji is a novel-writing plugin for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness), and also connects to external agents (Claude Code, Codex, Cursor, etc.) via MCP. It brings your manuscript, plot canvas, character & worldbuilding graph, and creative memory into one workbench so you and your AI always work from the same story bible.

*Note: The workbench UI and Bilibili walkthroughs are currently in Simplified Chinese; the MCP tools and local storage work smoothly with English or multilingual novels.*

## Install in DSH

Requires **DSH Windows Desktop 0.2.0-rc.2 or newer** (0.8.0 verified on **DSH 0.3.0-rc.4**). No separate Git, Node.js, or build step required.

1. Open DSH → **Plugins → Add Plugin** (`插件 → 添加插件`).
2. Paste the package specifier below and keep the default npm registry (or choose a mirror).
3. Restart DSH when prompted and open **Cuigengji** (`催更姬`) from the sidebar. Future releases can be checked and installed directly inside **Settings → Software Updates**.

```text
dsh-cuigengji-plugin@0.8.0
```

Keep the explicit version tag so the host does not resolve to an older cached release. Upgrades automatically back up, migrate, and verify your existing library.

[Installation Guide (CN)](docs/getting-started.md) · [Offline Package (.tgz)](https://github.com/mistnest/dsh-cuigengji-plugin/releases/download/v0.8.0/dsh-cuigengji-plugin-0.8.0.tgz) · [Upgrade & Migration (CN)](docs/upgrade.md)

You can also hand the [Agent Installation Guide](docs/agent-installation.md) to an agent to handle installation, backup, and upgrade checks. See [Changelog](docs/CHANGELOG.md) for what changed in 0.8.0.

## Videos & Tutorials

All official tutorials and release demos are published in Chinese on Bilibili:

| What you'll learn | Video | Length |
| --- | --- | --- |
| Installing DSH & Cuigengji | [Getting Started ①: Install DSH and the plugin](https://www.bilibili.com/video/BV1x5JX6GEXk/) | 2:28 |
| Why long-form AI drafts drift | [Getting Started ②: Keeping long novels consistent](https://www.bilibili.com/video/BV11xnJ6UEgc/) | 6:28 |
| Connecting loose scenes into a plot | [Getting Started ③: Structuring arcs on the canvas](https://www.bilibili.com/video/BV19ixy62E8C/) | 3:32 |
| End-to-end writing walkthrough | [From worldbuilding & outline to drafting in DSH](https://www.bilibili.com/video/BV1G5sA6oELn/) | 7:17 |
| Multi-agent MCP & Creative Memory | [v0.7 Update: Multi-agent support & memory system](https://www.bilibili.com/video/BV1eo1NzBECV/) | 2:47 |
| Prose craft & avoiding AI clichés | [Why telling AI "sound less like AI" often backfires](https://www.bilibili.com/video/BV1yMS4zxEUH/) | 3:50 |

More release demos (v0.6 / v0.5, etc.) and playlists are on **[Bilibili · 催更姬VibeWriting](https://space.bilibili.com/3707006961584592)** and the [Release Playlist](https://space.bilibili.com/3707006961584592/lists/9367649?type=season). Always follow this page or the [Installation Guide](docs/getting-started.md) for the latest install command.

## From an Idea to a Full Novel

### Draft Beside AI — or Pop Out for Dual Screens

Write alongside your chat or detach Cuigengji into a **standalone window**. Organize volumes and chapters with customizable auto-save, line numbers, revision diffs, and **partial chapter export**. Highlight any sentence to send a **Quote** or **Quote with Note** straight into the DSH chat composer.

![Manuscript workbench: chapter directory, partial export, line numbers, and inline quote toolbar](docs/screenshots/01-manuscript.png)

### Spread Out the Plot Together

Map main arcs, converging subplots, and open questions with cards, directional links, resizable folders, and sticky notes. Open dedicated sub-canvases for major set pieces while both you and your AI keep the board updated.

![Plot planning canvas: grouped storylines, directional links, and discussion notes](docs/screenshots/02-planning.png)

### Characters & Worldbuilding on Tap

Keep motives, relationships, locations, and world rules in structured cards, nested folders, and relationship graphs. Your AI reads, supplements, and reorganizes entries and edges on demand so long stories stay coherent.

![Character and worldbuilding graph: cards, folders, and relationship edges](docs/screenshots/03-settings.png)

### Creative Memory, Edited Like a Document

Maintain per-book POV rules, style preferences, and foreshadowing notes with a live outline and WYSIWYG editing — no raw Markdown syntax required. Enabled sections are automatically shared with AI and can be paused or previewed anytime.

![Creative Memory: outline sidebar and WYSIWYG rich-text editor](docs/screenshots/04-memory.png)

*All screenshots use a fictional demo novel.*

| More Writing Tools | What They Help With |
| --- | --- |
| **Standalone Window** | Pop Cuigengji out of the DSH sidebar for dual-screen writing while keeping inline quotes synced. |
| [Per-Book Creative Memory](docs/presets.md) | Organize style, POV, and writing rules in a WYSIWYG document automatically shared with AI; legacy presets can be kept or migrated. |
| [External MCP Access](docs/external-agents.md) | Grant per-book, per-module read or read-write access to external agents, with multi-patch edits, revision diffs, folder/edge edits, and atomic batch commits. |
| [SillyTavern Import](docs/tavern-import.md) | Bring over existing character cards, lorebooks, and prompt presets and keep organizing them in Cuigengji. |
| [Import, Export & Backup](docs/import-export.md) | Export full books or selected chapter ranges (TXT / Markdown / JSON), or back up the entire library. |
| [In-App Updates & Auto-Save](docs/upgrade.md) | Opt-in update checks with multi-source fallback, plus configurable auto-save timing. |
| [Usage & Cost Tracking](docs/pet-usage.md) | Check daily tokens, estimated cost, and per-model breakdowns with customizable pricing. |
| [Optional Story Variables](docs/variables.md) | Track chapter-by-chapter stats, inventory, or relationship scores — completely optional. |

## Why Structure Matters Beyond the Draft

A novel is like an iceberg. The prose is what readers see above water; beneath the surface live character motives, hidden clues, world rules, and plans for what comes next.

Cuigengji gives AI structured tools to consult and maintain that foundation on demand, so decisions carry over across sessions and long stories stay true to your characters and arcs.

Like having an attentive editor beside your desk: brainstorm characters, test the next turn. **Your story stays yours — your AI helps you keep writing it.**

## Community & Support

- **[Bilibili · 催更姬VibeWriting](https://space.bilibili.com/3707006961584592)**: Tutorials, demos, and release updates.
- **QQ Group: 1026457465**: Writer community, feedback, and feature discussions.
- **[Afdian (爱发电)](https://ifdian.net/a/cuigengji)**: Support ongoing development.
- **[GitHub Issues](https://github.com/mistnest/dsh-cuigengji-plugin/issues)**: Report bugs or suggest features (include your DSH and plugin versions; English and Chinese both welcome).

## Docs & Open Source

[Documentation (CN)](docs/README.md) · [Changelog](docs/CHANGELOG.md) · [Development](docs/development.md) · [Architecture](docs/architecture.md)

Novels are stored in a dedicated local data directory separate from plugin code, so upgrades never mix manuscripts into source files. Check or switch the location in **Settings → Data & Storage** (details in [Import & Backup](docs/import-export.md)).

This repository ships official source code, compiled artifacts, documentation, and synthetic test fixtures under the [MIT License](LICENSE). All story content and author-imported materials remain solely yours.
