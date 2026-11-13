import { describe, expect, it } from "vitest";
import type { NetworkInterfaceInfo } from "node:os";
import { NetworkWatch, networkSignature } from "./network-watch.js";
import { KeepAwake } from "./keep-awake.js";

const iface = (address: string, internal = false): NetworkInterfaceInfo => ({ address, internal, family: "IPv4", netmask: "255.255.255.0", mac: "00:00:00:00:00:00", cidr: null });

describe("P14b the network watch (main)", () => {
  it("raises offline, online and a change of addresses (a VPN switched on), and nothing when nothing changed", () => {
    let online = true;
    let ifaces: NodeJS.Dict<NetworkInterfaceInfo[]> = { "Wi-Fi": [iface("192.168.0.101")], Loopback: [iface("127.0.0.1", true)] };
    const sent: string[] = [];
    const w = new NetworkWatch({ isOnline: () => online, interfaces: () => ifaces, send: (s) => sent.push(s), log: () => {} });
    w.poll();
    expect(sent).toEqual([]);
    ifaces = { ...ifaces, VPN: [iface("10.8.0.2")] };
    w.poll();
    expect(sent).toEqual(["changed"]);
    online = false;
    w.poll();
    online = true;
    w.poll();
    expect(sent).toEqual(["changed", "offline", "online"]);
    w.poll();
    expect(sent).toHaveLength(3);
  });

  it("a signature ignores internal interfaces and their order", () => {
    expect(networkSignature({ b: [iface("2.2.2.2")], a: [iface("1.1.1.1"), iface("127.0.0.1", true)] })).toBe("a=1.1.1.1,b=2.2.2.2");
  });
});

describe("P14b keep awake (main)", () => {
  function make(battery = false) {
    const held: number[] = [];
    let next = 1;
    let onBattery = battery;
    const k = new KeepAwake({ start: () => (held.push(next), next++), stop: (id) => held.splice(held.indexOf(id), 1), onBattery: () => onBattery, publish: () => {}, log: () => {} });
    return { k, held, setBattery: (b: boolean) => (onBattery = b) };
  }
  it("is off by default; holds only while it is on, a task runs and the machine is on mains", () => {
    const { k, held, setBattery } = make();
    k.setRunning(1);
    expect(held).toHaveLength(0);
    expect(k.setOn(true).holding).toBe(true);
    setBattery(true);
    expect(k.powerChanged()).toMatchObject({ holding: false, onBattery: true });
    setBattery(false);
    expect(k.powerChanged().holding).toBe(true);
    expect(k.setRunning(0).holding).toBe(false);
    expect(held).toHaveLength(0);
  });
});
