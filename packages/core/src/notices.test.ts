import { expect, it } from "vitest";
import { stopNotice } from "./notices.js";

it("explains missing model access without displaying the provider message", () => {
  const failure = {
    kind: "bad_request" as const,
    status: 400,
    code: "provisioned_throughput_disabled",
    message: "private provider detail",
  };
  const notice = stopNotice("Sarvam", failure, "negative");
  expect(notice.why).toContain("Provisioned Throughput");
  expect(notice.guess).toBe(false);
  expect(JSON.stringify(notice)).not.toContain(failure.message);
  expect(stopNotice("Sarvam", { ...failure, code: "http_400" }, "negative").what).toContain("malformed");
});
