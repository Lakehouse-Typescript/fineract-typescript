import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import type { Fineract } from "./index.js";
import { route } from "./api.js";
import { FineractError, int, missing, requireThat, text } from "./errors.js";

export interface ServerOptions {
  credentials?: { username: string; password: string };
  maxBodyBytes?: number;
  onError?: (error: unknown) => void;
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return (
      "{" +
      Object.keys(record)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + canonical(record[k]))
        .join(",") +
      "}"
    );
  }
  return JSON.stringify(value);
}
function send(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify(data));
}
async function readBody(req: IncomingMessage, max: number): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    requireThat(size <= max, "Request body is too large.", undefined, "error.msg.payload.too.large", 413);
    chunks.push(chunk);
  }
  if (!size) return {};
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new FineractError(400, "error.msg.invalid.json", "The body must be valid JSON.");
  }
  requireThat(value && typeof value === "object" && !Array.isArray(value), "Expected a JSON object.");
  return value as Record<string, unknown>;
}
function decode(segment: string) {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new FineractError(400, "error.msg.invalid.path", "Invalid path encoding.");
  }
}
function project(response: unknown, fields: string | null): unknown {
  if (!fields || !response || typeof response !== "object") return response;
  if (Array.isArray(response)) return response.map((item) => project(item, fields));
  if ("pageItems" in response) return { ...response, pageItems: project(response.pageItems, fields) };
  const wanted = new Set(fields.split(",").map((x) => x.trim()));
  return Object.fromEntries(Object.entries(response).filter(([k]) => wanted.has(k)));
}
/** Supply one embedded database or a set of tenant databases. The caller owns their lifetimes. */
export function createFineractServer(
  engine: Fineract | readonly Fineract[],
  options: ServerOptions = {},
): Server {
  const instances: readonly Fineract[] = Array.isArray(engine) ? engine : [engine as Fineract];
  const banks = new Map(instances.map((bank) => [bank.tenant, bank]));
  requireThat(banks.size > 0 && banks.size === instances.length, "Provide one engine per unique tenant.");
  const max = int(options.maxBodyBytes ?? 1024 * 1024, "maxBodyBytes", 1, 16 * 1024 * 1024);
  const auth = options.credentials;
  if (auth)
    requireThat(
      typeof auth.password === "string" &&
        auth.password.length > 0 &&
        !text(auth.username, "username").includes(":"),
      "Provide an HTTP username and password.",
    );
  const expected = auth
    ? Buffer.from("Basic " + Buffer.from(auth.username + ":" + auth.password).toString("base64"))
    : undefined;
  const server = createServer(async (req, res) => {
    try {
      const method = req.method ?? "GET";
      const url = new URL(req.url ?? "/", "http://localhost");
      if (
        method === "GET" &&
        ["/actuator/health", "/fineract-provider/actuator/health"].includes(url.pathname)
      ) {
        send(res, 200, { status: "UP", groups: ["liveness", "readiness"] });
        return;
      }
      if (expected) {
        const header = Buffer.from(req.headers.authorization ?? "");
        if (expected.length !== header.length || !timingSafeEqual(expected, header)) {
          res.setHeader("WWW-Authenticate", 'Basic realm="Fineract"');
          throw new FineractError(401, "error.msg.not.authenticated", "Valid credentials are required.");
        }
      }
      const tenant =
        req.headers["fineract-platform-tenantid"] ??
        url.searchParams.get("tenantIdentifier") ??
        (banks.size === 1 ? instances[0]!.tenant : "default");
      const bank = banks.get(String(tenant)) ?? missing("tenant", String(tenant));
      const match = /^\/(?:(?:fineract-provider\/)?api\/)?v1\/(.+?)\/?$/.exec(url.pathname);
      if (!match) missing("route", url.pathname);
      requireThat(
        ["GET", "POST", "PUT", "DELETE"].includes(method),
        "Unsupported HTTP method.",
        undefined,
        "error.msg.method.not.allowed",
        405,
      );
      const path = match[1]!.split("/").map(decode);
      const body = method === "GET" ? {} : await readBody(req, max);
      const run = () => route(bank, method, path, url.searchParams, body);
      if (method === "GET") {
        const value = bank.store.tx(run, false);
        send(res, 200, project(value, url.searchParams.get("fields")));
      } else {
        const key = req.headers["idempotency-key"];
        const signature = key
          ? canonical([method, path, Array.from(url.searchParams.entries()).sort(), body])
          : "";
        const result = bank.store.run(key === undefined ? undefined : String(key), signature, run);
        if (result.cached) res.setHeader("X-Served-From-Cache", "true");
        send(res, 200, result.body);
      }
    } catch (e) {
      if (e instanceof FineractError) send(res, e.status, e.toJSON());
      else {
        options.onError?.(e);
        send(
          res,
          500,
          new FineractError(500, "error.msg.internal", "Unable to complete this request.").toJSON(),
        );
      }
    }
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  return server;
}
