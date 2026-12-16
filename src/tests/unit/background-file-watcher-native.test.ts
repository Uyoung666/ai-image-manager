/** @vitest-environment node */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { createBackgroundWatcher } from "@/services/background-file-watcher";
import { TestRuntime } from "../helpers/test-runtime";

const RUNTIME_MARKER = /\.aim-test-runtime/;

it("registers real native watches off the main thread and releases them before cleanup", async () => {
  const runtime = new TestRuntime("file-watcher-native");
  const target = path.join(runtime.root, "photo.webp");
  const watcher = createBackgroundWatcher(runtime.root, {
    ignored: [RUNTIME_MARKER],
    ignoreInitial: true,
    ignorePermissionErrors: true,
    depth: 10,
    awaitWriteFinish: { stabilityThreshold: 80, pollInterval: 20 },
  });
  try {
    await new Promise<void>((resolve, reject) => {
      watcher.on("ready", resolve).on("error", reject);
    });
    const added = new Promise<string>((resolve) => watcher.on("add", resolve));
    await fs.promises.writeFile(target, "isolated watcher fixture");
    expect(path.resolve(await added)).toBe(target);
    const changed = new Promise<string>((resolve) =>
      watcher.on("change", resolve)
    );
    await fs.promises.appendFile(target, " changed");
    expect(path.resolve(await changed)).toBe(target);
    const removed = new Promise<string>((resolve) =>
      watcher.on("unlink", resolve)
    );
    await fs.promises.unlink(target);
    expect(path.resolve(await removed)).toBe(target);
    const folder = path.join(runtime.root, "empty-directory");
    const addedDirectory = new Promise<string>((resolve) =>
      watcher.on("addDir", resolve)
    );
    await fs.promises.mkdir(folder);
    expect(path.resolve(await addedDirectory)).toBe(folder);
    const removedDirectory = new Promise<string>((resolve) =>
      watcher.on("unlinkDir", resolve)
    );
    await fs.promises.rmdir(folder);
    expect(path.resolve(await removedDirectory)).toBe(folder);
  } finally {
    await watcher.close();
    expect(runtime.cleanup().status).toBe("deleted");
  }
}, 15_000);

it.runIf(process.platform === "win32")(
  "keeps one recursive root independent of file count across restarts",
  async () => {
    const runtime = new TestRuntime("watcher-handles");
    const handles = () =>
      Number(
        execFileSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-Command",
            `(Get-Process -Id ${process.pid}).HandleCount`,
          ],
          { encoding: "utf8", windowsHide: true, timeout: 3000 }
        ).trim()
      );
    async function measure() {
      const watcher = createBackgroundWatcher(runtime.root, {
        ignored: [RUNTIME_MARKER],
        ignoreInitial: true,
        ignorePermissionErrors: true,
        awaitWriteFinish: { stabilityThreshold: 80, pollInterval: 20 },
      });
      try {
        await new Promise<void>((resolve, reject) =>
          watcher.on("ready", resolve).on("error", reject)
        );
        return handles();
      } finally {
        await watcher.close();
      }
    }
    try {
      await measure();
      const baseline = handles();
      const small = await measure();
      for (let i = 0; i < 128; i++) {
        const dir = path.join(runtime.root, String(i % 8));
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `${i}.jpg`), "fixture");
      }
      const large = await measure();
      const closed = handles();
      console.info("Watcher handles", { baseline, small, large, closed });
      expect(large - small).toBeLessThan(12);
      expect(closed - baseline).toBeLessThan(8);
    } finally {
      expect(runtime.cleanup().status).toBe("deleted");
    }
  },
  30_000
);
