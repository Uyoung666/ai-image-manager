import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  Menu,
  Notification,
  nativeImage,
  nativeTheme,
  powerMonitor,
  protocol,
  screen,
  shell,
  Tray,
} from "electron";
import { ipcMain } from "electron/main";
import started from "electron-squirrel-startup";
import Store from "electron-store";
import { exiftool } from "exiftool-vendored";
import sharp from "sharp";
import { getDatabase } from "@/db";
import { appSettings, folders, photos } from "@/db/schema";
import { ipcContext } from "@/ipc/context";
import { cleanupExpiredTrash } from "@/ipc/photos/handlers/mutations";
import {
  getMainLocaleText,
  initializeMainLocalization,
  onMainLocaleChanged,
  syncLegacyRendererLocale,
} from "@/localization/main-runtime";
import { getActiveFaceModel } from "@/services/ai/face-model-config";
import {
  getEmbeddingModelFile,
  getTranslationModelFile,
} from "@/services/ai/model-config";
import { copyModelsOnce } from "@/services/ai/model-loader";
import {
  createDevLoadingWindow,
  createDevStartupWindow,
  devStartupDocument,
} from "@/services/dev-startup-window";
import {
  appendDiagnosticLog,
  installConsoleDiagnostics,
  recordDiagnosticIncident,
} from "@/services/diagnostics";
import {
  DiagnosticSanitizer,
  sanitizeRendererRoute,
} from "@/services/diagnostics/sanitizer";
import { cancelFaceDetection } from "@/services/face-detector";
import { shutdownFacePool } from "@/services/face-worker-pool";
import { decodeHeifDisplay } from "@/services/heif-input";
import {
  getHttpServerAuthToken,
  getHttpServerPort,
  loadPhotoThumbnail,
  startHttpServerEarly,
} from "@/services/http-server";
import { isLibraryDirectoryChanging } from "@/services/library-directory";
import { assertLibraryFileReady } from "@/services/library-file-guard";
import { waitForLibraryForegroundIdle } from "@/services/library-foreground";
import { MODEL_MANIFEST, verifyModelFile } from "@/services/model-downloader";
import {
  configurePluginManager,
  registerPluginProtocols,
} from "@/services/plugin-manager";
import { extractRawPreview, isRawFile } from "@/services/raw-preview";
import { registry, ServiceLevel } from "@/services/registry";
import {
  getSendToFilePaths,
  setupSendToShortcut,
} from "@/services/sendto-integration";
import { getSetting } from "@/services/settings-manager";
import { thumbnailSourceIdentity } from "@/services/thumbnail-identity";
import { generateThumbnail, getThumbnailDir } from "@/services/thumbnailer";
import {
  beginChildProcessShutdown,
  getTrackedChildProcessCount,
  terminateTrackedChildProcesses,
  terminateTrackedChildProcessesSync,
} from "@/services/tracked-child-processes";
import {
  failUpdateStartup,
  installUpdate,
  isUpdateInstallationActive,
  isUpdateQuitAllowed,
  resumeUpdateConfirmation,
  startUpdateManager,
  stopUpdateManager,
  suspendUpdateConfirmation,
  updateCriticalServicesReady,
  updateStartupDocumentChanged,
} from "@/services/update-manager";
import { getUpdateState } from "@/services/update-state";
import {
  createWanderLifecycleBridge,
  type WanderLifecycleBridge,
} from "@/services/wander-lifecycle";
import {
  createBeforeQuitHandler,
  destroyTraySafely,
  observeWindowLoad,
  showOrCreateWindow,
} from "@/services/window-tray-lifecycle";
import {
  APP_PREFERENCE_DEFAULTS,
  APP_PREFERENCE_KEYS,
  parseBooleanPreference,
  parseCloseBehavior,
} from "@/types/app-preferences";
import { VIDEO_MIME_TYPES } from "@/types/media";
import { getDataPath, initDataPath } from "@/utils/data-path";
import { getFolderPaths } from "@/utils/folder-paths";
import { isGifPath } from "@/utils/media-capabilities";
import { isBenignRendererErrorMessage } from "@/utils/renderer-error-filter";
import {
  createWindowsAppDetails,
  getWindowsAppId,
} from "@/utils/windows-app-details";
import { cleanupBrokenLegacyStartMenuShortcut } from "@/utils/windows-shortcut-cleanup";
import { gifCoverPage } from "../scripts/gif-frames.mjs";
import { IPC_CHANNELS, inDevelopment } from "./constants";
import { ASCII_OCEAN_MANIFEST } from "./plugins/builtins/ascii-ocean-manifest";
import { NEBULA_GLASS_MANIFEST } from "./plugins/builtins/nebula-glass-manifest";
import { OFFICIAL_LOCALE_TRUSTED_KEYS } from "./plugins/trusted-locale-keys";
import { createLogger } from "./utils/logger.js";
import { getBasePath } from "./utils/path";
import { resolveSafePath } from "./utils/path-security.js";

configurePluginManager(
  [NEBULA_GLASS_MANIFEST, ASCII_OCEAN_MANIFEST],
  OFFICIAL_LOCALE_TRUSTED_KEYS
);

const log = createLogger("main");
installConsoleDiagnostics();
const QUIT_CLEANUP_TIMEOUT_MS = 8000;

// ── Squirrel startup event handling ──────────────────────────────────
if (started) {
  app.quit();
}

// Bootstrap selects the profile before this module loads.
const e2eUserDataDir = process.env.AI_IMAGE_MANAGER_E2E_USER_DATA_DIR;
const isE2E =
  app.commandLine.hasSwitch("e2e") ||
  process.argv.includes("--e2e") ||
  process.env.CI === "e2e" ||
  Boolean(e2eUserDataDir);

// ── Single instance lock ─────────────────────────────────────────────
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}

let logDir: string | null = null;
const legacyLogSanitizer = new DiagnosticSanitizer();

// ── Log directory (scoped to app userData, not AppData root) ─────────
logDir = path.join(app.getPath("userData"), "logs");
fs.mkdirSync(logDir, { recursive: true });
fs.writeFileSync(
  path.join(logDir, "startup.log"),
  `STARTUP ${new Date().toISOString()} argv=${legacyLogSanitizer.sanitize(JSON.stringify(process.argv))}\n`,
  { flag: "a" }
);

app.on("child-process-gone", (_event, details) => {
  if (details.reason === "clean-exit") {
    return;
  }
  const message = `${details.type} process exited: ${details.reason} (${details.exitCode})`;
  const incident = recordDiagnosticIncident({
    source: "worker-crash",
    message,
  });
  appendDiagnosticLog({
    incidentId: incident.id,
    level: "error",
    message,
    module: details.name || details.type,
    process: "worker",
  });
});

function appendStartupLog(filename: string, message: string) {
  if (!logDir) {
    return;
  }
  try {
    fs.writeFileSync(
      path.join(logDir, filename),
      `${legacyLogSanitizer.sanitize(message)}\n`,
      { flag: "a" }
    );
  } catch {
    /* best-effort */
  }
}

function logMain(message: string) {
  appendStartupLog("main.log", `${new Date().toISOString()} ${message}`);
}

function summarizePathState(label: string, targetPath: string): string {
  try {
    const exists = fs.existsSync(targetPath);
    if (!exists) {
      return `${label}: MISSING ${targetPath}`;
    }
    const stats = fs.statSync(targetPath);
    const kind = stats.isDirectory() ? "dir" : "file";
    return `${label}: OK ${kind} ${targetPath}`;
  } catch (error) {
    return `${label}: ERROR ${targetPath} :: ${(error as Error).message}`;
  }
}

function logPackagedPathDiagnostics() {
  const appPath = app.getAppPath();
  const diagnostics = [
    `[Diag] isPackaged=${String(app.isPackaged)}`,
    `[Diag] process.execPath=${process.execPath}`,
    `[Diag] app.getPath(userData)=${app.getPath("userData")}`,
    `[Diag] app.getAppPath()=${appPath}`,
    `[Diag] process.resourcesPath=${process.resourcesPath}`,
    summarizePathState(
      "app-exe",
      path.join(path.dirname(appPath), "ai-image-manager.exe")
    ),
    summarizePathState("resources-dir", process.resourcesPath),
    summarizePathState(
      "app.asar",
      path.join(process.resourcesPath, "app.asar")
    ),
    summarizePathState(
      "asar-unpacked-transformers",
      path.join(
        process.resourcesPath,
        "app.asar.unpacked",
        "node_modules",
        "@xenova",
        "transformers",
        "package.json"
      )
    ),
    summarizePathState(
      "asar-unpacked-embed-worker",
      path.join(
        process.resourcesPath,
        "app.asar.unpacked",
        "scripts",
        "embed-worker.mjs"
      )
    ),
    summarizePathState(
      "asar-unpacked-face-worker",
      path.join(
        process.resourcesPath,
        "app.asar.unpacked",
        "scripts",
        "face-worker.mjs"
      )
    ),
    summarizePathState(
      "resource-model",
      getEmbeddingModelFile(
        path.join(process.resourcesPath, "models-release"),
        "vision_model_quantized.onnx"
      )
    ),
    summarizePathState(
      "cached-model",
      getEmbeddingModelFile(
        path.join(getDataPath(), "models"),
        "vision_model_quantized.onnx"
      )
    ),
  ];

  for (const line of diagnostics) {
    log.info(line);
    appendStartupLog("startup.log", line);
    appendStartupLog("whenReady.log", line);
  }
}

// ── Window & tray references ─────────────────────────────────────────
let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let wanderLifecycleBridge: WanderLifecycleBridge | null = null;
// True once before-quit fires — distinguishes "user clicked close" (hide to
// tray) from "app actually quitting" (e.g. relaunch, tray menu Exit, OS
// shutdown). Without this flag, every close is intercepted and app.quit()
// becomes a no-op, breaking app.relaunch() and similar flows.
let isQuitting = false;
const backgroundStartupController = new AbortController();
let devStartupWindow: ReturnType<typeof createDevStartupWindow> | null = null;

function ensureDevStartupWindow() {
  if (
    typeof MAIN_WINDOW_VITE_DEV_SERVER_URL === "undefined" ||
    devStartupWindow?.pending ||
    isQuitting
  ) {
    return;
  }
  const title = getMainLocaleText("tooltip");
  const createdAt = Date.now();
  devStartupWindow = createDevStartupWindow({
    createLoadingWindow: () => {
      const window = createDevLoadingWindow(title, getIconPath());
      applyWindowsAppDetails(window);
      return window;
    },
    document: devStartupDocument(
      title,
      getSetting(APP_PREFERENCE_KEYS.reduceMotion) === "true"
    ),
    quit: () => app.quit(),
    onShown: () =>
      log.info(
        { elapsedMs: Date.now() - createdAt },
        "Dev loading window visible"
      ),
    onHandoff: (firstFrameAt) =>
      log.info(
        { firstFrameAt, handoffDelayMs: Date.now() - firstFrameAt },
        "Dev renderer first frame displayed"
      ),
    onSlow: () =>
      log.warn(
        "Dev renderer has not produced its first frame after 30 seconds"
      ),
    onError: (error) =>
      log.warn({ err: error }, "Dev startup frame observation failed"),
  });
}

// Periodic trash cleanup timer (runs every 6 hours to enforce 30-day retention)
let trashCleanupTimer: ReturnType<typeof setInterval> | null = null;
const TRASH_CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours

// ── Window state store (lazy init) ───────────────────────────────────
let windowStore: Store<{
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  isMaximized?: boolean;
  trayMinimizeHinted: boolean;
}>;

function getWindowStore() {
  if (!windowStore) {
    windowStore = new Store<{
      x?: number;
      y?: number;
      width?: number;
      height?: number;
      isMaximized?: boolean;
      trayMinimizeHinted: boolean;
    }>({
      name: "window-state",
      defaults: { width: 1280, height: 800, trayMinimizeHinted: false },
    });
  }
  return windowStore;
}

function getWindowPreferences() {
  try {
    return {
      closeBehavior: parseCloseBehavior(
        getSetting(APP_PREFERENCE_KEYS.closeBehavior)
      ),
      rememberBounds: parseBooleanPreference(
        getSetting(APP_PREFERENCE_KEYS.rememberBounds),
        APP_PREFERENCE_DEFAULTS.rememberBounds
      ),
    };
  } catch {
    return {
      closeBehavior: APP_PREFERENCE_DEFAULTS.closeBehavior,
      rememberBounds: APP_PREFERENCE_DEFAULTS.rememberBounds,
    };
  }
}

function isBoundsVisible(bounds: {
  height: number;
  width: number;
  x: number;
  y: number;
}): boolean {
  try {
    return screen.getAllDisplays().some((display) => {
      const right = Math.min(
        bounds.x + bounds.width,
        display.workArea.x + display.workArea.width
      );
      const bottom = Math.min(
        bounds.y + bounds.height,
        display.workArea.y + display.workArea.height
      );
      const left = Math.max(bounds.x, display.workArea.x);
      const top = Math.max(bounds.y, display.workArea.y);
      return right - left >= 32 && bottom - top >= 32;
    });
  } catch {
    return false;
  }
}

function showMainWindow() {
  if (isQuitting) {
    return;
  }
  if (devStartupWindow?.pending) {
    devStartupWindow.show();
    return;
  }
  try {
    showOrCreateWindow({
      createWindow: () => {
        mainWindow = null;
        createWindow(getHttpServerPort() ?? 0, getHttpServerAuthToken());
      },
      isQuitting,
      window: mainWindow,
    });
  } catch (error) {
    log.error({ err: error }, "Failed to show or recreate main window");
  }
}

// ── Main-process localization ──────────────────────────────────────
type TrayLabelKey =
  | "closeWindowQuestion"
  | "closeWindowTitle"
  | "launchAtStartup"
  | "minimizeToTray"
  | "quit"
  | "showWindow"
  | "tooltip";

function tTray(key: TrayLabelKey): string {
  return getMainLocaleText(key);
}

// ── Tray icon ────────────────────────────────────────────────────────
function getIconPath(): string {
  const filename = process.platform === "win32" ? "icon.ico" : "icon.png";
  if (app.isPackaged) {
    return path.join(process.resourcesPath, filename);
  }
  return path.join(app.getAppPath(), "assets", filename);
}

function applyWindowsAppDetails(window: BrowserWindow): void {
  if (process.platform !== "win32") {
    return;
  }
  window.setAppDetails(
    createWindowsAppDetails({
      isPackaged: app.isPackaged,
      executablePath: process.execPath,
      appPath: app.getAppPath(),
      iconPath: getIconPath(),
    })
  );
}

function buildTrayMenu(): Electron.Menu {
  return Menu.buildFromTemplate([
    {
      label: tTray("showWindow"),
      click: () => {
        showMainWindow();
      },
    },
    { type: "separator" },
    {
      label: tTray("launchAtStartup"),
      type: "checkbox",
      checked: app.getLoginItemSettings().openAtLogin,
      click: (menuItem) => {
        app.setLoginItemSettings({ openAtLogin: menuItem.checked });
      },
    },
    { type: "separator" },
    {
      label: tTray("quit"),
      click: () => {
        app.quit();
      },
    },
  ]);
}

function rebuildTrayMenu() {
  if (tray) {
    tray.setContextMenu(buildTrayMenu());
    tray.setToolTip(tTray("tooltip"));
  }
}

// The runtime owns the active main catalog; this listener keeps an already
// created tray synchronized after an atomic language commit or preview.
onMainLocaleChanged(rebuildTrayMenu);

function createTray() {
  const iconPath = getIconPath();
  if (fs.existsSync(iconPath)) {
    const img = nativeImage.createFromPath(iconPath);
    tray = new Tray(
      process.platform === "win32"
        ? iconPath
        : img.resize({ width: 16, height: 16 })
    );
  } else {
    tray = new Tray(nativeImage.createEmpty());
  }
  tray.setToolTip(tTray("tooltip"));

  tray.setContextMenu(buildTrayMenu());

  tray.on("double-click", () => {
    showMainWindow();
  });
}

function destroyTray() {
  const currentTray = tray;
  tray = null;
  if (!currentTray) {
    return;
  }

  const destroyed = destroyTraySafely(currentTray, (error) => {
    log.warn({ err: error }, "Failed to destroy tray during quit");
  });
  if (destroyed) {
    log.info("Tray destroyed during quit");
  }
}

// ── Global shortcuts ─────────────────────────────────────────────────
function registerGlobalShortcuts() {
  const searchRegistered = globalShortcut.register("Ctrl+Shift+F", () => {
    if (!mainWindow || isQuitting) {
      return;
    }
    showMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("global-shortcut:search");
    }
  });
  if (!searchRegistered) {
    log.warn("Failed to register global shortcut Ctrl+Shift+F");
  }

  const hideRegistered = globalShortcut.register("Ctrl+Shift+H", () => {
    if (mainWindow?.isVisible()) {
      mainWindow.hide();
    }
  });
  if (!hideRegistered) {
    log.warn("Failed to register global shortcut Ctrl+Shift+H");
  }

  log.info(
    "Global shortcuts registered: Ctrl+Shift+F (search), Ctrl+Shift+H (hide)"
  );
}

// ── MIME type mapping ────────────────────────────────────────────────
function getMimeType(ext: string): string {
  const mimeTypes: Record<string, string> = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
    ".svg": "image/svg+xml",
    ".avif": "image/avif",
    ".tiff": "image/tiff",
    ".tif": "image/tiff",
    ".heic": "image/heic",
    ".heif": "image/heif",
    // RAW camera formats
    ".cr2": "image/x-canon-cr2",
    ".cr3": "image/x-canon-cr3",
    ".nef": "image/x-nikon-nef",
    ".nrw": "image/x-nikon-nrw",
    ".arw": "image/x-sony-arw",
    ".srf": "image/x-sony-srf",
    ".sr2": "image/x-sony-sr2",
    ".dng": "image/x-adobe-dng",
    ".orf": "image/x-olympus-orf",
    ".rw2": "image/x-panasonic-rw2",
    ".raf": "image/x-fujifilm-raf",
    ".pef": "image/x-pentax-pef",
    ".rwl": "image/x-leica-rwl",
    ".3fr": "image/x-hasselblad-3fr",
    ".raw": "image/x-raw",
  };
  return mimeTypes[ext] ?? "image/jpeg";
}

// ── I/O 信号量：限制 local-media:// 协议的并发文件操作 ──────────
// 防止快速滚动时数十个并发 readFile + sharp 打爆磁盘 I/O。
// 信号量在模块顶层创建，生命周期 = 应用生命周期。
class IoSemaphore {
  private running = 0;
  private readonly pending: Array<() => void> = [];
  private readonly max: number;

  constructor(max: number) {
    this.max = max;
  }

  acquire(): Promise<void> {
    if (this.running < this.max) {
      this.running++;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.pending.push(resolve);
    });
  }

  release(): void {
    this.running--;
    const next = this.pending.shift();
    if (next) {
      this.running++;
      next();
    }
  }
}

const mediaSemaphore = new IoSemaphore(16);

// ── 文件夹列表缓存 ── 由 @/utils/folder-paths 集中管理，供 local-media 协议、
// HTTP 服务器的路径安全校验和索引模块共用。
// 缓存 TTL 10 秒；索引变更（新建/删除文件夹）通过 invalidateFoldersCache() 主动失效。
//
// ── AI model availability (copy from resources or dev paths) ─────────

async function verifyCurrentFaceModels(modelsDir: string): Promise<{
  invalidFiles: string[];
  valid: boolean;
}> {
  const activeFaceModel = getActiveFaceModel();
  const invalidFiles: string[] = [];

  for (const fileName of activeFaceModel.modelFiles) {
    const entry = MODEL_MANIFEST.find(
      (candidate) =>
        candidate.subPath === "face" && candidate.fileName === fileName
    );
    const filePath = path.join(modelsDir, "face", fileName);
    if (
      !(
        entry &&
        (await verifyModelFile(filePath, entry.sha256, entry.sizeBytes))
      )
    ) {
      invalidFiles.push(fileName);
    }
  }

  return { invalidFiles, valid: invalidFiles.length === 0 };
}

async function hasCurrentModels(modelsDir: string): Promise<boolean> {
  const markers = [
    getEmbeddingModelFile(modelsDir, "vision_model_quantized.onnx"),
    getTranslationModelFile(modelsDir, "encoder_model_quantized.onnx"),
    getTranslationModelFile(modelsDir, "decoder_model_merged_quantized.onnx"),
  ];
  const faceValidation = await verifyCurrentFaceModels(modelsDir);
  return (
    markers.every((marker) => fs.existsSync(marker)) && faceValidation.valid
  );
}

async function copyBundledModels(modelsDir: string): Promise<void> {
  const bundledModels = path.join(process.resourcesPath, "models-release");
  const bundledMarker = getEmbeddingModelFile(
    bundledModels,
    "vision_model_quantized.onnx"
  );
  const bundledFaceValidation = await verifyCurrentFaceModels(bundledModels);

  log.info(
    "[ensureModelAvailable] bundledModels=%s exists=%s bundledMarker=%s exists=%s faceValid=%s",
    bundledModels,
    fs.existsSync(bundledModels),
    bundledMarker,
    fs.existsSync(bundledMarker),
    bundledFaceValidation.valid
  );
  if (!(fs.existsSync(bundledMarker) && bundledFaceValidation.valid)) {
    throw new Error(
      `Bundled AI models are incomplete or failed hash verification; invalid face files: ${bundledFaceValidation.invalidFiles.join(", ") || "none"}`
    );
  }

  log.info("Copying AI models from bundled resources...");
  try {
    await copyModelsOnce();
    await fs.promises.cp(
      path.join(bundledModels, "face"),
      path.join(modelsDir, "face"),
      { recursive: true }
    );
    const copied = await hasCurrentModels(modelsDir);
    const visionMarker = getEmbeddingModelFile(
      modelsDir,
      "vision_model_quantized.onnx"
    );
    const size = fs.existsSync(visionMarker)
      ? fs.statSync(visionMarker).size
      : 0;
    log.info(
      "[ensureModelAvailable] copy done — marker exists=%s size=%d",
      copied,
      size
    );
    if (!copied || size <= 0) {
      throw new Error(
        "Copied AI models failed startup verification, including the active face model"
      );
    }
    log.info("AI models copied and current face model hashes verified");
  } catch (err) {
    log.error({ err }, "Failed to copy AI models from resources");
    throw err;
  }
}

async function copyDevModels(modelsDir: string): Promise<void> {
  const devCandidates = [
    path.join(process.cwd(), "models"),
    path.join(app.getAppPath(), "models"),
    path.join(app.getAppPath(), "..", "models"),
    path.join(app.getAppPath(), "..", "..", "models"),
  ];
  for (const candidate of devCandidates) {
    const marker = getEmbeddingModelFile(
      candidate,
      "vision_model_quantized.onnx"
    );
    log.debug({ marker }, "Checking for AI model");
    if (!fs.existsSync(marker)) {
      continue;
    }
    log.info({ source: candidate }, "Copying AI models from dev path");
    try {
      await fs.promises.cp(candidate, modelsDir, { recursive: true });
      const copiedFaceValidation = await verifyCurrentFaceModels(modelsDir);
      if (copiedFaceValidation.valid) {
        log.info("AI models copied and current face model hashes verified");
        return;
      }
      log.warn(
        {
          invalidFiles: copiedFaceValidation.invalidFiles,
          source: candidate,
        },
        "Dev model copy rejected because the active face model failed hash verification"
      );
    } catch (err) {
      log.warn({ err, source: candidate }, "Failed to copy from dev path");
    }
  }
  log.warn("AI models not found in any dev path");
}

async function ensureModelAvailable(): Promise<void> {
  const modelsDir = path.join(getDataPath(), "models");
  if (await hasCurrentModels(modelsDir)) {
    log.info(
      "AI models already cached and face hashes verified at %s",
      modelsDir
    );
    return;
  }
  if (app.isPackaged) {
    await copyBundledModels(modelsDir);
    return;
  }
  await copyDevModels(modelsDir);
}

// ── UI zoom scale ────────────────────────────────────────────────────
// Persisted via the app_settings table (key "ui.zoomScale"), applied on
// every window load so the preference survives restarts. Defaults to 1
// (follow system DPI); the settings → appearance page offers 80%–130%.
function applyUiZoomScale() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  try {
    const db = getDatabase();
    const row = db
      .select({ value: appSettings.value })
      .from(appSettings)
      .where(eq(appSettings.key, "ui.zoomScale"))
      .get();
    const parsed = Number.parseFloat(row?.value ?? "");
    const scale = Number.isFinite(parsed)
      ? Math.min(2, Math.max(0.5, parsed))
      : 1;
    mainWindow.webContents.setZoomFactor(scale);
  } catch {
    // DB not ready yet — leave the default zoom; the settings page will
    // apply the stored value the next time it changes.
  }
}

function showInitialProductionWindow(window: BrowserWindow) {
  if (
    typeof MAIN_WINDOW_VITE_DEV_SERVER_URL !== "undefined" ||
    isQuitting ||
    window.isDestroyed() ||
    mainWindow !== window
  ) {
    return;
  }
  window.show();
  window.focus();
}

function restoreMaximizedWindow(window: BrowserWindow) {
  if (devStartupWindow?.pending) {
    window.once("show", () => {
      if (!(window.isDestroyed() || isQuitting)) {
        window.maximize();
      }
    });
  } else {
    window.maximize();
  }
}

// ── Create main window ───────────────────────────────────────────────
function galleryPerfArguments(): string[] {
  return process.env.AIM_GALLERY_PERF === "1" ? ["--gallery-perf"] : [];
}

function createWindow(httpPort: number, httpAuthToken: string) {
  if (isQuitting) {
    return;
  }
  ensureDevStartupWindow();
  const modulePath = getBasePath();
  const basePath =
    path.basename(modulePath) === "chunks"
      ? path.dirname(modulePath)
      : modulePath;
  const preload = path.join(basePath, "preload.js");
  const rendererEntry = path.join(
    basePath,
    `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`
  );
  const trustedRendererUrl =
    typeof MAIN_WINDOW_VITE_DEV_SERVER_URL === "undefined"
      ? pathToFileURL(rendererEntry).toString()
      : MAIN_WINDOW_VITE_DEV_SERVER_URL;

  const store = getWindowStore();
  const windowPreferences = getWindowPreferences();
  const savedWidth = windowPreferences.rememberBounds
    ? store.get("width", 1280)
    : 1280;
  const savedHeight = windowPreferences.rememberBounds
    ? store.get("height", 800)
    : 800;
  const savedX = windowPreferences.rememberBounds ? store.get("x") : undefined;
  const savedY = windowPreferences.rememberBounds ? store.get("y") : undefined;
  const savedBounds =
    savedX !== undefined && savedY !== undefined
      ? { height: savedHeight, width: savedWidth, x: savedX, y: savedY }
      : null;

  mainWindow = new BrowserWindow({
    width: savedWidth,
    height: savedHeight,
    minWidth: 720,
    minHeight: 480,
    show: false,
    ...(savedBounds && isBoundsVisible(savedBounds)
      ? { x: savedX, y: savedY }
      : {}),
    title: "AI Image Manager",
    icon: getIconPath(),
    webPreferences: {
      additionalArguments: [
        `--http-port=${httpPort}`,
        `--http-token=${httpAuthToken}`,
        ...galleryPerfArguments(),
        ...(isE2E ? ["--e2e"] : []),
      ],
      devTools: inDevelopment,
      contextIsolation: true,
      nodeIntegration: false,
      preload,
    },
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "hidden",
    trafficLightPosition:
      process.platform === "darwin" ? { x: 12, y: 9 } : undefined,
  });

  applyWindowsAppDetails(mainWindow);
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        shell.openExternal(url).catch(() => undefined);
      }
    } catch {
      // Invalid and non-web URLs are intentionally denied.
    }
    return { action: "deny" };
  });
  const preventUntrustedNavigation = (event: Electron.Event, url: string) => {
    if (!ipcContext.isTrustedRendererUrl(url)) {
      event.preventDefault();
    }
  };
  mainWindow.webContents.on("will-navigate", preventUntrustedNavigation);
  mainWindow.webContents.on("will-redirect", preventUntrustedNavigation);

  wanderLifecycleBridge?.dispose();
  const lifecycleWindow = mainWindow;
  const lifecycleBridge = createWanderLifecycleBridge({
    powerMonitor,
    send: (state) => {
      if (!lifecycleWindow.isDestroyed()) {
        lifecycleWindow.webContents.send(IPC_CHANNELS.WANDER_LIFECYCLE, state);
      }
    },
    window: lifecycleWindow,
  });
  wanderLifecycleBridge = lifecycleBridge;

  if (windowPreferences.rememberBounds && store.get("isMaximized", false)) {
    restoreMaximizedWindow(mainWindow);
  }

  let closePromptOpen = false;
  mainWindow.on("close", (event) => {
    if (isQuitting) {
      return;
    }

    if (
      isE2E &&
      e2eUserDataDir &&
      app.commandLine.hasSwitch("e2e-locale-smoke")
    ) {
      event.preventDefault();
      app.quit();
      return;
    }
    const { closeBehavior } = getWindowPreferences();
    if (closeBehavior === "quit" || !tray) {
      event.preventDefault();
      app.quit();
      return;
    }

    event.preventDefault();
    if (closeBehavior === "tray") {
      hideMainWindowToTray();
      return;
    }

    if (closePromptOpen) {
      return;
    }
    closePromptOpen = true;
    const window = mainWindow;
    if (!window || window.isDestroyed()) {
      closePromptOpen = false;
      return;
    }
    dialog
      .showMessageBox(window, {
        buttons: [tTray("minimizeToTray"), tTray("quit")],
        cancelId: 0,
        defaultId: 0,
        message: tTray("closeWindowQuestion"),
        title: tTray("closeWindowTitle"),
        type: "question",
      })
      .then(({ response }) => {
        if (response === 1) {
          app.quit();
        } else {
          hideMainWindowToTray();
        }
      })
      .finally(() => {
        closePromptOpen = false;
      });
  });

  function hideMainWindowToTray() {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    if (!store.get("trayMinimizeHinted", false)) {
      store.set("trayMinimizeHinted", true);
      if (Notification.isSupported()) {
        new Notification({
          title: "AI Image Manager",
          body: "应用已最小化至系统托盘，双击托盘图标可重新打开",
          silent: false,
        }).show();
      }
    }
    mainWindow.hide();
  }

  const saveBounds = () => {
    if (!getWindowPreferences().rememberBounds) {
      return;
    }
    if (mainWindow?.isMaximized()) {
      store.set("isMaximized", true);
    } else {
      store.set("isMaximized", false);
      const bounds = mainWindow?.getBounds();
      if (bounds) {
        store.set({
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
        });
      }
    }
  };

  mainWindow.on("resize", saveBounds);
  mainWindow.on("move", saveBounds);
  mainWindow.on("maximize", () => {
    if (getWindowPreferences().rememberBounds) {
      store.set("isMaximized", true);
    }
    mainWindow?.webContents.send("window:maximize-change", true);
  });
  mainWindow.on("unmaximize", () => {
    if (getWindowPreferences().rememberBounds) {
      store.set("isMaximized", false);
    }
    mainWindow?.webContents.send("window:maximize-change", false);
  });
  const initialWindow = mainWindow;
  devStartupWindow?.attach(
    initialWindow,
    () => !isQuitting && mainWindow === initialWindow
  );
  mainWindow.once("ready-to-show", () => {
    showInitialProductionWindow(initialWindow);
  });
  mainWindow.webContents.on("did-finish-load", () => {
    lifecycleBridge.publish("initial");
    applyUiZoomScale();
  });
  mainWindow.webContents.on(
    "did-start-navigation",
    (_event, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace) {
        updateStartupDocumentChanged();
      }
    }
  );
  mainWindow.webContents.on("console-message", (details) => {
    if (details.level !== "warning" && details.level !== "error") {
      return;
    }
    const isBenignRendererError = isBenignRendererErrorMessage(details.message);
    const level =
      details.level === "error" && !isBenignRendererError ? "error" : "warn";
    appendDiagnosticLog({
      action: level === "error" ? "console-error" : "console-warning",
      level,
      message: details.message,
      module: "renderer-console",
      process: "renderer",
      route: sanitizeRendererRoute(
        mainWindow?.webContents.getURL().split("#").at(-1) || "/"
      ),
      source: `${details.sourceId}:${details.lineNumber}`,
    });
  });
  mainWindow.on("unresponsive", failUpdateStartup);
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    failUpdateStartup();
    const message = `Renderer process exited: ${details.reason} (${details.exitCode})`;
    const incident = recordDiagnosticIncident({
      source: "renderer-crash",
      message,
    });
    appendDiagnosticLog({
      incidentId: incident.id,
      level: "error",
      message,
      module: "renderer-lifecycle",
      process: "main",
    });
    dialog
      .showMessageBox({
        type: "error",
        title: "AI Image Manager",
        message: "界面进程意外退出 / The interface process crashed",
        detail: `事件编号 / Incident: ${incident.id}\n可在“设置 → 帮助与诊断”生成反馈包。`,
        buttons: ["重新加载 / Reload", "关闭 / Close"],
        defaultId: 0,
        cancelId: 1,
      })
      .then(({ response }) => {
        if (response === 0 && mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.reload();
        }
      })
      .catch((error) => {
        appendDiagnosticLog({
          incidentId: incident.id,
          level: "error",
          message: error instanceof Error ? error.message : String(error),
          module: "renderer-crash-dialog",
          process: "main",
        });
      });
  });

  ipcContext.setMainWindow(mainWindow, trustedRendererUrl);

  // typeof guard: prevents ReferenceError in production strict mode
  const loadingWindow = mainWindow;
  const windowLoad =
    typeof MAIN_WINDOW_VITE_DEV_SERVER_URL === "undefined"
      ? loadingWindow.loadFile(rendererEntry)
      : loadingWindow.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  observeWindowLoad({
    load: windowLoad,
    isActive: () =>
      !(isQuitting || loadingWindow.isDestroyed()) &&
      mainWindow === loadingWindow,
    onInactive: (error) => {
      log.debug({ err: error }, "Renderer load ended after window teardown");
    },
    onFailure: (error) => {
      failUpdateStartup();
      const incident = recordDiagnosticIncident({
        message: error instanceof Error ? error.message : String(error),
        source: "startup-failure",
        stack: error instanceof Error ? error.stack : undefined,
      });
      appendDiagnosticLog({
        incidentId: incident.id,
        level: "error",
        message: incident.message,
        module: "renderer-load",
        process: "main",
        stack: incident.stack,
      });
    },
  });

  const display = screen.getDisplayMatching(mainWindow.getBounds());
  const bounds = display.workArea;
  if (
    mainWindow.getBounds().width < 720 ||
    mainWindow.getBounds().height < 480
  ) {
    mainWindow.setSize(
      Math.max(1280, bounds.width - 80),
      Math.max(800, bounds.height - 120)
    );
  }
}

// ── Auto-update state (persisted in main process so settings page can query on mount) ─

// ── Auto-update check ────────────────────────────────────────────────
function checkForUpdates() {
  startUpdateManager();
  /*
  updateElectronApp({
    updateSource: {
      type: UpdateSourceType.ElectronPublicUpdateService,
      repo: "Uyoung666/ai-image-manager",
    },
    notifyUser: true,
    onNotifyUser: (info) => {
      log.info(
        { version: info.releaseName, url: info.updateURL },
        "Update downloaded — notifying renderer"
      );
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send("update:available", {
          version: info.releaseName,
          releaseDate: info.releaseDate,
          releaseNotes: info.releaseNotes,
        });
      }
      broadcastUpdateStatus({
        phase: "downloaded",
        version: info.releaseName,
        releaseNotes: info.releaseNotes,
        releaseDate: info.releaseDate,
        updateURL: info.updateURL,
      });
    },
    logger: {
      log: (msg) => log.info(`[updater] ${msg}`),
      info: (msg) => log.info(`[updater] ${msg}`),
      warn: (msg) => log.warn(`[updater] ${msg}`),
      error: (msg) => log.error(`[updater] ${msg}`),
    },
  });

  autoUpdater.on("checking-for-update", () => {
    broadcastUpdateStatus({ phase: "checking" });
  });

  autoUpdater.on("update-available", () => {
    broadcastUpdateStatus({ phase: "downloading" });
  });

  autoUpdater.on("update-not-available", () => {
    broadcastUpdateStatus({ phase: "up-to-date" });
  });

  autoUpdater.on("error", (err) => {
    const raw = err?.message || String(err);
    let code = raw;
    if (NETWORK_ERROR_RE.test(raw)) {
      code = "NETWORK_ERROR";
    } else if (HTTP_ERROR_RE.test(raw)) {
      code = "UPDATE_NOT_FOUND";
    } else if (/acquire.*lock|another.*instance|mutex/i.test(raw)) {
      // Squirrel.Windows lock contention — another instance is running or
      // stale lock file; not actionable by user, don't show in UI
      log.warn(
        { raw },
        "[updater] Squirrel lock contention, suppressing error"
      );
      return; // Don't broadcast — this is a transient Squirrel-internal error
    }
    // Truncate raw Squirrel/.NET stack traces — they contain GBK-garbled text
    // that renders as mojibake in the UI
    const sanitized = raw.length > 200 ? `${raw.slice(0, 200)}…` : raw;
    broadcastUpdateStatus({ phase: "error", message: sanitized });
  });

  // download-progress: try to forward (Electron 41 types removed it, but Squirrel may still emit)
  try {
    (autoUpdater as any).on("download-progress", (progress: any) => {
      broadcastUpdateStatus({
        phase: "downloading",
        percent: Math.round(progress.percent || 0),
        bytesPerSecond: progress.bytesPerSecond,
        transferred: progress.transferred,
        total: progress.total,
      });
    });
  } catch {
    // download-progress not available
  }

  log.info("Update checker started");
  */
}

ipcMain.on("app:restart", (event) => {
  if (!ipcContext.isTrustedSender(event)) {
    return;
  }
  if (isUpdateInstallationActive() && !isUpdateQuitAllowed()) {
    log.info("app:restart blocked while update installation is active");
    return;
  }
  app.relaunch({
    args: process.argv.slice(1).concat(["--relaunch"]),
    execPath: process.execPath,
  });
  app.quit();
});

ipcMain.on("app:install-update", (event) => {
  if (!ipcContext.isTrustedSender(event)) {
    return;
  }
  fs.writeFileSync(
    path.join(logDir, "startup.log"),
    `${new Date().toISOString()} install-update: quitAndInstall\n`,
    { flag: "a" }
  );
  installUpdate();
});

// Sync language from renderer to main process (updates tray menu labels)
ipcMain.on("app:language-changed", (event, lang: string) => {
  if (!ipcContext.isTrustedSender(event)) {
    return;
  }
  syncLegacyRendererLocale(lang);
});

ipcMain.on("shell:open-external", (event, url: string) => {
  if (!ipcContext.isTrustedSender(event)) {
    return;
  }
  if (url && typeof url === "string") {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return;
      }
    } catch {
      return;
    }
    try {
      Promise.resolve(shell.openExternal(url)).catch((err) => {
        log.error({ err }, "Failed to open external URL");
      });
    } catch (err) {
      log.error({ err }, "Failed to open external URL");
    }
  }
});

ipcMain.on(IPC_CHANNELS.IS_DIRECTORY_PATH, (event, filePath: unknown) => {
  if (!ipcContext.isTrustedSender(event)) {
    event.returnValue = false;
    return;
  }
  if (typeof filePath !== "string" || !filePath) {
    event.returnValue = false;
    return;
  }
  try {
    event.returnValue = fs.statSync(filePath).isDirectory();
  } catch {
    event.returnValue = false;
  }
});

ipcMain.handle("app:get-http-port", (event) => {
  if (!ipcContext.isTrustedSender(event)) {
    return null;
  }
  return getHttpServerPort();
});

ipcMain.handle("clipboard:copy-image", async (event, filePath: string) => {
  if (!ipcContext.isTrustedSender(event)) {
    return false;
  }
  if (!filePath || typeof filePath !== "string") {
    return false;
  }
  try {
    await fs.promises.access(filePath, fs.constants.R_OK);
  } catch {
    log.warn({ filePath }, "clipboard:copy-image — file not accessible");
    return false;
  }
  try {
    const img = isGifPath(filePath)
      ? nativeImage.createFromBuffer(
          await sharp(filePath, {
            page: await gifCoverPage(
              filePath,
              await sharp(filePath).metadata()
            ),
          })
            .png()
            .toBuffer()
        )
      : nativeImage.createFromPath(filePath);
    if (img.isEmpty()) {
      log.warn({ filePath }, "clipboard:copy-image — nativeImage is empty");
      return false;
    }
    clipboard.writeImage(img);
    return true;
  } catch (err) {
    log.error({ filePath, err }, "clipboard:copy-image — failed");
    return false;
  }
});

// ── IPC / oRPC setup ─────────────────────────────────────────────────
async function setupORPC() {
  const { upgradeRpcPort } = await import("./ipc/handler");
  ipcMain.on(IPC_CHANNELS.START_ORPC_SERVER, (event) => {
    if (!ipcContext.isTrustedSender(event) || event.ports.length !== 1) {
      return;
    }
    const [serverPort] = event.ports;
    if (!serverPort) {
      return;
    }
    upgradeRpcPort(serverPort);
  });

  ipcMain.on(IPC_CHANNELS.NATIVE_FILE_DRAG, (event, filePath: string) => {
    if (!ipcContext.isTrustedSender(event)) {
      return;
    }
    if (!(filePath && fs.existsSync(filePath))) {
      return;
    }
    const icon = nativeImage.createFromPath(filePath).resize({
      width: 64,
      height: 64,
    });
    event.sender.startDrag({ file: filePath, icon });
  });
}

// ── Startup cleanup: orphan records + photoCount drift ───────────────
async function runStartupCleanup() {
  // ── Expired trash cleanup: permanently delete photos in trash > 30 days ──
  try {
    const expiredCount = await cleanupExpiredTrash();
    if (expiredCount > 0) {
      log.info(
        { count: expiredCount },
        "Startup cleanup: removed expired trash photos"
      );
    }
  } catch (err) {
    log.warn({ err }, "Expired trash cleanup skipped");
  }

  try {
    const db = getDatabase();
    const allFolders = db.select({ id: folders.id }).from(folders).all();
    for (const f of allFolders) {
      const count =
        db
          .select({ c: sql<number>`count(*)` })
          .from(photos)
          .where(
            and(sql`${photos.folderId} = ${f.id}`, isNull(photos.deletedAt))
          )
          .get()?.c ?? 0;
      db.update(folders)
        .set({ photoCount: count })
        .where(sql`${folders.id} = ${f.id}`)
        .run();
    }
  } catch (err) {
    log.warn({ err }, "photoCount recalculation skipped");
  }
}

// ── Bootstrap background services (non-blocking after window is shown) ──
async function startBackgroundServices() {
  const startupGeneration = registry.generation;
  const isCurrent = () =>
    !isQuitting && startupGeneration === registry.generation;
  let criticalStarted = false;
  try {
    if (!isCurrent()) {
      return;
    }
    logMain("[bg] startLevel(Critical) begin");
    const criticalReport = await registry.startLevel(ServiceLevel.Critical);
    if (!isCurrent()) {
      return;
    }
    updateCriticalServicesReady(
      criticalReport.services
        .filter((service) => service.level === ServiceLevel.Critical)
        .every((service) => service.status === "ok")
    );
    criticalStarted = true;
    const confirmationHealthTimer = setInterval(() => {
      const confirmationState = getUpdateState();
      if (
        !isCurrent() ||
        confirmationState.version !== app.getVersion() ||
        confirmationState.phase === "idle" ||
        (confirmationState.phase === "error" &&
          confirmationState.operation === "startup")
      ) {
        clearInterval(confirmationHealthTimer);
        return;
      }
      registry
        .runStartupWork(async () => {
          const report = await registry.health(ServiceLevel.Critical);
          if (
            isCurrent() &&
            report.services.some(
              (service) =>
                service.level === ServiceLevel.Critical &&
                service.status !== "ok"
            )
          ) {
            updateCriticalServicesReady(false);
          }
        })
        .catch(() => {
          if (isCurrent()) {
            updateCriticalServicesReady(false);
          }
        });
    }, 1000);
    confirmationHealthTimer.unref();
    log.info("Critical services started");
    logMain("[bg] startLevel(Critical) done");

    await registry.runStartupWork(runStartupCleanup);
    if (!isCurrent()) {
      return;
    }
    logMain("[bg] runStartupCleanup done");

    // Watchers and source availability stay prompt; optional model I/O gives
    // the initial gallery a bounded foreground window before warming up.
    await registry.startRemaining(ServiceLevel.Essential);
    if (!isCurrent()) {
      return;
    }
    try {
      await delay(3000, undefined, {
        signal: backgroundStartupController.signal,
        ref: false,
      });
    } catch (error) {
      if (backgroundStartupController.signal.aborted) {
        return;
      }
      throw error;
    }
    if (
      !(await waitForLibraryForegroundIdle(
        isCurrent,
        backgroundStartupController.signal
      ))
    ) {
      return;
    }
    if (!isCurrent()) {
      return;
    }

    // Model copying and optional services can proceed together after the grace.
    await Promise.all([
      registry.runStartupWork(ensureModelAvailable),
      registry.startRemaining(),
    ]);
    if (!isCurrent()) {
      return;
    }
    log.info("All services started");
    logMain("[bg] startRemaining done");

    logMain("[bg] ensureModelAvailable done");

    // ── Periodic trash cleanup: enforce 30-day retention even when app runs for days ──
    trashCleanupTimer = setInterval(() => {
      registry
        .runStartupWork(async () => {
          const count = await cleanupExpiredTrash();
          if (count > 0) {
            log.info(
              { count },
              "Periodic cleanup: removed expired trash photos"
            );
          }
        })
        .catch((err) => {
          log.warn({ err }, "Periodic trash cleanup failed");
        });
    }, TRASH_CLEANUP_INTERVAL_MS);
    logMain(
      `[bg] Periodic trash cleanup scheduled (every ${TRASH_CLEANUP_INTERVAL_MS / 3_600_000}h)`
    );
  } catch (err) {
    if (!isCurrent()) {
      return;
    }
    const stack = (err as Error)?.stack || String(err);
    if (!criticalStarted) {
      updateCriticalServicesReady(false);
    }
    logMain(`[bg] FATAL ${stack}`);
    throw err;
  }
}

// ═══════════════════════════════════════════════════════════════════════
// App initialization
// ═══════════════════════════════════════════════════════════════════════

// Custom protocol must be registered as privileged BEFORE app.whenReady()
protocol.registerSchemesAsPrivileged([
  {
    scheme: "local-media",
    privileges: {
      supportFetchAPI: true,
      bypassCSP: true,
      corsEnabled: false,
      stream: true,
    },
  },
  {
    scheme: "aim-plugin",
    privileges: {
      secure: true,
      standard: true,
      stream: true,
      supportFetchAPI: true,
    },
  },
  {
    scheme: "aim-plugin-user",
    privileges: {
      secure: true,
      standard: true,
      stream: true,
      supportFetchAPI: true,
    },
  },
]);

fs.writeFileSync(path.join(logDir, "startup.log"), "BEFORE_WHENREADY\n", {
  flag: "a",
});

// Windows AUMID — 没有它 dev 模式下 Notification 会被系统静默丢弃
if (process.platform === "win32") {
  // Installed shortcuts retain Squirrel's identity. Development gets a separate
  // group so Windows cannot reuse an installed executable's cached taskbar icon.
  app.setAppUserModelId(getWindowsAppId(app.isPackaged));
}

const BROWSER_COMPATIBLE_EXTENSIONS = new Set([
  ".jpg",
  ".jpeg",
  ".png",
  ".gif",
  ".webp",
  ".bmp",
  ".ico",
  ".avif",
  ".svg",
]);

function notFoundResponse(): Response {
  return new Response(null, { status: 404 });
}

async function ensureLocalMediaFile(resolved: string): Promise<string | null> {
  if (fs.existsSync(resolved)) {
    return resolved;
  }
  const thumbDir = getThumbnailDir();
  if (!(thumbDir && resolveSafePath(resolved, [thumbDir]))) {
    return null;
  }
  const db = getDatabase();
  const photo = db
    .select({
      id: photos.id,
      path: photos.path,
      fileRevision: photos.fileRevision,
      contentRevision: photos.contentRevision,
      sourceSize: photos.sourceSize,
      sourceMtimeMs: photos.sourceMtimeMs,
      sourceCtimeMs: photos.sourceCtimeMs,
    })
    .from(photos)
    .where(
      and(
        eq(photos.thumbnailPath, resolved),
        eq(photos.metadataRevision, photos.contentRevision)
      )
    )
    .get();
  if (!photo) {
    return null;
  }
  try {
    const identity = thumbnailSourceIdentity(assertLibraryFileReady(photo));
    const generated = await generateThumbnail(photo.path, "md", {
      expectedIdentity: identity,
    });
    if (db !== getDatabase()) {
      return null;
    }
    if (identity !== thumbnailSourceIdentity(assertLibraryFileReady(photo))) {
      return null;
    }
    const updated = db
      .update(photos)
      .set({
        thumbnailPath: generated.thumbnailPath,
        thumbnailSize: `${generated.width}x${generated.height}`,
      })
      .where(
        and(
          eq(photos.id, photo.id),
          eq(photos.path, photo.path),
          eq(photos.fileRevision, photo.fileRevision),
          eq(photos.contentRevision, photo.contentRevision),
          eq(photos.thumbnailPath, resolved)
        )
      )
      .run();
    if (updated.changes !== 1) {
      return null;
    }
    const { notifyLibraryChange } = await import("@/services/library-change");
    notifyLibraryChange(photo.id, "update");
    return generated.thumbnailPath;
  } catch (err) {
    log.warn(
      { filePath: resolved, err },
      "local-media: Thumbnail regeneration failed"
    );
    return null;
  }
}

async function renderLocalMedia(
  resolved: string,
  signal: AbortSignal
): Promise<Response> {
  const availablePath = await ensureLocalMediaFile(resolved);
  if (!availablePath) {
    return notFoundResponse();
  }
  const ext = path.extname(availablePath).toLowerCase();
  if (Object.hasOwn(VIDEO_MIME_TYPES, ext)) {
    return notFoundResponse();
  }
  if (BROWSER_COMPATIBLE_EXTENSIONS.has(ext)) {
    return new Response(await fs.promises.readFile(availablePath), {
      headers: {
        "content-type": getMimeType(ext),
        "cache-control": "private, no-cache",
      },
    });
  }
  if (isRawFile(availablePath)) {
    const preview = await extractRawPreview(availablePath);
    if (preview) {
      return new Response(new Uint8Array(preview), {
        headers: {
          "content-type": "image/jpeg",
          "cache-control": "private, no-cache",
        },
      });
    }
  }
  try {
    const heif = await decodeHeifDisplay(availablePath, {
      signal,
      priority: () => 0,
    });
    const converted =
      heif?.buffer ?? (await sharp(availablePath).rotate().png().toBuffer());
    return new Response(new Uint8Array(converted), {
      headers: {
        "content-type": "image/png",
        "cache-control": "private, no-cache",
      },
    });
  } catch (err) {
    signal.throwIfAborted();
    log.warn({ filePath: resolved, err }, "local-media: Conversion failed");
    return new Response(await fs.promises.readFile(availablePath), {
      headers: {
        "content-type": getMimeType(ext),
        "cache-control": "private, no-cache",
      },
    });
  }
}

async function handleLocalMediaRequest(request: Request): Promise<Response> {
  if (isLibraryDirectoryChanging()) {
    return new Response(null, { status: 503 });
  }
  try {
    if (request.url.startsWith("local-media://browse-preview/?")) {
      const params = new URL(request.url).searchParams;
      if (params.get("token") !== getHttpServerAuthToken()) {
        return new Response(null, { status: 401 });
      }
      const background = request.headers.get("sec-fetch-dest") === "empty";
      const result = await loadPhotoThumbnail(
        params,
        request.signal,
        background ? 2 : 0
      );
      if (result.status !== 200) {
        return new Response(null, { status: result.status });
      }
      if (result.kind === "original") {
        if (background) {
          return new Response(null, { status: 204 });
        }
        return await renderLocalMedia(result.originalPath, request.signal);
      }
      const { thumbnail } = result;
      const buffer =
        thumbnail.buffer ??
        (await fs.promises.readFile(thumbnail.thumbnailPath));
      return new Response(new Uint8Array(buffer), {
        headers: {
          "content-type": "image/webp",
          "cache-control": "private, no-cache",
        },
      });
    }
    const encodedPath = request.url
      .slice("local-media://".length)
      .split("?")[0];
    const filePath = decodeURIComponent(encodedPath);
    const resolved = path.resolve(filePath);
    const allowedPaths = [getDataPath(), ...getFolderPaths()];
    const safePath = resolveSafePath(resolved, allowedPaths);
    if (!safePath) {
      log.warn({ filePath }, "Security: local-media blocked");
      return new Response(null, { status: 403 });
    }
    await mediaSemaphore.acquire();
    try {
      return await renderLocalMedia(safePath, request.signal);
    } finally {
      mediaSemaphore.release();
    }
  } catch (err) {
    log.debug({ err }, "local-media: Request failed");
    return notFoundResponse();
  }
}

app.whenReady().then(async () => {
  powerMonitor.on("suspend", suspendUpdateConfirmation);
  powerMonitor.on("resume", resumeUpdateConfirmation);
  // Squirrel.Windows event (install/update/obsolete): quit immediately,
  // don't run expensive init like model copying — the process gets killed
  // and partial copies cause "AI embedding failure" on next launch.
  if (started) {
    return;
  }

  if (app.isPackaged && process.platform === "win32") {
    const shortcutCleanup = cleanupBrokenLegacyStartMenuShortcut({
      appDataPath: app.getPath("appData"),
      executablePath: process.execPath,
      readShortcutLink: (shortcutPath) => shell.readShortcutLink(shortcutPath),
    });
    if (shortcutCleanup === "shortcut-removed") {
      logMain("[startup] Removed broken legacy Start Menu shortcut");
    } else if (shortcutCleanup === "cleanup-failed") {
      logMain("[startup] Failed to inspect legacy Start Menu shortcut");
    }
  }

  fs.writeFileSync(
    path.join(logDir, "whenReady.log"),
    `WHENREADY ${new Date().toISOString()}\n`
  );

  logPackagedPathDiagnostics();

  try {
    // ── Step 1: Fast synchronous setup (no blocking I/O) ─────────────
    initDataPath();
    log.info({ dataPath: getDataPath() }, "Data path initialized");
    await initializeMainLocalization();
    log.info("Main-process localization initialized");
    ensureDevStartupWindow();

    // Register custom protocol handler for local file access.
    // Must be set up before createWindow() since the window loads
    // local-media:// URLs immediately.
    protocol.handle("local-media", handleLocalMediaRequest);
    registerPluginProtocols();

    // ── Step 2: Start HTTP server (must be ready before window loads) ──
    const httpPort = await startHttpServerEarly();
    log.info({ port: httpPort }, "HTTP server started");

    await setupORPC();
    if (isQuitting) {
      return;
    }
    createWindow(httpPort, getHttpServerAuthToken());
    createTray();
    registerGlobalShortcuts();
    checkForUpdates();
    setupSendToShortcut();

    log.info("Window created — starting background services...");

    // ── Step 3: Non-blocking background initialization ───────────────
    // GPU detection is now handled on-demand by the Onboarding overlay
    // (step 2) and the Settings page's GpuSettingsCard — no automatic
    // startup popup needed.
    const backgroundStartup = startBackgroundServices().catch((err) =>
      log.warn({ err }, "Non-critical services degraded")
    );
    if (
      process.env.CI === "e2e" &&
      process.argv.includes("--e2e-quit-after-ready")
    ) {
      backgroundStartup.finally(() => {
        setTimeout(() => app.quit(), 100);
      });
    }

    // ── Background color data backfill (non-blocking, deferred 5s) ─────
    const startupLibraryGeneration = registry.generation;
    setTimeout(() => {
      if (
        startupLibraryGeneration !== registry.generation ||
        isLibraryDirectoryChanging()
      ) {
        return;
      }
      registry
        .runStartupWork(async () => {
          const db = getDatabase();
          const row = db
            .select({ value: appSettings.value })
            .from(appSettings)
            .where(eq(appSettings.key, "colors_migrated"))
            .get();

          if (!row || row.value !== "true") {
            log.info("[ColorMigration] Starting background color backfill...");
            const { runColorMigration } = await import(
              "@/services/color-migration"
            );
            const result = await runColorMigration(false);
            log.info(
              { result },
              "[ColorMigration] Background backfill complete"
            );
          }
        })
        .catch((err) => {
          log.warn({ err }, "[ColorMigration] Startup backfill failed");
        });
    }, 5000);

    // MakerNote enrichment is deferred and never blocks the basic import path.
    setTimeout(() => {
      if (
        startupLibraryGeneration !== registry.generation ||
        isLibraryDirectoryChanging()
      ) {
        return;
      }
      import("@/services/advanced-exif")
        .then(({ scheduleAdvancedExifEnrichment }) =>
          scheduleAdvancedExifEnrichment(0)
        )
        .catch((err) =>
          log.warn({ err }, "[AdvancedExif] Startup enrichment failed")
        );
    }, 8000);

    // Forward system theme changes to renderer
    nativeTheme.on("updated", () => {
      mainWindow?.webContents.send(
        "theme:system-changed",
        nativeTheme.shouldUseDarkColors ? "dark" : "light"
      );
    });

    // Handle files sent via SendTo or command-line
    const sentFilePaths = getSendToFilePaths();
    if (sentFilePaths.length > 0) {
      log.info(
        { count: sentFilePaths.length },
        "Received files via SendTo/CLI"
      );
      mainWindow?.webContents.once("did-finish-load", () => {
        mainWindow?.webContents.send("sendto:files", sentFilePaths);
      });
    }
  } catch (error) {
    const message = String(error);
    fs.writeFileSync(path.join(logDir, "whenReady.log"), `CATCH ${message}\n`);
    log.error({ err: error }, "Error during app initialization");
    dialog.showErrorBox("Startup Failed", message);
    app.quit();
  }
});

// ── Second instance: focus existing window ───────────────────────────
app.on("second-instance", (_event, _commandLine, _workingDirectory) => {
  showMainWindow();
});

// ── Window lifecycle ─────────────────────────────────────────────────
// Don't quit when all windows are closed (tray keeps app alive)
app.on("window-all-closed", () => {
  // macOS: standard behavior
  // Windows/Linux: tray keeps it alive
});

app.on("activate", () => {
  showMainWindow();
});

// ── Cleanup on quit ──────────────────────────────────────────────────
async function waitForQuitCleanup(
  operation: Promise<unknown>,
  label: string,
  timeoutMs: number
): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          reject(new Error(`${label} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } catch (error) {
    log.warn({ err: error }, `Quit cleanup step failed: ${label}`);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

async function cleanupApplicationBeforeQuit(): Promise<void> {
  log.info("quit cleanup: started");
  backgroundStartupController.abort();
  beginChildProcessShutdown();
  const { suspendImportsForShutdown } = await import("@/services/import-queue");
  suspendImportsForShutdown();
  const { stopLibraryReconciliation } = await import(
    "@/services/library-reconciliation"
  );
  const libraryStop = stopLibraryReconciliation();
  stopUpdateManager();
  try {
    if (logDir) {
      fs.writeFileSync(
        path.join(logDir, "migrate.log"),
        `${new Date().toISOString()} quit-cleanup: START\n`,
        { flag: "a" }
      );
    }
  } catch {
    /* best-effort */
  }
  // Clear periodic trash cleanup timer
  if (trashCleanupTimer) {
    clearInterval(trashCleanupTimer);
    trashCleanupTimer = null;
  }
  try {
    globalShortcut.unregisterAll();
  } catch (error) {
    log.warn({ err: error }, "Failed to unregister global shortcuts");
  }
  try {
    wanderLifecycleBridge?.dispose();
  } catch (error) {
    log.warn({ err: error }, "Failed to dispose wander lifecycle bridge");
  }
  wanderLifecycleBridge = null;

  // Face detection is not a registry-owned service and may have its own
  // Electron worker pool. Invalidate the run before terminating its children
  // so rejected worker promises cannot persist late results during shutdown.
  cancelFaceDetection();
  shutdownFacePool();

  await waitForQuitCleanup(libraryStop, "library task suspension", 2000);

  // Kill forked ELECTRON_RUN_AS_NODE workers first. This both unlocks the
  // installed executable for MSI and causes pending service operations to
  // unwind instead of making registry.stop() wait indefinitely.
  const trackedWorkerCount = getTrackedChildProcessCount();
  try {
    if (logDir) {
      fs.writeFileSync(
        path.join(logDir, "migrate.log"),
        `${new Date().toISOString()} quit-cleanup: TRACKED_WORKERS=${trackedWorkerCount}\n`,
        { flag: "a" }
      );
    }
  } catch {
    /* best-effort */
  }
  await waitForQuitCleanup(
    terminateTrackedChildProcesses(),
    "worker termination",
    2000
  );
  await waitForQuitCleanup(exiftool.end(false), "ExifTool termination", 2000);
  await waitForQuitCleanup(
    registry.stop(),
    "service registry",
    QUIT_CLEANUP_TIMEOUT_MS
  );
  try {
    if (logDir) {
      fs.writeFileSync(
        path.join(logDir, "migrate.log"),
        `${new Date().toISOString()} quit-cleanup: DONE\n`,
        { flag: "a" }
      );
    }
  } catch {
    /* best-effort */
  }
  log.info("quit cleanup: finished");
}

const handleBeforeQuit = createBeforeQuitHandler({
  cleanup: cleanupApplicationBeforeQuit,
  destroyTray,
  markQuitting: () => {
    isQuitting = true;
    devStartupWindow?.dispose();
    devStartupWindow = null;
  },
  onCleanupError: (error) => {
    log.error({ err: error }, "Unexpected failure during quit cleanup");
  },
  requestQuit: () => {
    app.quit();
  },
  shouldBlockQuit: () => isUpdateInstallationActive() && !isUpdateQuitAllowed(),
  onQuitBlocked: () => {
    log.info("before-quit: update installation is still running");
  },
});

app.on("before-quit", (event) => {
  log.info("before-quit: application shutdown requested");
  handleBeforeQuit(event);
});

app.on("will-quit", () => {
  // Synchronous final guard for process-exit paths and workers that appeared
  // during the bounded cleanup window.
  destroyTray();
  terminateTrackedChildProcessesSync();
  log.info("will-quit: final shutdown permitted");
});

process.once("exit", terminateTrackedChildProcessesSync);
