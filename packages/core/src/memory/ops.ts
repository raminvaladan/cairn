/** The window's memory ops (M1): the Memory page and the switches; undefined for every other op. */
import type { SessionOp, SessionOpResult } from "@cairn/protocol";
import type { MemoryService } from "./service.js";

export function memoryOp(memory: () => MemoryService, op: SessionOp): SessionOpResult | undefined {
  if (!op.op.startsWith("memory.")) return undefined;
  const m = memory();
  switch (op.op) {
    case "memory.overview":
      return { op: "memory.overview", overview: m.overview() };
    case "memory.switch":
      m.setSwitch(op.enabled, op.projectId);
      return { op: "memory.switch", overview: m.overview() };
    default:
      break;
  }
  if (!m.available) throw new Error("Memory needs secure storage, which is locked, so Cairn cannot read or change memories now. Unlock it and try again.");
  switch (op.op) {
    case "memory.list": {
      const r = m.list(op.filter);
      return { op: "memory.list", memories: r.memories, total: r.total };
    }
    case "memory.get":
      return { op: "memory.get", memories: m.get(op.ids) };
    case "memory.edit":
      return { op: "memory.edit", memory: m.edit(op.id, op.fact, op.detail) };
    case "memory.delete":
      return { op: "memory.delete", deleted: m.delete(op.id) };
    case "memory.forget":
      return { op: "memory.forget", deleted: m.forget(op.scope, op.projectId) };
    default:
      return undefined;
  }
}
