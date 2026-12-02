# skills

Claude Code skills I use every day, packaged so you can too. Each one is a folder with a `SKILL.md`. Write-ups and real output: [nooblabs.vercel.app](https://nooblabs.vercel.app/#skills).

| Skill | What it does |
|---|---|
| [don-star](skills/don-star) | A design-review board inside your Vite + React app: live screens, pinned comments, and an agent loop that turns them into code. |
| [deviceroy](skills/deviceroy) | Screen-by-screen iOS 27 vs Android 17 platform audit, published as plain-language report pages. |
| [ui-surgeon](skills/ui-surgeon) | A short, reviewable checklist of the UI changes you just made, ready to hand off. |
| [key-components](skills/key-components) | Builds or reverse-engineers a complete design system: tokens, components, stories, docs. |
| [test-mite](skills/test-mite) | Deterministic routing tests: Playwright coverage of every route, plus a findings report. |
| [app-store](skills/app-store) | Audits an iOS app against Apple's current review guidelines, fixes what it safely can, reports the rest. |
| [noob-inc](skills/noob-inc) | Deploys N00B Inc into your own accounts: a pixel office and board for your Claude Code agents, with an inbox for their permission prompts. |
| [last-push](skills/last-push) | Your latest git push as a short, Slack-ready bullet list. |

## Install

One skill:

```bash
npx skills add Schubaru/skills --skill ui-surgeon
```

All of them:

```bash
npx skills add Schubaru/skills --all
```

As a Claude Code plugin (2.1.275 or later):

```
/plugin install ui-surgeon --marketplace Schubaru/skills
```

On older versions, add the marketplace first: `/plugin marketplace add Schubaru/skills`, then `/plugin install ui-surgeon@doodleshoe`.

Plugin skills are namespaced, so that one runs as `/ui-surgeon:ui-surgeon`. The `npx` route installs it as plain `/ui-surgeon`.

Or copy a folder into `~/.claude/skills/` yourself.

## What these can touch

Installing runs nothing: there are no hooks, MCP servers or install scripts in the plugins. A skill only acts when you invoke it, and Claude Code still asks before shell commands and file edits you haven't already allowed. Read a skill's `SKILL.md` before you run it.

| Skill | Writes | Network |
|---|---|---|
| deviceroy | Its own workspace in `~/.claude/skills/deviceroy-workspace/`, never your project | Publishes the report as a private Artifact |
| don-star | About 180 harness files in your app (board, auth gate, Supabase SQL and functions, Vercel middleware, two GitHub workflows), wired into `main.tsx` and `vite.config` | npm installs the board's dependencies; the board itself runs locally from a JSON file. Optional multi-reviewer mode runs on your own Supabase and Vercel, and its notification emails go through your own Resend key. |
| ui-surgeon, last-push | Nothing | None |
| key-components | `design-system/` in your project | Figma, only if you ask for a push |
| test-mite | Test files and a coverage report in your project | Publishes findings as a private Artifact |
| app-store | Safe fixes in your iOS project, plus `app-store-readiness/` | Reads Apple's developer site |
| noob-inc | A new app folder, and hooks in `~/.claude/settings.json` | Deploys to your own Vercel and Supabase. Once installed, every session sends its prompts and tool calls to that database, and the dashboard can approve permission prompts on your machine. |

## Credits

ui-surgeon's folder layout follows the B43™ Skill Builder package format. B43™ is a trademark of its owner; these skills are not affiliated with or endorsed by B43.

## License

MIT
