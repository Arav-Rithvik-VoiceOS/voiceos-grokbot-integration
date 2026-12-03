import { expect, test } from "bun:test";
import { forkDesktopUrls, gatewayPassHeaders } from "../client.ts";

// Seen 2026-12-02 (VOS-1672): "show Jerome's screen" always said the computer
// was not running, while the Grok Bot app showed it. Grok Bot 1.6.0 accounts
// get an empty networkToken and port passes instead. We sent only the network
// token, so the gateway answered 404 "could not be routed", and the screen
// address needed the network token too, so it gave up.

test("gateway requests carry the port pass when the network token is empty", () => {
  expect(gatewayPassHeaders({ baseUrl: "https://a.cursorvm.com", token: "t", networkToken: "", portToken: "p" }))
    .toEqual({ "x-anyrun-port-token": "p" });
});

test("older accounts still send only the network token", () => {
  expect(gatewayPassHeaders({ baseUrl: "https://a.cursorvm.com", token: "t", networkToken: "n" }))
    .toEqual({ "x-anyrun-network-token": "n" });
});

test("a bot's own screen uses port_token in the address when the network token is empty", () => {
  const urls = forkDesktopUrls("https://fork.cursorvm.com", "5", { networkToken: "", forkPortToken: "fp" });
  expect(urls?.wsUrl).toBe("wss://fork.cursorvm.com/websockify?token=5&port_token=fp&resume_lower_s=900&resume_upper_s=18000");
  expect(urls?.viewerUrl).toStartWith("https://fork.cursorvm.com/vnc.html?port_token=fp&");
  expect(urls?.wsUrl).not.toContain("network_token");
});

test("older accounts keep the network_token screen address unchanged", () => {
  const urls = forkDesktopUrls("https://fork.cursorvm.com", "5", { networkToken: "n", forkPortToken: "fp" });
  expect(urls?.wsUrl).toBe("wss://fork.cursorvm.com/websockify?token=5&network_token=n&resume_lower_s=900&resume_upper_s=18000");
});

test("no pass at all gives no screen address", () => {
  expect(forkDesktopUrls("https://fork.cursorvm.com", "5", { networkToken: "" })).toBeUndefined();
});
