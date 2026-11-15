/** The window's ops for what Cairn knows about a project (M2): the page, rebuild, the switches, the notes. */
import type { OpenedDatabase } from "@cairn/db";
import type { SessionOp, SessionOpResult } from "@cairn/protocol";
import type { MemoryService } from "../memory/service.js";
import type { KnowingService } from "./service.js";

export async function knowingOp(knowing: () => KnowingService, memory: () => MemoryService, opened: () => OpenedDatabase, op: SessionOp): Promise<SessionOpResult | undefined> {
  if (!op.op.startsWith("knowing.")) return undefined;
  const k = knowing();
  const projects = () => opened().repos.environments.list().map((e) => ({ id: e.id, name: e.name, folder: opened().repos.environments.folders(e.id)[0]?.path }));
  const overview = (projectId: string | undefined) => k.overview(projectId, projects());
  const needStore = (): void => {
    if (!k.available) throw new Error("Cairn's project index needs secure storage, which is locked, so Cairn cannot read or change it now. Unlock it and try again.");
  };
  switch (op.op) {
    case "knowing.overview":
      return { op: "knowing.overview", overview: overview(op.projectId) };
    case "knowing.switch":
      k.setSwitch(op.enabled, op.projectId);
      return { op: "knowing.switch", overview: overview(op.projectId) };
    case "knowing.rebuild": {
      needStore();
      const folder = projects().find((p) => p.id === op.projectId)?.folder;
      if (!folder) throw new Error("That project has no folder, so there is nothing to index.");
      if (k.off(op.projectId)) throw new Error("Cairn's knowledge of this project is switched off, so nothing is built. Switch it on first.");
      await k.rebuild(op.projectId, folder);
      return { op: "knowing.rebuild", overview: overview(op.projectId) };
    }
    case "knowing.note.add":
      needStore();
      k.addNote(op.projectId, op.kind, op.fact, op.detail);
      return { op: "knowing.note.add", overview: overview(op.projectId) };
    case "knowing.note.approve": {
      needStore();
      const m = memory().store().get(op.id);
      k.approve(op.id);
      return { op: "knowing.note.approve", overview: overview(m?.projectId ?? undefined) };
    }
    case "knowing.note.drop": {
      needStore();
      const m = memory().store().get(op.id);
      memory().delete(op.id);
      return { op: "knowing.note.drop", overview: overview(m?.projectId ?? undefined) };
    }
    default:
      return undefined;
  }
}
