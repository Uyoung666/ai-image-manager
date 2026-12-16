import fs from "node:fs";
import path from "node:path";
import { expect } from "@playwright/test";
import { createTestRuntime, launchTestApp, test } from "./helpers/test-runtime";

// Exercise production React, translations, styles and actions without model
// staging, network access, or a user profile. Only the IPC provider is fake.
test("AI persistence progress remains usable while readiness is busy", async () => {
  test.setTimeout(30_000);
  const root = createTestRuntime("ai-persistence");
  const { build } = await import("vite");
  const { default: tailwind } = await import("@tailwindcss/vite");
  const entry = path.join(root, "main.cjs");
  fs.writeFileSync(
    entry,
    `
 const {app,BrowserWindow}=require("electron");
 const path=require("node:path");
 app.setPath("userData",__dirname);
 app.whenReady().then(()=>{
  const win=new BrowserWindow({show:false,width:900,height:600,webPreferences:{backgroundThrottling:false}});
  win.loadFile(path.join(__dirname,"dist","index.html"));
 });
 `
  );
  fs.writeFileSync(
    path.join(root, "index.html"),
    '<main id="root"></main><script type="module" src="./app.tsx"></script>'
  );
  fs.writeFileSync(
    path.join(root, "app.tsx"),
    `
 import "@/styles/global.css";
 import React from "react";
 import {createRoot} from "react-dom/client";
 import i18n from "i18next";
 import {initReactI18next} from "react-i18next";
 import en from "@/localization/english-renderer.json";
 import {AiProgressBar} from "@/components/AiProgressBar";
 i18n.use(initReactI18next).init({lng:"en",resources:{en:{translation:en}}});
 createRoot(document.querySelector("main")).render(<AiProgressBar/>);
 `
  );
  const mock = path.join(root, "ipc.ts");
  fs.writeFileSync(
    mock,
    `
 let state="running";
 export const ipc={client:{photos:{
 getAiProgress:async()=>state==="failed"?{processed:0,total:200,isActive:false,phase:"error",controlState:"idle",error:"Storage unavailable",currentFile:""}:state==="idle"?{processed:0,total:0,isActive:false,phase:"idle",controlState:"idle",currentFile:""}:({processed:100,persisted:50,inferred:100,pendingPersistence:50,total:200,
 isActive:state==="running",controlState:state,isPaused:state==="paused",
 phase:state==="idle"?"idle":"embedding", currentFile:""}),
 getAiStatus:()=>new Promise(()=>{}),
 pauseAiIndexing:async()=>{state="paused"},
 resumeAiIndexing:async()=>{state="running"},
 cancelAiIndexing:async()=>{state="idle"},
 startAiIndexing:async()=>{state=state==="failed"?"running":"failed"}
 }}};
 export function openExternalLink(){}
 `
  );
  await build({
    root,
    configFile: false,
    base: "./",
    logLevel: "error",
    plugins: [tailwind()],
    resolve: {
      alias: {
        "@/ipc/manager": mock,
        "@/actions/shell": mock,
        "@": path.resolve("src"),
      },
    },
  });
  const app = await launchTestApp(root, {
    args: ["--disable-gpu", `--user-data-dir=${root}`, entry],
  });
  try {
    const page = await app.firstWindow();
    const click = async (name: string) => {
      const button = page.getByRole("button", { name, exact: true });
      await expect(button).toBeEnabled();
      expect(
        await button.evaluate((node) => {
          const rect = node.getBoundingClientRect();
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            rect.x >= 0 &&
            rect.y >= 0 &&
            rect.right <= innerWidth &&
            rect.bottom <= innerHeight
          );
        })
      ).toBe(true);
      await button.press("Enter");
    };
    for (const [width, height] of [
      [720, 480],
      [900, 600],
      [1280, 800],
    ]) {
      await app.evaluate(
        ({ BrowserWindow }, size) =>
          BrowserWindow.getAllWindows()[0].setContentSize(size[0], size[1]),
        [width, height]
      );
      await expect
        .poll(() => page.evaluate(() => [innerWidth, innerHeight]))
        .toEqual([width, height]);
      await expect(page.getByText("25%")).toBeVisible();
      await expect(
        page.getByText("Inferred 100 · Waiting to save 50")
      ).toBeVisible();
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth &&
            (document.querySelector("main")?.scrollWidth ??
              Number.POSITIVE_INFINITY) <= innerWidth
        )
      ).toBe(true);
      await click("Pause");
      await click("Resume");
      await click("Pause");
      await click("Cancel");
      await click("Start AI Indexing");
      await click("Retry");
      await expect(page.getByText("25%")).toBeVisible();
    }
  } finally {
    await app.close();
  }
});
