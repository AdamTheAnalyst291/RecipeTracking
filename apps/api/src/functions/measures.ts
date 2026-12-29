import type { HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { FoodMeasureError, type FoodMeasuresStore } from "@kitchen/db";
import type { ApiError, ChooseMeasureRequest, LinkReferenceRequest, MeasureInboxResponse, MeasureRequest, MeasureResponse } from "@kitchen/shared";
import type { AuthenticatedHandler, SignedInUser } from "../auth.js";

/** The measures of the signed-in user's household, and that household's id. */
export type MeasuresAccess = (user: SignedInUser) => Promise<{ measures: FoodMeasuresStore; householdId: string }>;

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const reply = (status: number, error: string): HttpResponseInit => ({ status, jsonBody: { error } satisfies ApiError });

class BadRequest extends Error {}

async function readObject(request: HttpRequest): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new BadRequest("The body must be JSON.");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new BadRequest("The body must be a JSON object.");
  return body as Record<string, unknown>;
}

function parseMeasure(body: Record<string, unknown>): MeasureRequest {
  if (body.kind !== "density" && body.kind !== "each") throw new BadRequest('kind must be "density" or "each".');
  if (typeof body.grams !== "number") throw new BadRequest("grams must be a number.");
  const out: MeasureRequest = { kind: body.kind, grams: body.grams };
  if (body.amount !== undefined) {
    if (typeof body.amount !== "number") throw new BadRequest("amount must be a number.");
    out.amount = body.amount;
  }
  if (body.unitId !== undefined) {
    if (typeof body.unitId !== "string" || !GUID.test(body.unitId)) throw new BadRequest("unitId must be an ID.");
    out.unitId = body.unitId;
  }
  if (body.estimate !== undefined) {
    if (typeof body.estimate !== "boolean") throw new BadRequest("estimate must be true or false.");
    out.estimate = body.estimate;
  }
  return out;
}

function idOf(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string" || !GUID.test(value)) throw new BadRequest(`${key} must be an ID.`);
  return value;
}

export function createMeasuresHandlers(access: MeasuresAccess): {
  inbox: AuthenticatedHandler;
  measure: AuthenticatedHandler;
  reference: AuthenticatedHandler;
  choice: AuthenticatedHandler;
} {
  async function run(
    context: InvocationContext,
    user: SignedInUser,
    work: (measures: FoodMeasuresStore, householdId: string) => Promise<HttpResponseInit>,
  ): Promise<HttpResponseInit> {
    try {
      const { measures, householdId } = await access(user);
      return await work(measures, householdId);
    } catch (error) {
      if (error instanceof BadRequest) return reply(400, error.message);
      if (error instanceof FoodMeasureError) return reply(error.code === "not-found" ? 404 : 400, error.message);
      // The message may name the server or login, so it goes to the log and not to the caller.
      context.error("Measures could not reach the database", error);
      return reply(503, "Couldn't reach the measures right now. Try again shortly.");
    }
  }

  const foodId = (request: HttpRequest): string | undefined => {
    const id = request.params.id ?? "";
    return GUID.test(id) ? id : undefined;
  };

  return {
    /** `GET /api/measures/inbox` */
    inbox: (_request, context, user) =>
      run(context, user, async (measures, householdId) => {
        const body: MeasureInboxResponse = { items: await measures.inbox(householdId) };
        return { status: 200, jsonBody: body };
      }),

    /** `PUT /api/measures/foods/{id}` */
    measure: (request, context, user) =>
      run(context, user, async (measures, householdId) => {
        const id = foodId(request);
        if (!id) return reply(404, "No such food.");
        const result = await measures.setMeasure(householdId, id, parseMeasure(await readObject(request)));
        const body: MeasureResponse = result;
        return { status: 200, jsonBody: body };
      }),

    /** `PUT /api/measures/foods/{id}/reference` */
    reference: (request, context, user) =>
      run(context, user, async (measures, householdId) => {
        const id = foodId(request);
        if (!id) return reply(404, "No such food.");
        const body = await readObject(request);
        const payload: LinkReferenceRequest = { referenceFoodId: idOf(body, "referenceFoodId") };
        await measures.linkReference(householdId, id, payload.referenceFoodId);
        return { status: 204 };
      }),

    /** `PUT /api/measures/foods/{id}/choice` */
    choice: (request, context, user) =>
      run(context, user, async (measures, householdId) => {
        const id = foodId(request);
        if (!id) return reply(404, "No such food.");
        const body = await readObject(request);
        const payload: ChooseMeasureRequest = { measureId: idOf(body, "measureId") };
        await measures.chooseMeasure(householdId, id, payload.measureId);
        return { status: 204 };
      }),
  };
}
