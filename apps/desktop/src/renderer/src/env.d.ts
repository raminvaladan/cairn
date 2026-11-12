import type { CairnBridge } from "@cairn/protocol";

declare global {
  interface Window {
    readonly cairn: CairnBridge;
  }
}
