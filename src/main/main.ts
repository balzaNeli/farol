import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { app, BrowserWindow, dialog, session, type WebContents } from "electron";
import { toDataURL } from "qrcode";
import { WebSocket } from "ws";

import type { HostState } from "../shared/ipc.ts";
import { parseSignal, type Signal } from "../shared/protocol.ts";
import { startServer, type RunningServer } from "../server/http.ts";
import { lanAddresses, preferredLanAddress } from "../server/lan.ts";
import { createPairing, type Pairing } from "../server/pairing.ts";
import type { ViewerInfo } from "../server/ws.ts";
import { createCaptureTarget, installDisplayMediaHandler } from "./display-media.ts";
import { registerIpc } from "./ipc.ts";
import { pairUrl } from "./qr.ts";

// Must be set before app.whenReady: mDNS ICE candidates are the classic LAN-WebRTC failure.
app.commandLine.appendSwitch("disable-features", "WebRtcHideLocalIpsWithMdns");

const here = path.dirname(fileURLToPath(import.meta.url)); // dist/main
const repoRoot = path.resolve(here, "../..");
const hostPage = path.join(repoRoot, "dist", "renderer", "index.html");
const hostUrl = pathToFileURL(hostPage).href;
const preloadPath = path.join(repoRoot, "dist", "preload", "preload.cjs");

const capture = createCaptureTarget();
let pairing: Pairing | null = null;
let server: RunningServer | null = null;
let window: BrowserWindow | null = null;
let hostSocket: WebSocket | null = null;
let viewer: ViewerInfo | null = null;
let stateTimer: NodeJS.Timeout | null = null;
let quitting = false;
let qrDataUrl = "";
let qrPayload = "";
let qrError: string | null = null;
let qrVersion = 0;
let lastQrDataUrl = "";

/** Main renders the QR; regenerate when the address or PIN changes and never show the old one. */
function refreshQr(base: string | null, pin: string): void {
  const payload = base === null || pin === "" ? "" : pairUrl(base, pin);
  if (payload === qrPayload) return;
  qrPayload = payload;
  qrDataUrl = "";
  qrError = null;
  if (payload === "") return;

  void toDataURL(payload, { errorCorrectionLevel: "M", margin: 4, width: 320 })
    .then((next) => {
      if (qrPayload !== payload) return;
      qrDataUrl = next;
      pushState();
    })
    .catch(() => {
      if (qrPayload !== payload) return;
      qrError = "Could not render the pairing QR code. Use the URL and PIN above.";
      pushState();
    });
}

function hostState(): HostState {
  const status = pairing?.status() ?? null;
  const port = server?.port;
  const urls =
    port === undefined ? [] : lanAddresses().map((address) => `http://${address}:${port}/`);
  const mdnsUrl =
    port === undefined || server?.mdns !== true ? null : `http://farol.local:${port}/`;
  const pin = status?.pin ?? "";
  const primaryAddress = port === undefined ? null : preferredLanAddress();
  const primary = primaryAddress === null ? null : `http://${primaryAddress}:${port}/`;
  refreshQr(primary, pin);
  const qrChanged = qrDataUrl !== lastQrDataUrl;
  if (qrChanged) {
    qrVersion += 1;
    lastQrDataUrl = qrDataUrl;
  }
  const noLan =
    port !== undefined && urls.length === 0
      ? "No LAN address found. Connect this computer to Wi-Fi or Ethernet."
      : null;
  return {
    urls,
    mdnsUrl,
    pin,
    qrDataUrl: qrChanged ? qrDataUrl : null,
    qrVersion,
    expiresAt: status?.expiresAtMs ?? 0,
    viewer: viewer === null ? null : { userAgent: viewer.userAgent },
    audio: capture.get()?.audio ?? false,
    error: noLan ?? qrError,
  };
}

function pushState(): void {
  if (quitting || window === null || window.isDestroyed()) return;
  window.webContents.send("mirror:state", hostState());
}

/** Main owns the host socket: the boot token never reaches the renderer. */
function connectHost(port: number, hostToken: string): void {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?host=${hostToken}`);
  hostSocket = socket;

  socket.on("message", (data, isBinary) => {
    if (isBinary) return;
    const signal = parseSignal(data.toString());
    if (signal === null) return;
    if (!quitting && window !== null && !window.isDestroyed()) {
      window.webContents.send("mirror:signal", signal);
    }
  });

  socket.on("close", () => {
    if (hostSocket === socket) hostSocket = null;
    if (quitting) return;
    const retry = setTimeout(() => connectHost(port, hostToken), 500);
    retry.unref();
  });

  socket.on("error", (err) => {
    // "close" sempre segue e agenda o retry de 500 ms; aqui só registra, porque engolir o
    // erro deixa o diagnóstico de rede na LAN sem pista. Durante o quit é só ruído.
    if (!quitting) console.warn(`[farol] host socket: ${err.message}`);
  });
}

function sendToViewer(signal: Signal): void {
  if (hostSocket !== null && hostSocket.readyState === WebSocket.OPEN) {
    hostSocket.send(JSON.stringify(signal));
  }
}

/** display-capture and the pairing card's clipboard writes for the host page; all else denied. */
function installPermissions(hostContentsId: number): void {
  const isHost = (contents: WebContents | null): boolean =>
    contents !== null && contents.id === hostContentsId;

  session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => {
    // Electron reports getDisplayMedia as a "media" request, not "display-capture". Allow it only
    // for the host page and only while a source is armed; the display-media handler below is what
    // actually authorizes the capture. clipboard-sanitized-write backs the pairing card's Copy
    // buttons (navigator.clipboard.writeText). Any other media request (camera, mic) stays denied.
    const allowed =
      (permission === "display-capture" && isHost(contents)) ||
      (permission === "media" && isHost(contents) && capture.get() !== null) ||
      (permission === "clipboard-sanitized-write" && isHost(contents));
    callback(allowed);
  });
  session.defaultSession.setPermissionCheckHandler((contents, permission) => {
    return (
      (permission === "display-capture" || permission === "clipboard-sanitized-write") &&
      isHost(contents)
    );
  });
}

/**
 * Content-scale steps: on large windows the whole UI grows (fonts, cards, preview) instead of
 * leaving the fixed-width layout centered in empty space. Quantized, so the layout does not
 * "breathe" while the window edge is dragged; `webContents.setZoomFactor` is the Chromium page
 * zoom, which keeps media queries and viewport units consistent with the applied scale. The
 * default 980x760 window stays at 1.0, untouched.
 */
const ZOOM_STEPS: Array<{ minWidth: number; factor: number }> = [
  { minWidth: 1700, factor: 1.3 },
  { minWidth: 1400, factor: 1.15 },
  { minWidth: 0, factor: 1 },
];
let appliedZoomFactor = 0;

function applyContentScale(win: BrowserWindow): void {
  const width = win.getContentSize()[0] ?? 0;
  const step = ZOOM_STEPS.find((entry) => width >= entry.minWidth);
  const factor = step === undefined ? 1 : step.factor;
  if (factor !== appliedZoomFactor) {
    appliedZoomFactor = factor;
    win.webContents.setZoomFactor(factor);
  }
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 980,
    height: 760,
    minWidth: 760,
    minHeight: 560,
    show: false,
    backgroundColor: "#000000",
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    },
  });

  win.once("ready-to-show", () => win.show());
  win.webContents.once("did-finish-load", () => applyContentScale(win));
  win.on("resize", () => applyContentScale(win));
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  win.on("closed", () => {
    window = null;
    if (stateTimer !== null) clearInterval(stateTimer);
  });
  return win;
}

async function start(): Promise<void> {
  await app.whenReady();

  if (!existsSync(hostPage) || !existsSync(preloadPath)) {
    dialog.showErrorBox("Farol", "Build output is missing.\nRun: npm run build");
    app.quit();
    return;
  }

  try {
    pairing = createPairing();
    server = await startServer({ pairing, mdns: { hostname: "farol.local" } });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    dialog.showErrorBox("Farol", `Could not start the LAN server: ${message}`);
    app.quit();
    return;
  }

  server.onViewerChange((info) => {
    viewer = info;
    pushState();
  });

  window = createWindow();
  installPermissions(window.webContents.id);
  installDisplayMediaHandler(session.defaultSession, capture, hostUrl);
  registerIpc({
    getSelection: capture.get,
    setSelection: capture.set,
    sendToViewer,
    pushState,
  });

  window.webContents.once("did-finish-load", pushState);
  stateTimer = setInterval(pushState, 1000);

  window.loadFile(hostPage).catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    dialog.showErrorBox("Farol", `The host page failed to load: ${message}`);
    app.quit();
  });

  connectHost(server.port, server.hostToken);
}

app.on("window-all-closed", () => app.quit());

app.on("before-quit", () => {
  quitting = true;
  if (stateTimer !== null) clearInterval(stateTimer);
  hostSocket?.close();
  void server?.close().catch(() => undefined);
});

void start();
