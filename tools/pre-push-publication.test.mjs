import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const hook = fileURLToPath(new URL("../.githooks/pre-push", import.meta.url));
const authorizedUrl = "https://github.com/zxh1463114801-bot/deepwrite.git";
const authorizationKey = "deepwrite.authorizedTavernPublication";
const roots = [];
const env = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null"
};
for (const key of Object.keys(env)) {
  if (
    /^GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG_COUNT|CONFIG_KEY_\d+|CONFIG_VALUE_\d+)$/.test(
      key
    )
  )
    delete env[key];
}

function git(root, ...args) {
  const result = spawnSync("git", args, { cwd: root, env, encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

const shell =
  process.platform === "win32"
    ? resolve(git(tmpdir(), "--exec-path"), "../../../bin/sh.exe")
    : "sh";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "deepwrite-push-publication-"));
  roots.push(root);
  git(root, "init", "--initial-branch=main");
  git(root, "config", "user.name", "Synthetic Test");
  git(root, "config", "user.email", "test@example.invalid");
  git(
    root,
    "-c",
    "core.hooksPath=",
    "commit",
    "--allow-empty",
    "-m",
    "Synthetic base"
  );
  const base = git(root, "rev-parse", "HEAD");
  git(root, "checkout", "-b", "tavern");
  git(
    root,
    "-c",
    "core.hooksPath=",
    "commit",
    "--allow-empty",
    "-m",
    "Synthetic tavern"
  );
  return { root, base, sha: git(root, "rev-parse", "HEAD") };
}

function runHook(
  f,
  {
    authorization = f.sha,
    url = authorizedUrl,
    localRef = "refs/heads/tavern",
    remoteRef = "refs/heads/tavern",
    sha = f.sha
  } = {}
) {
  if (authorization !== null)
    git(f.root, "config", "--local", authorizationKey, authorization);
  const result = spawnSync(shell, [hook, "publication-test", url], {
    cwd: f.root,
    env,
    encoding: "utf8",
    input: `${localRef} ${sha} ${remoteRef} ${"0".repeat(40)}\n`
  });
  if (result.error) throw result.error;
  return result;
}

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

describe("exact-commit tavern publication authorization", () => {
  it("allows only the authorized SHA and fork ref", () => {
    expect(runHook(fixture()).status).toBe(0);
  });

  it.each([
    ["missing authorization", { authorization: null }],
    ["wrong SHA", { authorization: "1".repeat(40) }],
    ["upstream URL", { url: "https://github.com/DeepWrite-AI/deepwrite.git" }],
    ["URL suffix", { url: `${authorizedUrl}/` }],
    ["different remote ref", { remoteRef: "refs/heads/publication" }],
    ["different local ref", { localRef: "refs/heads/publication" }]
  ])("rejects %s", (_name, options) => {
    expect(runHook(fixture(), options).status).toBe(1);
  });

  it("retains ancestor protection for renamed branches", () => {
    const f = fixture();
    git(f.root, "branch", "publication", f.sha);
    expect(
      runHook(f, {
        localRef: "refs/heads/publication",
        remoteRef: "refs/heads/publication"
      }).status
    ).toBe(1);
  });

  it("leaves an unrelated main commit push unaffected", () => {
    const f = fixture();
    expect(
      runHook(f, {
        authorization: null,
        localRef: "refs/heads/main",
        remoteRef: "refs/heads/main",
        sha: f.base
      }).status
    ).toBe(0);
  });
});
