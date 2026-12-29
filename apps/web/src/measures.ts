import type { ApiError, ChooseMeasureRequest, LinkReferenceRequest, MeasureInboxItem, MeasureInboxResponse, MeasureRequest, MeasureResponse } from "@kitchen/shared";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export type MeasuresResult<T> = { state: "ok"; value: T } | { state: "signed-out" } | { state: "error"; reason: string };

async function send<T>(fetchFn: Fetch, url: string, init: RequestInit, read: (response: Response) => Promise<T>): Promise<MeasuresResult<T>> {
  try {
    const response = await fetchFn(url, init);
    if (response.status === 401) return { state: "signed-out" };
    if (!response.ok) {
      const body = (await response.json().catch(() => undefined)) as Partial<ApiError> | undefined;
      return { state: "error", reason: typeof body?.error === "string" ? body.error : `HTTP ${response.status}` };
    }
    return { state: "ok", value: await read(response) };
  } catch (error) {
    return { state: "error", reason: error instanceof Error ? error.message : "Request failed" };
  }
}

const failed = (error: unknown): { state: "error"; reason: string } => ({ state: "error", reason: error instanceof Error ? error.message : "Request failed" });

export function fetchInbox(apiUrl: string, getToken: () => Promise<string>, fetchFn: Fetch = fetch): Promise<MeasuresResult<MeasureInboxItem[]>> {
  return getToken().then(
    (token) => send(fetchFn, `${apiUrl}/api/measures/inbox`, { headers: { Authorization: `Bearer ${token}` } }, async (r) => ((await r.json()) as MeasureInboxResponse).items),
    failed,
  );
}

function put<T>(apiUrl: string, getToken: () => Promise<string>, path: string, body: unknown, read: (response: Response) => Promise<T>, fetchFn: Fetch): Promise<MeasuresResult<T>> {
  return getToken().then(
    (token) =>
      send(fetchFn, `${apiUrl}/api/measures/foods/${path}`, { method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) }, read),
    failed,
  );
}

/** A weight the household measured or typed for a food. */
export const saveMeasure = (apiUrl: string, getToken: () => Promise<string>, foodId: string, measure: MeasureRequest, fetchFn: Fetch = fetch) =>
  put(apiUrl, getToken, foodId, measure, async (r) => (await r.json()) as MeasureResponse, fetchFn);

export const linkReference = (apiUrl: string, getToken: () => Promise<string>, foodId: string, referenceFoodId: string, fetchFn: Fetch = fetch) =>
  put(apiUrl, getToken, `${foodId}/reference`, { referenceFoodId } satisfies LinkReferenceRequest, async () => undefined, fetchFn);

export const chooseMeasure = (apiUrl: string, getToken: () => Promise<string>, foodId: string, measureId: string, fetchFn: Fetch = fetch) =>
  put(apiUrl, getToken, `${foodId}/choice`, { measureId } satisfies ChooseMeasureRequest, async () => undefined, fetchFn);
