/** Stands in for Cloudflare's TURN service and its analytics. What it answers depends on the ID of the key. */
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestProject } from "vitest/node";

/** As the documentation has it, with the port that browsers refuse, which older answers had. */
const ICE_SERVERS = [
  { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:53"] },
  {
    urls: ["turn:turn.cloudflare.com:3478?transport=udp", "turn:turn.cloudflare.com:53?transport=udp", "turns:turn.cloudflare.com:443?transport=tcp"],
    username: "a-user",
    credential: "a-password",
  },
];

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  let asked: unknown = null;
  const server = createServer(async (request, response) => {
    const reply = (status: number, body: unknown) =>
      void response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    if (request.url === "/asked") return reply(200, asked);
    const body = await json(request);
    asked = { method: request.method, url: request.url, authorization: request.headers.authorization, body };
    if (request.url === "/graphql") {
      const { key } = (body as { variables: { key: string } }).variables;
      if (key === "secret") return reply(200, { data: null, errors: [{ message: "not authorized for that account" }] });
      const groups = key === "unused" ? [] : [{ sum: { egressBytes: 2e9 } }];
      return reply(200, { data: { viewer: { accounts: [{ callsTurnUsageAdaptiveGroups: groups }] } }, errors: null });
    }
    const key = /^\/v1\/turn\/keys\/([^/]+)\/credentials\/generate-ice-servers$/.exec(request.url ?? "")?.[1];
    if (key === undefined) return reply(404, {});
    if (key === "revoked") return reply(401, { errors: [{ code: 10_000 }] });
    if (key === "odd") return reply(201, { hello: "there" });
    if (key !== "silent") reply(201, { iceServers: ICE_SERVERS });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  project.provide("standIn", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  return () =>
    new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
}

async function json(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return chunks.length === 0 ? null : JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
