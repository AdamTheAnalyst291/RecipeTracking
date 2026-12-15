import type { ApiError, NewPantryProduct, PantryOptionsResponse, PantryProduct, PantryProductChange, PantryResponse } from "@kitchen/shared";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export type PantryResult<T> = { state: "ok"; value: T } | { state: "signed-out" } | { state: "error"; reason: string };

async function send<T>(fetchFn: Fetch, url: string, init: RequestInit, read: (body: unknown) => T): Promise<PantryResult<T>> {
  try {
    const response = await fetchFn(url, init);
    if (response.status === 401) return { state: "signed-out" };
    if (!response.ok) {
      // The API explains a refusal in { error }; anything else (a gateway page) is just the status.
      const body = (await response.json().catch(() => undefined)) as Partial<ApiError> | undefined;
      return { state: "error", reason: typeof body?.error === "string" ? body.error : `HTTP ${response.status}` };
    }
    return { state: "ok", value: read(await response.json()) };
  } catch (error) {
    return { state: "error", reason: error instanceof Error ? error.message : "Request failed" };
  }
}

export function fetchPantry(
  apiUrl: string,
  getToken: () => Promise<string>,
  fetchFn: Fetch = fetch,
): Promise<PantryResult<PantryProduct[]>> {
  return getToken().then((token) =>
    send(fetchFn, `${apiUrl}/api/pantry/products`, { headers: { Authorization: `Bearer ${token}` } }, (body) => (body as PantryResponse).products),
  );
}

/** A token that can't be got is an error to show, like a request that fails; without this the form would wait for ever. */
const tokenFailed = (error: unknown): { state: "error"; reason: string } => ({
  state: "error",
  reason: error instanceof Error ? error.message : "Request failed",
});

/** The foods and units the add-product form chooses from. */
export function fetchPantryOptions(
  apiUrl: string,
  getToken: () => Promise<string>,
  fetchFn: Fetch = fetch,
): Promise<PantryResult<PantryOptionsResponse>> {
  return getToken().then((token) =>
    send(fetchFn, `${apiUrl}/api/pantry/options`, { headers: { Authorization: `Bearer ${token}` } }, (body) => body as PantryOptionsResponse),
    tokenFailed,
  );
}

export function addProduct(
  apiUrl: string,
  getToken: () => Promise<string>,
  product: NewPantryProduct,
  fetchFn: Fetch = fetch,
): Promise<PantryResult<PantryProduct>> {
  return getToken().then((token) =>
    send(
      fetchFn,
      `${apiUrl}/api/pantry/products`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(product),
      },
      (body) => body as PantryProduct,
    ),
    tokenFailed,
  );
}

/** Changes stock, the staple flag and/or the price of one product; resolves to the product as it now stands. */
export function updateProduct(
  apiUrl: string,
  getToken: () => Promise<string>,
  id: string,
  change: PantryProductChange,
  fetchFn: Fetch = fetch,
): Promise<PantryResult<PantryProduct>> {
  return getToken().then((token) =>
    send(
      fetchFn,
      `${apiUrl}/api/pantry/products/${id}`,
      {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(change),
      },
      (body) => body as PantryProduct,
    ),
  );
}

/** The local date as `YYYY-MM-DD`. */
export const today = (): string => new Date().toLocaleDateString("en-CA");

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export const formatPrice = (cents: number): string => dollars.format(cents / 100);

export const formatQuantity = (quantity: number, unit: string): string => `${quantity} ${unit}`;

/** Reads what someone typed as a price, like "2.49" or "$1,234.50"; undefined if it isn't a price in whole cents. */
export function dollarsToCents(text: string): number | undefined {
  // A space inside the number is refused too, for the same reason as a stray comma.
  const cleaned = text.trim().replace(/^\$\s*/, "");
  // Commas only between groups of three: "2,49" is refused, not read as 249 dollars.
  if (!/^(\d+|\d{1,3}(,\d{3})+)(\.\d{1,2})?$/.test(cleaned)) return undefined;
  return Math.round(Number(cleaned.replaceAll(",", "")) * 100);
}
