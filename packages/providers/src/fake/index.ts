/** The scripted fake provider (`@cairn/providers/fake`): for tests of every later phase. See the P4 Handover. */
export { FakeProvider, loadFixture, sharedPrefix, type FakeProviderOptions, type FixtureFile, type RecordedRequest } from "./server.js";
export { FakeScript, FakeReply, FakeDelivery, FakeTurn, loadFakeScript, type FakeScriptInput } from "./script.js";
export { renderReply, type WireResponse } from "./render.js";
export { HttpConnectProxy, Socks5Proxy, type ProxyLog } from "./proxies.js";
export { testPassport } from "./test-passport.js";
