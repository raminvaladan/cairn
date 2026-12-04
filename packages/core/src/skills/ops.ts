/** The window's skill and architecture-gate ops (P13); undefined for every other op. */
import type { SessionOp, SessionOpResult } from "@cairn/protocol";
import type { ArchitectureService } from "../architecture/service.js";
import type { SkillService } from "./service.js";

export async function skillOp(skills: () => SkillService, arch: () => ArchitectureService, op: SessionOp): Promise<SessionOpResult | undefined> {
  switch (op.op) {
    case "skills.list":
      return { op: "skills.list", skills: skills().views() };
    case "skills.detail": {
      const admitted = skills().all().find((skill) => skill.name === op.name);
      if (!admitted) throw new Error("That skill is no longer available.");
      return { op: "skills.detail", name: admitted.name, body: admitted.folder.skill.body.slice(0, 20_000) };
    }
    case "skills.inspect":
      return { op: "skills.inspect", preview: skills().inspect(op.folder) };
    case "skills.install":
      return { op: "skills.install", skills: skills().install(op.folder, op.sha256) };
    case "skills.enable":
      return { op: "skills.enable", skills: skills().setEnabled(op.name, op.enabled) };
    case "skills.remove":
      return { op: "skills.remove", skills: skills().remove(op.name) };
    case "architecture.state":
      return { op: "architecture.state", state: arch().state(op.sessionId) };
    case "architecture.questions":
      return { op: "architecture.questions", questions: arch().questions() };
    case "architecture.answer": {
      const events = arch().answer(op.sessionId, op.answers);
      return { op: "architecture.answer", events, state: arch().state(op.sessionId) };
    }
    case "architecture.propose": {
      const r = await arch().propose(op.sessionId);
      return { op: "architecture.propose", events: r.events, accepted: r.accepted, ...(r.reason ? { reason: r.reason.slice(0, 2000) } : {}), state: arch().state(op.sessionId) };
    }
    case "architecture.challenge": {
      const events = await arch().challenge(op.sessionId);
      return { op: "architecture.challenge", events, state: arch().state(op.sessionId) };
    }
    case "architecture.confirm": {
      const events = arch().confirm(op.sessionId, op.chosen);
      return { op: "architecture.confirm", events, state: arch().state(op.sessionId) };
    }
    case "architecture.skip": {
      const events = arch().skip(op.sessionId);
      return { op: "architecture.skip", events, state: arch().state(op.sessionId) };
    }
    default:
      return undefined;
  }
}
