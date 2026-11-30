import { InvocationContext } from "@azure/functions";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { describe, expect, it, vi } from "vitest";
import { authenticatorFromEnv, withAuth, type AuthenticatedHandler } from "./auth.js";
import { ADAM, CLIENT_ID, MCP_CLIENT_ID, mcpToken, OTHER_CLIENT_ID, request, TENANT_ID, testAuthenticator, testConfig, token } from "./test/identity.js";

const goodEnv = {
  KITCHEN_AUTH_TENANT_ID: TENANT_ID,
  KITCHEN_AUTH_CLIENT_ID: CLIENT_ID,
  KITCHEN_HOUSEHOLD_MEMBERS: ADAM,
};

describe("authenticatorFromEnv", () => {
  it("builds the household from the app settings", async () => {
    const authenticate = authenticatorFromEnv({ ...goodEnv, KITCHEN_HOUSEHOLD_MEMBERS: ` ${ADAM.toUpperCase()} , ` });

    expect(authenticate.config).toEqual({
      tenantId: TENANT_ID,
      clientId: CLIENT_ID,
      mcpClientId: undefined,
      household: { id: "home", memberObjectIds: [ADAM] },
    });
  });

  it.each([
    ["the tenant is missing", { ...goodEnv, KITCHEN_AUTH_TENANT_ID: undefined }],
    ["the client ID is empty", { ...goodEnv, KITCHEN_AUTH_CLIENT_ID: "" }],
    ["the household has no members", { ...goodEnv, KITCHEN_HOUSEHOLD_MEMBERS: "" }],
    [
      "the Key Vault reference didn't resolve",
      { ...goodEnv, KITCHEN_HOUSEHOLD_MEMBERS: "@Microsoft.KeyVault(VaultName=kv;SecretName=household-members)" },
    ],
  ])("refuses every request with 500 when %s", async (_name, env) => {
    const authenticate = authenticatorFromEnv(env);

    const result = await authenticate(request(`Bearer ${await token()}`), "rest");

    expect(authenticate.config).toBeUndefined();
    expect(result).toMatchObject({ ok: false, response: { status: 500 } });
  });
});

describe("which app a token was issued to (azp)", () => {
  const ok: AuthenticatedHandler = async () => ({ status: 200 });
  const rest = withAuth(ok, () => testAuthenticator);
  const mcp = withAuth(ok, () => testAuthenticator, { surface: "mcp" });
  const call = (route: typeof rest, jwt: string) => route(request(`Bearer ${jwt}`), new InvocationContext());

  it("lets the web app's own client onto REST routes", async () => {
    expect((await call(rest, await token())).status).toBe(200);
  });

  it("lets Claude's connector onto /api/mcp", async () => {
    expect((await call(mcp, await mcpToken())).status).toBe(200);
  });

  it.each([
    ["another app", { azp: OTHER_CLIENT_ID }],
    ["no azp at all", { azp: undefined }],
    ["an azp that isn't a string", { azp: 42 as unknown as string }],
  ])("refuses a token from %s with 403 on REST routes and on /api/mcp", async (_name, claims) => {
    const jwt = await token(claims);

    for (const route of [rest, mcp]) {
      const response = await call(route, jwt);
      expect(response.status).toBe(403);
      expect(response.jsonBody).toEqual({ error: "This app isn't allowed to call this part of the kitchen." });
    }
  });

  it("refuses Claude's connector on a REST route with 403", async () => {
    expect((await call(rest, await mcpToken())).status).toBe(403);
  });

  it("refuses the web app's own client on /api/mcp with 403", async () => {
    expect((await call(mcp, await token())).status).toBe(403);
  });

  it("matches the client ID whatever its case", async () => {
    expect((await call(mcp, await mcpToken({ azp: MCP_CLIENT_ID.toUpperCase() }))).status).toBe(200);
    expect((await call(rest, await token({ azp: CLIENT_ID.toUpperCase() }))).status).toBe(200);
  });

  it("still refuses someone outside the household, even from an allowed client", async () => {
    const response = await call(mcp, await mcpToken({ oid: "44444444-4444-4444-8444-444444444444" }));
    expect(response).toMatchObject({ status: 403, jsonBody: { error: "This account isn't a member of the household." } });
  });
});

describe("the MCP client setting (KITCHEN_MCP_CLIENT_ID)", () => {
  // Its own signing key, standing in for Entra's, so tokens can be checked with env-built config.
  async function signer() {
    const pair = await generateKeyPair("RS256");
    const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k", alg: "RS256" }] });
    const sign = (azp: string) =>
      new SignJWT({ iss: `https://login.microsoftonline.com/${TENANT_ID}/v2.0`, aud: CLIENT_ID, oid: ADAM, scp: "access_as_user", azp })
        .setProtectedHeader({ alg: "RS256", kid: "k" })
        .setIssuedAt()
        .setExpirationTime("1h")
        .sign(pair.privateKey);
    return { keys, sign };
  }
  const ok: AuthenticatedHandler = async () => ({ status: 200 });

  it("reads Claude's connector client ID", () => {
    const authenticate = authenticatorFromEnv({ ...goodEnv, KITCHEN_MCP_CLIENT_ID: ` ${MCP_CLIENT_ID.toUpperCase()} ` });

    expect(authenticate.config?.mcpClientId).toBe(MCP_CLIENT_ID);
  });

  it.each([
    ["it is not set", undefined],
    ["it is empty", ""],
    ["it is not a client ID", "kitchen-claude-dev"],
    ["it is the web app's own client ID", CLIENT_ID],
  ])("refuses every client on /api/mcp with 503 when %s, and REST routes still work", async (_name, value) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { keys, sign } = await signer();
    const authenticate = authenticatorFromEnv({ ...goodEnv, KITCHEN_MCP_CLIENT_ID: value }, keys);
    const mcp = withAuth(ok, () => authenticate, { surface: "mcp" });
    const rest = withAuth(ok, () => authenticate);

    for (const azp of [CLIENT_ID, MCP_CLIENT_ID, OTHER_CLIENT_ID]) {
      const response = await mcp(request(`Bearer ${await sign(azp)}`), new InvocationContext());
      expect(response).toMatchObject({ status: 503, jsonBody: { error: "Claude's connector isn't set up on this server yet." } });
    }
    expect((await rest(request(`Bearer ${await sign(CLIENT_ID)}`), new InvocationContext())).status).toBe(200);
    error.mockRestore();
  });

  it("still answers 401 on /api/mcp without a token while it is unset, so clients learn where to sign in", async () => {
    const authenticate = authenticatorFromEnv(goodEnv);
    const mcp = withAuth(ok, () => authenticate, { surface: "mcp" });

    expect((await mcp(request(), new InvocationContext())).status).toBe(401);
  });
});

// Keeps testConfig honest: the shared test identities expect both clients to be set.
it("the shared test config allows the web app on REST and Claude's connector on MCP", () => {
  expect(testConfig).toMatchObject({ clientId: CLIENT_ID, mcpClientId: MCP_CLIENT_ID });
});
