import type { MeasureInboxItem, PantryOptionsResponse } from "@kitchen/shared";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { chooseMeasure, fetchInbox, linkReference, saveMeasure, type MeasuresResult } from "./measures.js";

interface Props {
  apiUrl: string;
  getToken: () => Promise<string>;
  units: PantryOptionsResponse["units"];
  onSignedOut: () => void;
}

type Loaded = { state: "loading" } | { state: "error"; reason: string } | { state: "ready"; items: MeasureInboxItem[] };

const keyOf = (item: MeasureInboxItem): string => `${item.type}:${item.foodId}:${"kind" in item ? item.kind : ""}`;
const round = (n: number): string => String(Math.round(n * 1000) / 1000);

/**
 * "To confirm": everything the app won't decide on its own (ADR-40). A suggested reference food
 * is applied only by a tap, several measures wait for a choice, and an estimate stays labelled
 * until a weighing replaces it.
 */
export function MeasuresInbox({ apiUrl, getToken, units, onSignedOut }: Props) {
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [problem, setProblem] = useState<string>();

  const load = useCallback(async () => {
    const result = await fetchInbox(apiUrl, getToken);
    if (result.state === "signed-out") return onSignedOut();
    setLoaded(result.state === "ok" ? { state: "ready", items: result.value } : { state: "error", reason: result.reason });
  }, [apiUrl, getToken, onSignedOut]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Runs a save, then reloads the inbox: what was confirmed leaves it, and what that unlocked shows. */
  async function act(run: () => Promise<MeasuresResult<unknown>>): Promise<boolean> {
    setProblem(undefined);
    const result = await run();
    if (result.state === "signed-out") {
      onSignedOut();
      return false;
    }
    if (result.state === "error") {
      setProblem(result.reason);
      return false;
    }
    await load();
    return true;
  }

  if (loaded.state === "loading") return <p>Loading what needs confirming…</p>;
  if (loaded.state === "error") {
    return (
      <p role="alert">
        Couldn't load what needs confirming ({loaded.reason}) <button type="button" onClick={() => void load()}>Try again</button>
      </p>
    );
  }
  if (loaded.items.length === 0) return <p>Nothing to confirm.</p>;

  const volumeUnits = units.filter((u) => u.kind === "volume");
  return (
    <>
      {problem && <p role="alert">{problem}</p>}
      <ul className="measure-inbox">
        {loaded.items.map((item) => (
          <li key={keyOf(item)} aria-label={`${item.food}: ${item.type}`}>
            <strong>{item.food}</strong>
            {item.type === "link" && (
              <>
                <p>{item.reason}</p>
                <p>Is it one of these? Nothing is used until you pick.</p>
                {item.suggestions.map((s) => (
                  <button key={s.referenceFoodId} type="button" onClick={() => void act(() => linkReference(apiUrl, getToken, item.foodId, s.referenceFoodId))}>
                    Use “{s.name}”
                  </button>
                ))}
                <MeasureForm item={item} units={volumeUnits} act={(m) => act(() => saveMeasure(apiUrl, getToken, item.foodId, m))} />
              </>
            )}
            {item.type === "measure" && (
              <>
                <p>{item.reason}</p>
                <MeasureForm item={item} units={volumeUnits} act={(m) => act(() => saveMeasure(apiUrl, getToken, item.foodId, m))} />
              </>
            )}
            {item.type === "variant" && (
              <>
                <p>
                  More than one {item.kind === "density" ? "volume" : "size"} measure is on record. Pick the one that matches what you buy; they are never averaged.
                </p>
                {item.choices.map((c) => (
                  <button key={c.measureId} type="button" onClick={() => void act(() => chooseMeasure(apiUrl, getToken, item.foodId, c.measureId))}>
                    {c.description} ({round(c.value)} g per {item.kind === "density" ? "ml" : "each"})
                  </button>
                ))}
              </>
            )}
            {item.type === "estimate-check" && (
              <>
                <p role="note" className="estimate-warning">
                  Estimate, not a measurement: {round(item.value)} g per {item.kind === "density" ? "ml" : "each"} ({item.source === "typed" ? "typed by you" : "a USDA size such as “medium”"}). Weigh one to replace it.
                </p>
                {item.kind === "each" && <EachForm save={(grams) => act(() => saveMeasure(apiUrl, getToken, item.foodId, { kind: "each", grams, estimate: false }))} />}
              </>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

/** "1 tsp weighs 2 g": a weight the household measured, always allowed. */
function MeasureForm({ item, units, act }: { item: MeasureInboxItem; units: Props["units"]; act: (m: { kind: "density"; amount: number; unitId: string; grams: number }) => Promise<boolean> }) {
  const [amount, setAmount] = useState("1");
  const [unitId, setUnitId] = useState(units.find((u) => u.abbreviation === "tsp")?.id ?? units[0]?.id ?? "");
  const [grams, setGrams] = useState("");
  const [problem, setProblem] = useState<string>();

  async function submit(event: FormEvent) {
    event.preventDefault();
    const a = Number(amount);
    const g = Number(grams);
    if (!(a > 0) || !(g > 0) || !unitId) return setProblem("Type the amount and its weight in grams, like 1 tsp and 2 g.");
    setProblem(undefined);
    await act({ kind: "density", amount: a, unitId, grams: g });
  }

  return (
    <form aria-label={`Measure ${item.food}`} onSubmit={(e) => void submit(e)} noValidate>
      <p>Or enter a weight you measured:</p>
      <label>
        Amount
        <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </label>
      <label>
        Unit
        <select value={unitId} onChange={(e) => setUnitId(e.target.value)}>
          {units.map((u) => (
            <option key={u.id} value={u.id}>
              {u.abbreviation}
            </option>
          ))}
        </select>
      </label>
      <label>
        Weighs (g)
        <input inputMode="decimal" value={grams} onChange={(e) => setGrams(e.target.value)} />
      </label>
      <button type="submit">Save measure</button>
      {problem && <p role="alert">{problem}</p>}
    </form>
  );
}

function EachForm({ save }: { save: (grams: number) => Promise<boolean> }) {
  const [grams, setGrams] = useState("");
  const [problem, setProblem] = useState<string>();
  return (
    <form
      aria-label="Weigh one"
      noValidate
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        const g = Number(grams);
        if (!(g > 0)) return setProblem("Type the weight of one, in grams.");
        setProblem(undefined);
        void save(g);
      }}
    >
      <label>
        One weighs (g)
        <input inputMode="decimal" value={grams} onChange={(e) => setGrams(e.target.value)} />
      </label>
      <button type="submit">Replace estimate</button>
      {problem && <p role="alert">{problem}</p>}
    </form>
  );
}
