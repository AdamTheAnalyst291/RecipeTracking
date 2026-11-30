import type { HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";

/** A group of people who share one kitchen. There is one household for now, with Adam in it. */
export interface Household {
  id: string;
  /** Microsoft Entra object IDs (`oid`) of the people allowed in. */
  memberObjectIds: string[];
}

export interface AuthConfig {
  /** The Entra tenant that signs tokens. */
  tenantId: string;
  /**
   * The kitchen's Entra app registration (kitchen-<env>): every token must be issued for it
   * (`aud`), and it is also the web app's client, the only one let onto the REST routes.
   */
  clientId: string;
  /**
   * Claude's connector registration (kitchen-claude-<env>, ADR-32), the only client let onto
   * `/api/mcp`. Unset until that registration exists; `/api/mcp` then refuses everyone.
   */
  mcpClientId: string | undefined;
  household: Household;
}

/** Someone who signed in and belongs to the household. */
export interface SignedInUser {
  objectId: string;
  name: string | undefined;
  household: Household;
}

export type AuthResult = { ok: true; user: SignedInUser } | { ok: false; response: HttpResponseInit };

/**
 * Which part of the API a request is for, and so which client may call it (card SEC5): the REST
 * routes are the web app's alone and `/api/mcp` is Claude's connector's alone. The web app's own
 * client is never let onto `/api/mcp`, in any environment: MCP Inspector tests on Dev sign in
 * through kitchen-claude-dev, whose Dev registration has Inspector's redirect (ADR-32).
 */
export type Surface = "rest" | "mcp";

export type Authenticator = (request: HttpRequest, surface: Surface) => Promise<AuthResult>;

/** The delegated scope the app registration exposes, `api://<client id>/access_as_user`. */
export const API_SCOPE = "access_as_user";

const unauthenticated: HttpResponseInit = {
  status: 401,
  headers: { "WWW-Authenticate": "Bearer" },
  jsonBody: { error: "Sign in first." },
};

const unavailable: HttpResponseInit = {
  status: 503,
  jsonBody: { error: "Sign-in can't be checked right now. Try again shortly." },
};

const forbidden: HttpResponseInit = {
  status: 403,
  jsonBody: { error: "This account isn't a member of the household." },
};

const wrongClient: HttpResponseInit = {
  status: 403,
  jsonBody: { error: "This app isn't allowed to call this part of the kitchen." },
};

const noMcpClient: HttpResponseInit = {
  status: 503,
  jsonBody: { error: "Claude's connector isn't set up on this server yet." },
};

export function createAuthenticator(config: AuthConfig, keys: JWTVerifyGetKey): Authenticator {
  return async (request, surface) => {
    const header = request.headers.get("authorization");
    const match = header === null ? null : /^Bearer ([^\s]+)$/i.exec(header);
    if (!match?.[1]) return { ok: false, response: unauthenticated };

    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(match[1], keys, {
        issuer: `https://login.microsoftonline.com/${config.tenantId}/v2.0`,
        audience: config.clientId,
        algorithms: ["RS256"],
      }));
    } catch (error) {
      // A token that fails a check is the caller's problem (401). Not reaching Entra's
      // published keys is ours: say so, rather than sending the user round a sign-in loop.
      if (error instanceof errors.JOSEError && !(error instanceof errors.JWKSTimeout)) {
        return { ok: false, response: unauthenticated };
      }
      console.error("Could not check the token against Entra's signing keys", error);
      return { ok: false, response: unavailable };
    }

    // A token the web app got for a person carries the delegated scope; an app-only token
    // (a service principal signing in as itself) has roles instead and is never let in.
    const scopes = typeof payload.scp === "string" ? payload.scp.split(" ") : [];
    const objectId = typeof payload.oid === "string" ? payload.oid.toLowerCase() : "";
    if (!scopes.includes(API_SCOPE) || !config.household.memberObjectIds.includes(objectId)) {
      return { ok: false, response: forbidden };
    }

    // Which app asked for the token (v2 `azp`). Any app granted access_as_user gets tokens with
    // the same `aud`, so this is what keeps Claude's connector off the bank and money REST
    // routes, and every other app off everything. A token without `azp` is refused.
    if (surface === "mcp" && config.mcpClientId === undefined) return { ok: false, response: noMcpClient };
    const allowedClient = surface === "mcp" ? config.mcpClientId : config.clientId;
    const client = typeof payload.azp === "string" ? payload.azp.toLowerCase() : "";
    if (client !== allowedClient) return { ok: false, response: wrongClient };
    return {
      ok: true,
      user: { objectId, name: typeof payload.name === "string" ? payload.name : undefined, household: config.household },
    };
  };
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The only household for now. Its members come from configuration until the database holds them. */
const HOUSEHOLD_ID = "home";

/**
 * Reads the auth settings Terraform puts on the Functions app:
 * - `KITCHEN_AUTH_TENANT_ID`, `KITCHEN_AUTH_CLIENT_ID`: the tenant and the app registration.
 * - `KITCHEN_HOUSEHOLD_MEMBERS`: comma-separated Entra object IDs, from Key Vault.
 * - `KITCHEN_MCP_CLIENT_ID`: Claude's connector registration. Optional: while it's empty or not
 *   a client ID, only `/api/mcp` is refused, and the REST routes carry on.
 * Returns the problem instead when a required setting is missing or not an ID.
 */
function readAuthConfig(env: Record<string, string | undefined>): AuthConfig | string {
  const tenantId = env.KITCHEN_AUTH_TENANT_ID?.trim().toLowerCase() ?? "";
  const clientId = env.KITCHEN_AUTH_CLIENT_ID?.trim().toLowerCase() ?? "";
  const members = (env.KITCHEN_HOUSEHOLD_MEMBERS ?? "")
    .split(",")
    .map((id) => id.trim().toLowerCase())
    .filter((id) => id !== "");
  if (!GUID.test(tenantId)) return "KITCHEN_AUTH_TENANT_ID is not set to a tenant ID";
  if (!GUID.test(clientId)) return "KITCHEN_AUTH_CLIENT_ID is not set to an app registration's client ID";
  if (members.length === 0 || !members.every((id) => GUID.test(id))) {
    return "KITCHEN_HOUSEHOLD_MEMBERS is not a list of object IDs (is the household-members secret in Key Vault?)";
  }
  return { tenantId, clientId, mcpClientId: readMcpClientId(env, clientId), household: { id: HOUSEHOLD_ID, memberObjectIds: members } };
}

function readMcpClientId(env: Record<string, string | undefined>, webClientId: string): string | undefined {
  const mcpClientId = env.KITCHEN_MCP_CLIENT_ID?.trim().toLowerCase() ?? "";
  if (mcpClientId === "") return undefined;
  if (!GUID.test(mcpClientId)) {
    console.error("KITCHEN_MCP_CLIENT_ID is not a client ID; /api/mcp refuses every client until it is");
    return undefined;
  }
  // The web app's client must never reach /api/mcp (see Surface), so this is a setup mistake.
  if (mcpClientId === webClientId) {
    console.error("KITCHEN_MCP_CLIENT_ID is the web app's own client ID, not kitchen-claude-<env>'s; /api/mcp refuses every client until it is fixed");
    return undefined;
  }
  return mcpClientId;
}

/**
 * The authenticator for the deployed API: it trusts the keys Entra publishes for the tenant.
 * Without valid settings it refuses every request with 500, so a setup mistake never lets anyone in.
 */
export function authenticatorFromEnv(
  env: Record<string, string | undefined>,
  keys?: JWTVerifyGetKey,
): Authenticator & { config?: AuthConfig } {
  const config = readAuthConfig(env);
  if (typeof config === "string") {
    console.error(`Sign-in is not configured: ${config}`);
    return async () => ({
      ok: false,
      response: { status: 500, jsonBody: { error: "Sign-in isn't set up on the server." } },
    });
  }
  const entraKeys =
    keys ?? createRemoteJWKSet(new URL(`https://login.microsoftonline.com/${config.tenantId}/discovery/v2.0/keys`));
  return Object.assign(createAuthenticator(config, entraKeys), { config });
}

let fromProcessEnv: Authenticator | undefined;

/** Built on first use, so the app settings are read at request time and Entra's keys are cached. */
export function defaultAuthenticator(): Authenticator {
  fromProcessEnv ??= authenticatorFromEnv(process.env);
  return fromProcessEnv;
}

export type AuthenticatedHandler = (
  request: HttpRequest,
  context: InvocationContext,
  user: SignedInUser,
) => Promise<HttpResponseInit>;

/** The `WWW-Authenticate` value a route sends with a 401, when plain `Bearer` isn't enough. */
export type Challenge = (request: HttpRequest) => string;

export interface AuthOptions {
  /** Which part of the API this is, and so which client may call it. REST unless it says otherwise. */
  surface?: Surface;
  /** Replaces the 401's `WWW-Authenticate` header; the MCP endpoint uses it to tell clients where to sign in. */
  challenge?: Challenge;
}

/** Wraps a handler so it runs only for a signed-in household member, through the client allowed on its surface. */
export function withAuth(
  handler: AuthenticatedHandler,
  getAuthenticator: () => Authenticator = defaultAuthenticator,
  { surface = "rest", challenge }: AuthOptions = {},
): (request: HttpRequest, context: InvocationContext) => Promise<HttpResponseInit> {
  return async (request, context) => {
    const result = await getAuthenticator()(request, surface);
    if (!result.ok) {
      if (challenge === undefined || result.response.status !== 401) return result.response;
      return { ...result.response, headers: { ...(result.response.headers as Record<string, string>), "WWW-Authenticate": challenge(request) } };
    }
    return handler(request, context, result.user);
  };
}
