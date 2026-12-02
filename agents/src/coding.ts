import { mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import type { Rule, ToolDef } from "@aoa-dev/sdk";

const obj = (a: unknown) => (a && typeof a === "object" ? (a as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** Resolves `p` inside `root`, refusing anything (symlinks included) that lands outside it, and the .git folder. */
export async function inside(root: string, p: string): Promise<string> {
  if (isAbsolute(p)) throw new Error("use a path relative to the repo");
  const full = resolve(root, p);
  const rel = relative(root, full);
  // On Windows a path on another drive comes back absolute, so that counts as outside too.
  if (rel.startsWith("..") || isAbsolute(rel) || rel.split(/[\\/]/)[0]?.toLowerCase() === ".git") throw new Error(`path outside the repo: ${p}`);
  let probe = full;
  for (;;) {
    try {
      const real = await realpath(probe);
      const r = relative(await realpath(root), real);
      if (r.startsWith("..") || isAbsolute(r)) throw new Error(`path outside the repo: ${p}`);
      return full;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      const up = dirname(probe);
      if (up === probe) return full;
      probe = up;
    }
  }
}

export function codingTools(root: string): ToolDef[] {
  return [
    {
      name: "repo_list",
      description: "List files and folders in a repo folder (path relative to the repo root; default the root).",
      schema: { type: "object", properties: { path: { type: "string" } } },
      risk: "low",
      async execute(a) {
        const dir = await inside(root, str(obj(a).path) || ".");
        const entries = await readdir(dir, { withFileTypes: true });
        return entries.filter((e) => e.name !== ".git").map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
      },
    },
    {
      name: "repo_read_file",
      description: "Read a text file in the repo.",
      schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      risk: "low",
      async execute(a) {
        const text = await readFile(await inside(root, str(obj(a).path)), "utf8");
        return text.length > 60000 ? `${text.slice(0, 60000)}\n…(truncated)` : text;
      },
    },
    {
      name: "repo_write_file",
      description: "Create or replace a text file in the repo. Only allowed while a `claude/` branch is checked out.",
      schema: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
      risk: "low",
      async execute(a) {
        const branch = (await sh(root, ["git", "branch", "--show-current"])).out.trim();
        if (!branch.startsWith("claude/")) throw new Error(`check out a claude/ branch first (on "${branch || "none"}")`);
        const file = await inside(root, str(obj(a).path));
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, str(obj(a).content));
        return { written: relative(root, file) };
      },
    },
    {
      name: "run",
      description:
        "Run a command in the repo, e.g. `git status`, `gh issue list --label claude --state open`, `bun test`. Common git/gh/test commands run at once; anything else waits for the user's approval.",
      schema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
      risk: "high",
      async execute(a) {
        const r = await sh(root, shellArgv(str(obj(a).command)), 10 * 60_000);
        return { exitCode: r.code, output: r.out.length > 20000 ? `…${r.out.slice(-20000)}` : r.out };
      },
    },
  ];
}

/** The command line that runs `command` in this platform's shell: PowerShell on Windows, bash elsewhere. */
export function shellArgv(command: string, platform: string = process.platform): string[] {
  return platform === "win32" ? ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", command] : ["bash", "-lc", command];
}

async function sh(cwd: string, argv: string[], timeout = 60_000) {
  const p = Bun.spawn(argv, { cwd, stdout: "pipe", stderr: "pipe", timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out: out + (err ? `\n${err}` : "") };
}

const SAFE = [
  /^git (status|diff|log|show|branch|fetch|pull --ff-only|add|commit -m|restore|switch|checkout)( |$)/,
  /^git checkout -b claude\/[\w./-]+( origin\/main)?$/,
  /^git push( -u)? origin claude\/[\w./-]+$/,
  /^gh issue (list|view|comment)( |$)/,
  /^gh pr (list|view|create|diff|checks)( |$)/,
  /^(bun|npm|pnpm|yarn) (test|run test|run lint|run typecheck|install)( |$)/,
];

/**
 * The coding agent's command rules: obvious git/gh/test commands run without asking; pushing or committing to main
 * is blocked outright; anything with shell chaining, redirection or substitution, and anything else, asks the user.
 */
export const commandRules: Rule[] = [
  {
    name: "never-main",
    match(call) {
      if (call.tool !== "run") return null;
      const c = str(obj(call.args).command);
      const push = /\bgit\s+push\b/.test(c);
      return (push && /\b(main|master|HEAD)\b|--force|\s-f\b|--mirror|--delete/.test(c)) || /\bgh\s+(pr\s+merge|repo\s+(delete|edit)|secret|api)\b/.test(c) ? "block" : null;
    },
  },
  {
    name: "safe-commands",
    match(call) {
      if (call.tool !== "run") return null;
      const c = str(obj(call.args).command).trim();
      // Shell chaining, pipes, redirects, substitution, and (for PowerShell) bracketed expressions all go to the user.
      if (/[;&|`$<>(){}\n\\]/.test(c.replace(/"[^"$`\\]*"|'[^']*'/g, '""'))) return null;
      return SAFE.some((re) => re.test(c)) ? "allow" : null;
    },
  },
];

