/**
 * The preload bridge (brief §3.2): the only thing the renderer can reach. It exposes `window.cairn`, a frozen object
 * of named functions, never `ipcRenderer` itself. What the renderer passes is parsed here, where it enters; what
 * main sends back is parsed here too, before the page sees it. A rejection is reported to main, which logs it.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import {
  Channel,
  ClipboardWriteRequest,
  CoreStatus,
  PROTOCOL_VERSION,
  PingResult,
  RendererPing,
  ScrimRequest,
  ThemeRequest,
  ThemeState,
  DoneReply,
  NetworkReply,
  NetworkSetRequest,
  ProvidersAccountRequest,
  ProvidersAddReply,
  ProvidersAddRequest,
  ProvidersListReply,
  ProvidersSetModelsRequest,
  ProvidersSetKeyRequest,
  ProvidersTestReply,
  ConnectionReply,
  ConnectionStatus,
  PowerSetRequest,
  PowerState,
  EmptyRequest,
  PickFolderReply,
  SettingsExportReply,
  SettingsImportReply,
  SessionCancelRequest,
  SessionOpReply,
  OpenExternalRequest,
  SessionOpRequest,
  SessionRunReply,
  SessionRunRequest,
  SessionStreamBatch,
  BrowserDownloadAnswer,
  BrowserDownloadAsk,
  BrowserHideRequest,
  BrowserNavRequest,
  BrowserReveal,
  BrowserShowRequest,
  BrowserState,
  BrowserStateReply,
  BrowserStateRequest,
  issueSummary,
  UpdateStatus,
  type Parser,
  type CairnBridge,
  type PreloadRejection,
} from "@cairn/protocol";

function reject(boundary: PreloadRejection["boundary"], issues: string): void {
  ipcRenderer.send(Channel.reportRejection, { boundary, issues: issues.slice(0, 500) } satisfies PreloadRejection);
}

/** Invokes a channel and parses main's reply before the page sees it. */
async function invokeParsed<T>(channel: string, request: unknown, schema: Parser<T>): Promise<T> {
  const raw: unknown = await ipcRenderer.invoke(channel, request);
  const out = schema.safeParse(raw);
  if (!out.success) {
    reject("main→preload", issueSummary(out.error));
    throw new Error("The app's main process answered with something Cairn does not expect (a fault in Cairn, written to the log). Nothing was changed. Try again; if it happens again, restart Cairn.");
  }
  return out.data;
}

/** Listens on a push channel; each message is parsed first. Returns the function that stops listening. */
function subscribe<T>(channel: string, schema: Parser<T>, listener: (value: T) => void): () => void {
  if (typeof listener !== "function") throw new TypeError("listener must be a function");
  const handler = (_event: IpcRendererEvent, raw: unknown) => {
    const out = schema.safeParse(raw);
    if (!out.success) {
      reject("main→preload", issueSummary(out.error));
      return;
    }
    listener(out.data);
  };
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

const bridge: CairnBridge = {
  protocolVersion: PROTOCOL_VERSION,
  updates: {
    status: () => call(Channel.updateStatus, EmptyRequest, { v: PROTOCOL_VERSION }, UpdateStatus),
    check: () => call(Channel.updateCheck, EmptyRequest, { v: PROTOCOL_VERSION }, UpdateStatus),
    reveal: () => call(Channel.updateReveal, EmptyRequest, { v: PROTOCOL_VERSION }, DoneReply),
    subscribe: (listener) => subscribe(Channel.updateChanged, UpdateStatus, listener),
  },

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

  writeClipboardText(text) {
    return call(Channel.clipboardWrite, ClipboardWriteRequest, { v: PROTOCOL_VERSION, text }, DoneReply);
  },
  pasteClipboard() {
    return call(Channel.clipboardPaste, EmptyRequest, { v: PROTOCOL_VERSION }, DoneReply);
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

  providers: Object.freeze({
    list: () => call(Channel.providersList, EmptyRequest, { v: PROTOCOL_VERSION }, ProvidersListReply),
    // The key leaves the page here, once. Nothing the bridge returns can hold it (no reply schema has a field for it).
    add: (input) => call(Channel.providersAdd, ProvidersAddRequest, { v: PROTOCOL_VERSION, input }, ProvidersAddReply),
    test: (accountId) => call(Channel.providersTest, ProvidersAccountRequest, { v: PROTOCOL_VERSION, accountId }, ProvidersTestReply),
    setModels: (accountId, modelKeys) => call(Channel.providersSetModels, ProvidersSetModelsRequest, { v: PROTOCOL_VERSION, accountId, modelKeys }, DoneReply),
    remove: (accountId) => call(Channel.providersRemove, ProvidersAccountRequest, { v: PROTOCOL_VERSION, accountId }, DoneReply),
    // P14b: a key entered again leaves the page here, once, like `add`.
    setKey: (accountId, apiKey) => call(Channel.providersSetKey, ProvidersSetKeyRequest, { v: PROTOCOL_VERSION, accountId, apiKey }, ProvidersTestReply),
  }),
  // P14b: the connection indicator and keep-awake. Replies and pushes are parsed here before the page sees them.
  connection: Object.freeze({
    get: () => invokeParsed(Channel.getConnectionStatus, undefined, ConnectionReply),
    check: () => invokeParsed(Channel.connectionCheck, undefined, ConnectionReply),
    onStatus: (listener: (status: ConnectionStatus) => void) => subscribe(Channel.connectionStatus, ConnectionStatus, listener),
  }),
  power: Object.freeze({
    get: () => invokeParsed(Channel.powerGet, undefined, PowerState),
    set: async (keepAwake: boolean) => {
      const parsed = PowerSetRequest.safeParse({ v: PROTOCOL_VERSION, keepAwake });
      if (!parsed.success) {
        reject("renderer→preload", issueSummary(parsed.error));
        throw new Error("Request rejected: it does not match the protocol.");
      }
      return invokeParsed(Channel.powerSet, parsed.data, PowerState);
    },
    onState: (listener: (state: PowerState) => void) => subscribe(Channel.powerState, PowerState, listener),
  }),
  network: Object.freeze({
    get: () => call(Channel.networkGet, EmptyRequest, { v: PROTOCOL_VERSION }, NetworkReply),
    set: (settings) => call(Channel.networkSet, NetworkSetRequest, { v: PROTOCOL_VERSION, settings }, NetworkReply),
  }),
  sessions: Object.freeze({
    op: (op) => call(Channel.sessionOp, SessionOpRequest, { v: PROTOCOL_VERSION, op }, SessionOpReply),
    run: (run) => call(Channel.sessionRun, SessionRunRequest, { v: PROTOCOL_VERSION, run }, SessionRunReply),
    cancel: (sessionId) => call(Channel.sessionCancel, SessionCancelRequest, { v: PROTOCOL_VERSION, sessionId }, DoneReply),
    pickFolder: () => call(Channel.pickFolder, EmptyRequest, { v: PROTOCOL_VERSION }, PickFolderReply),
    exportSettings: () => call(Channel.settingsExport, EmptyRequest, { v: PROTOCOL_VERSION }, SettingsExportReply),
    importSettings: () => call(Channel.settingsImport, EmptyRequest, { v: PROTOCOL_VERSION }, SettingsImportReply),
    openExternal: (url: string) => call(Channel.openExternal, OpenExternalRequest, { v: PROTOCOL_VERSION, url }, DoneReply),
    onStream(listener: (batch: SessionStreamBatch) => void) {
      if (typeof listener !== "function") throw new TypeError("listener must be a function");
      const handler = (_event: IpcRendererEvent, raw: unknown) => {
        const batch = SessionStreamBatch.safeParse(raw);
        if (!batch.success) {
          reject("main→preload", issueSummary(batch.error));
          return;
        }
        listener(batch.data);
      };
      ipcRenderer.on(Channel.sessionStream, handler);
      return () => {
        ipcRenderer.removeListener(Channel.sessionStream, handler);
      };
    },
  }),
  // The browser pane's chrome (P10). The page inside the pane has no preload, so none of this exists for it (B2).
  browser: Object.freeze({
    show(environmentId: string, bounds: { x: number; y: number; width: number; height: number }) {
      send(Channel.browserShow, BrowserShowRequest, { v: PROTOCOL_VERSION, environmentId, bounds });
    },
    hide() {
      send(Channel.browserHide, BrowserHideRequest, { v: PROTOCOL_VERSION });
    },
    nav: (environmentId: string, action: "go" | "back" | "forward" | "reload" | "stop", url?: string) =>
      call(Channel.browserNav, BrowserNavRequest, { v: PROTOCOL_VERSION, environmentId, action, ...(url !== undefined ? { url } : {}) }, BrowserStateReply),
    state: (environmentId: string) => call(Channel.browserGetState, BrowserStateRequest, { v: PROTOCOL_VERSION, environmentId }, BrowserStateReply),
    answerDownload: (id: string, save: boolean) => call(Channel.browserDownloadAnswer, BrowserDownloadAnswer, { v: PROTOCOL_VERSION, id, save }, DoneReply),
    onState: (listener: (state: BrowserState) => void) => listen(Channel.browserState, BrowserState, listener),
    onDownloadAsk: (listener: (ask: BrowserDownloadAsk) => void) => listen(Channel.browserDownloadAsk, BrowserDownloadAsk, listener),
    onReveal: (listener: (reveal: BrowserReveal) => void) => listen(Channel.browserReveal, BrowserReveal, listener),
    onDismiss: (listener: (pane: BrowserReveal) => void) => listen(Channel.browserDismiss, BrowserReveal, listener),
  }),
};

/** A fire-and-forget message, parsed before it leaves. */
function send<I>(channel: string, request: Parser<I>, payload: unknown): void {
  const parsed = request.safeParse(payload);
  if (!parsed.success) {
    reject("renderer→preload", issueSummary(parsed.error));
    return;
  }
  ipcRenderer.send(channel, parsed.data);
}

/** A listener for one channel from main; each message is parsed before the page sees it. */
function listen<T>(channel: string, schema: Parser<T>, listener: (value: T) => void): () => void {
  if (typeof listener !== "function") throw new TypeError("listener must be a function");
  const handler = (_event: IpcRendererEvent, raw: unknown) => {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      reject("main→preload", issueSummary(parsed.error));
      return;
    }
    listener(parsed.data);
  };
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

/**
 * One round trip with both ends checked: the request is parsed before it leaves (a rejection reports only issue paths
 * and codes, never values — `add` carries a key), and main's reply is parsed before the page sees it.
 */
async function call<I, T>(channel: string, request: Parser<I>, payload: unknown, reply: Parser<T>): Promise<T> {
  const parsed = request.safeParse(payload);
  if (!parsed.success) {
    reject("renderer→preload", issueSummary(parsed.error));
    throw new Error("Request rejected: it does not match the protocol.");
  }
  const answer = reply.safeParse(await ipcRenderer.invoke(channel, parsed.data));
  if (!answer.success) {
    reject("main→preload", issueSummary(answer.error));
    throw new Error("Main answered with an invalid message.");
  }
  return answer.data;
}

function checkedTheme(raw: unknown): ThemeState {
  const reply = ThemeState.safeParse(raw);
  if (!reply.success) {
    reject("main→preload", issueSummary(reply.error));
    throw new Error("Main answered with an invalid message.");
  }
  return reply.data;
}

contextBridge.exposeInMainWorld("cairn", Object.freeze(bridge));
