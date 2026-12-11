import { describe, expect, it } from "vitest";
import * as ipc from "./index.js";

const rendererSchemas = {
  ping: [ipc.RendererPing, ipc.PingResult],
  coreStatus: [ipc.CoreStatus], getCoreStatus: [ipc.CoreStatus],
  updateStatus: [ipc.EmptyRequest, ipc.UpdateStatus], updateCheck: [ipc.EmptyRequest, ipc.UpdateStatus],
  updateReveal: [ipc.EmptyRequest, ipc.DoneReply], updateChanged: [ipc.UpdateStatus],
  getTheme: [ipc.ThemeState], setTheme: [ipc.ThemeRequest, ipc.ThemeState], themeChanged: [ipc.ThemeState],
  setScrim: [ipc.ScrimRequest],
  providersList: [ipc.EmptyRequest, ipc.ProvidersListReply],
  providersAdd: [ipc.ProvidersAddRequest, ipc.ProvidersAddReply],
  providersTest: [ipc.ProvidersAccountRequest, ipc.ProvidersTestReply],
  providersSetModels: [ipc.ProvidersSetModelsRequest, ipc.DoneReply],
  providersRemove: [ipc.ProvidersAccountRequest, ipc.DoneReply],
  providersSetKey: [ipc.ProvidersSetKeyRequest, ipc.ProvidersTestReply],
  networkGet: [ipc.EmptyRequest, ipc.NetworkReply], networkSet: [ipc.NetworkSetRequest, ipc.NetworkReply],
  sessionOp: [ipc.SessionOpRequest, ipc.SessionOpReply], sessionRun: [ipc.SessionRunRequest, ipc.SessionRunReply],
  sessionCancel: [ipc.SessionCancelRequest, ipc.DoneReply], pickFolder: [ipc.EmptyRequest, ipc.PickFolderReply],
  clipboardWrite: [ipc.ClipboardWriteRequest, ipc.DoneReply], clipboardPaste: [ipc.EmptyRequest, ipc.DoneReply],
  settingsExport: [ipc.EmptyRequest, ipc.SettingsExportReply], settingsImport: [ipc.EmptyRequest, ipc.SettingsImportReply],
  openExternal: [ipc.OpenExternalRequest, ipc.DoneReply], sessionStream: [ipc.SessionStreamBatch],
  browserShow: [ipc.BrowserShowRequest], browserHide: [ipc.BrowserHideRequest],
  browserNav: [ipc.BrowserNavRequest, ipc.BrowserStateReply], browserGetState: [ipc.BrowserStateRequest, ipc.BrowserStateReply],
  browserState: [ipc.BrowserState], browserDownloadAsk: [ipc.BrowserDownloadAsk],
  browserDownloadAnswer: [ipc.BrowserDownloadAnswer, ipc.DoneReply], browserReveal: [ipc.BrowserReveal], browserDismiss: [ipc.BrowserReveal],
  connectionStatus: [ipc.ConnectionStatus], getConnectionStatus: [ipc.ConnectionReply], connectionCheck: [ipc.ConnectionReply],
  powerGet: [ipc.PowerState], powerSet: [ipc.PowerSetRequest, ipc.PowerState], powerState: [ipc.PowerState],
  reportRejection: [ipc.PreloadRejection],
} satisfies Record<keyof typeof ipc.Channel, readonly ipc.Parser<unknown>[]>;

const invalidEnvelopes: unknown[] = [undefined, null, [], 1, "fixture", {}, { v: "1" }, { v: 2 }, { v: 1, extra: true }];

describe("IPC boundary schemas", () => {
  it.each(Object.entries(rendererSchemas))("rejects malformed envelopes on %s", (channel, schemas) => {
    for (const schema of schemas) {
      for (const raw of invalidEnvelopes) expect(schema.safeParse(raw).success, channel).toBe(false);
    }
  });

  it.each([
    ["main to core", ipc.MainToCore, "kind", 1],
    ["core to main", ipc.CoreToMain, "kind", 1],
    ["session action", ipc.SessionAction, "action", undefined],
    ["session operation", ipc.SessionOp, "op", undefined],
    ["session reply", ipc.SessionOpResult, "op", undefined],
    ["browser operation", ipc.BrowserRequest, "op", undefined],
  ] as const)("rejects invalid fields for each %s variant", (_name, schema, discriminant, version) => {
    for (const option of schema.options) {
      // The discriminant is a public Zod literal schema. Keep the mutation's other fields synthetic.
      const literal = (option.shape as Record<string, { value?: unknown }>)[discriminant]?.value;
      expect(typeof literal).toBe("string");
      const base = { ...(version === undefined ? {} : { v: version }), [discriminant]: literal };
      expect(schema.safeParse({ ...base, extra: "fixture" }).success, String(literal)).toBe(false);
      expect(schema.safeParse({ ...base, [discriminant]: [literal] }).success, String(literal)).toBe(false);
      if (version !== undefined) expect(schema.safeParse({ ...base, v: "1" }).success, String(literal)).toBe(false);
    }
  });
});
