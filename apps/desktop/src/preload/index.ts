/**
 * The preload bridge (brief §3.2): the only thing the renderer can reach. It exposes `window.cairn`, a frozen object
 * of named functions, never `ipcRenderer` itself. What the renderer passes is parsed here, where it enters; what
 * main sends back is parsed here too, before the page sees it. A rejection is reported to main, which logs it.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import {
  Channel,
  CoreStatus,
  PROTOCOL_VERSION,
  PingResult,
  RendererPing,
  ScrimRequest,
  ThemeRequest,
  ThemeState,
  issueSummary,
  type CairnBridge,
  type PreloadRejection,
} from "@cairn/protocol";

function reject(boundary: PreloadRejection["boundary"], issues: string): void {
  ipcRenderer.send(Channel.reportRejection, { boundary, issues: issues.slice(0, 500) } satisfies PreloadRejection);
}

const bridge: CairnBridge = {
  protocolVersion: PROTOCOL_VERSION,

  async ping(request) {
    const parsed = RendererPing.safeParse(request ?? { v: PROTOCOL_VERSION });
    if (!parsed.success) {
      reject("renderer→preload", issueSummary(parsed.error));
      throw new Error("Request rejected: it does not match the protocol.");
    }
    const reply = PingResult.safeParse(await ipcRenderer.invoke(Channel.ping, parsed.data));
    if (!reply.success) {
      reject("main→preload", issueSummary(reply.error));
      throw new Error("Main answered with an invalid message.");
    }
    return reply.data;
  },

  async getCoreStatus() {
    const reply = CoreStatus.safeParse(await ipcRenderer.invoke(Channel.getCoreStatus));
    if (!reply.success) {
      reject("main→preload", issueSummary(reply.error));
      throw new Error("Main answered with an invalid message.");
    }
    return reply.data;
  },

  onCoreStatus(listener) {
    if (typeof listener !== "function") throw new TypeError("listener must be a function");
    const handler = (_event: IpcRendererEvent, raw: unknown) => {
      const status = CoreStatus.safeParse(raw);
      if (!status.success) {
        reject("main→preload", issueSummary(status.error));
        return;
      }
      listener(status.data);
    };
    ipcRenderer.on(Channel.coreStatus, handler);
    return () => {
      ipcRenderer.removeListener(Channel.coreStatus, handler);
    };
  },

  async getTheme() {
    return checkedTheme(await ipcRenderer.invoke(Channel.getTheme));
  },

  async setTheme(choice) {
    const parsed = ThemeRequest.safeParse({ v: PROTOCOL_VERSION, choice });
    if (!parsed.success) {
      reject("renderer→preload", issueSummary(parsed.error));
      throw new Error("Request rejected: it does not match the protocol.");
    }
    return checkedTheme(await ipcRenderer.invoke(Channel.setTheme, parsed.data));
  },

  onTheme(listener) {
    if (typeof listener !== "function") throw new TypeError("listener must be a function");
    const handler = (_event: IpcRendererEvent, raw: unknown) => {
      const state = ThemeState.safeParse(raw);
      if (!state.success) {
        reject("main→preload", issueSummary(state.error));
        return;
      }
      listener(state.data);
    };
    ipcRenderer.on(Channel.themeChanged, handler);
    return () => {
      ipcRenderer.removeListener(Channel.themeChanged, handler);
    };
  },

  setScrim(shown) {
    const parsed = ScrimRequest.safeParse({ v: PROTOCOL_VERSION, shown });
    if (!parsed.success) {
      reject("renderer→preload", issueSummary(parsed.error));
      return;
    }
    ipcRenderer.send(Channel.setScrim, parsed.data);
  },
};

function checkedTheme(raw: unknown): ThemeState {
  const reply = ThemeState.safeParse(raw);
  if (!reply.success) {
    reject("main→preload", issueSummary(reply.error));
    throw new Error("Main answered with an invalid message.");
  }
  return reply.data;
}

contextBridge.exposeInMainWorld("cairn", Object.freeze(bridge));
