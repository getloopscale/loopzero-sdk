import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { afterEach, expect, it, vi } from "vitest";

import { EgressCa } from "../../src/sandbox/egress-ca.js";
import { setUpstreamCaForTests } from "../../src/sandbox/egress-proxy.js";
import { type EgressProxy, startEgressProxy } from "../../src/sandbox/index.js";

// A host with an IPv6 address first, seen from a machine where only IPv4 gets through.
vi.mock("node:dns/promises", () => ({
  lookup: async () => [
    { address: "::1", family: 6 },
    { address: "127.0.0.1", family: 4 },
  ],
}));

const HOST = "two-addresses.test";
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  setUpstreamCaForTests(undefined);
  for (const clean of cleanups.splice(0).reverse()) await clean();
});

async function listen(server: http.Server | https.Server): Promise<number> {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
  return (server.address() as net.AddressInfo).port;
}

async function proxyTo(port: number): Promise<EgressProxy> {
  const p = await startEgressProxy({
    allow: [HOST, "::1", "127.0.0.1"].map((host) => ({ host, ports: [port] })),
    credentials: [
      { host: HOST, header: "authorization", value: () => "real", placeholder: "PLACEHOLDER" },
    ],
  });
  cleanups.push(() => p.close());
  return p;
}

it("a_request_with_a_credential_tries_every_address", async () => {
  const ca = new EgressCa();
  setUpstreamCaForTests(ca.certPem);
  const leaf = ca.issue(HOST);
  const port = await listen(
    https.createServer({ key: leaf.key, cert: leaf.cert }, (req, res) => {
      res.end(req.headers.authorization);
    }),
  );
  const p = await proxyTo(port);

  const answer = await new Promise<string>((resolve, reject) => {
    const s = net.connect(p.socketPath, () =>
      s.write(`CONNECT ${HOST}:${port} HTTP/1.1\r\nHost: ${HOST}:${port}\r\n\r\n`),
    );
    s.once("error", reject);
    s.once("data", () => {
      const createConnection = () => tls.connect({ socket: s, servername: HOST, ca: p.caCertPem });
      https
        .get({ createConnection, host: HOST, port, path: "/" }, (res) => {
          let body = `${res.statusCode} `;
          res.on("data", (d) => {
            body += d;
          });
          res.on("end", () => resolve(body));
        })
        .once("error", reject);
    });
  });

  expect(answer).toBe("200 real");
});

it("a_plain_request_tries_every_address", async () => {
  const port = await listen(http.createServer((_req, res) => void res.end("hello")));
  const p = await proxyTo(port);

  const status = await new Promise<number>((resolve, reject) => {
    http
      .get({ socketPath: p.socketPath, path: `http://${HOST}:${port}/` }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      })
      .once("error", reject);
  });

  expect(status).toBe(200);
});
