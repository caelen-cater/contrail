import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../../src/worker.ts";
import { Device } from "./helpers.ts";

describe("the Worker", () => {
  it("sends plain http on to https", async () => {
    const path = `/c/${new Device().id}?r=relay.test`;
    const answer = await exports.default.fetch(new Request(`http://relay.test${path}`, { redirect: "manual" }));
    expect([answer.status, answer.headers.get("Location")]).toEqual([301, `https://relay.test${path}`]);
  });

  it("answers in the shape of the protocol when Cloudflare refuses to go on", async () => {
    const spent = { limit: () => Promise.reject(new Error("Exceeded allowed volume of requests in Durable Objects free tier.")) };
    const request = new Request<unknown, IncomingRequestCfProperties>("https://relay.test/v1/pair/code/K7");
    const answer = await worker.fetch(request, { ...env, CONTRAIL_GUARD: spent });
    expect([answer.status, answer.headers.get("Access-Control-Allow-Origin")]).toEqual([503, "*"]);
    expect(await answer.json()).toEqual({ error: { code: "internal", message: "Something went wrong." } });
  });
});
