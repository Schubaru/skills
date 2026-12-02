// The design file a board hands out from its ⋯ menu ("Download design system").
//
// A project's design system is a markdown file in the app's `design-systems/` folder
// (`design-systems/<name>.md`). A registry entry in projects.ts names it with `design: "<name>"`,
// or per board page with `designByPage`. What downloads is the file cleaned for reading: HTML
// comments and frontmatter `#` lines are working notes, and stay in the repo. The files are
// bundled at build time, so a deploy is what updates them.

import type { DesignStyle } from "./projects";
import { saveBlob } from "./zip";

export type DesignFile = DesignStyle;

/** Kept for the board's call site: a project's file is the file, whatever the flags say. */
export function designFileFor(style: DesignStyle, _flagged: boolean): DesignFile {
  return style;
}

/** Every design file in the app, loaded on click (most visits never ask for one). */
const SOURCES = import.meta.glob("/design-systems/*.md", { query: "?raw", import: "default" }) as Record<string, () => Promise<string>>;

const title = (name: string) => name.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

/** What the menu row says, and what the file is called on the person's disk. */
export function designFileInfo(style: DesignFile): { label: string; filename: string } {
  return { label: title(style), filename: `${title(style).replace(/ /g, "-")}.md` };
}

/** The frontmatter block. Anchored per line, and lazy, so the first `---` pair wins over any
 *  rule further down the body. */
const FRONTMATTER = /^---\n([\s\S]*?)\n---/m;

/** The file as the reader gets it: no HTML comments, no `#` lines in the frontmatter, and
 *  nothing before the opening `---`. */
export function cleanDesignFile(text: string): string {
  const s = text.replace(/<!--[\s\S]*?-->\n?/g, "");
  const m = s.match(FRONTMATTER);
  const out = m
    ? s.slice(0, m.index) +
      "---\n" +
      m[1]!.split("\n").filter((line) => !/^\s*#/.test(line)).join("\n") +
      "\n---" +
      s.slice(m.index! + m[0].length)
    : s;
  return out.replace(/^\n+/, "").replace(/\n{3,}/g, "\n\n").replace(/\s*$/, "\n");
}

/** Builds the file for `style` and hands it to the browser's downloader. */
export async function downloadDesignFile(style: DesignFile): Promise<void> {
  const load = SOURCES[`/design-systems/${style}.md`];
  if (!load) throw new Error(`design-systems/${style}.md not found`);
  const text = cleanDesignFile(await load());
  saveBlob(new Blob([text], { type: "text/markdown;charset=utf-8" }), designFileInfo(style).filename);
}
