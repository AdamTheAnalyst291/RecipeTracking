import type { NewPantryProduct, PantryOptionsResponse, PantryProduct } from "@kitchen/shared";
import { useId, useState, type FormEvent } from "react";
import { addProduct, dollarsToCents, today } from "./pantry.js";

/** The foods and units, as the Pantry screen loads them once for the form and for every card's "Change unit". */
export type PantryOptions = { state: "loading" } | { state: "error"; reason: string } | { state: "ready"; options: PantryOptionsResponse };

interface Props {
  apiUrl: string;
  getToken: () => Promise<string>;
  loaded: PantryOptions;
  /** Loads the options again (after a failure). */
  reload: () => void;
  /** Replaces the options, so a food this form made is offered for the next product. */
  setOptions: (options: PantryOptionsResponse) => void;
  onAdded: (product: PantryProduct) => void;
  onSignedOut: () => void;
}

/** A number of 0 or more, or undefined for anything else (nothing typed included). */
function amountOf(text: string): number | undefined {
  const amount = Number(text);
  return text.trim() !== "" && Number.isFinite(amount) && amount >= 0 ? amount : undefined;
}

const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The "Add product" form: an existing food or a new one, its unit and stock, and optionally a price. */
export function AddProductForm({ apiUrl, getToken, loaded, reload, setOptions, onAdded, onSignedOut }: Props) {
  const [foodText, setFoodText] = useState("");
  const [name, setName] = useState("");
  const [unitId, setUnitId] = useState("");
  const [stockText, setStockText] = useState("");
  const [staple, setStaple] = useState(false);
  const [priceText, setPriceText] = useState("");
  const [sizeText, setSizeText] = useState("");
  const [date, setDate] = useState(today());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [added, setAdded] = useState<string>();
  const foodListId = useId();

  if (loaded.state !== "ready") {
    return loaded.state === "loading" ? (
      <p>Loading foods and units…</p>
    ) : (
      <p role="alert">
        Couldn't load foods and units ({loaded.reason}){" "}
        <button type="button" onClick={reload}>Try again</button>
      </p>
    );
  }

  const { foods, units } = loaded.options;
  const food = foods.find((f) => sameName(f.name, foodText));
  // The unit the recipes use for the food typed, offered while nothing is picked yet.
  const recipeUnit = food?.recipeUnit ?? null;
  const chosenId = unitId || recipeUnit?.unitId || "";
  const chosen = units.find((u) => u.id === chosenId);
  const unit = chosen?.abbreviation;
  const inUnit = unit ? ` (${unit})` : "";

  /** The request to send, or what is wrong with what was typed. */
  function read(): NewPantryProduct | string {
    if (!foodText.trim()) return "Type or pick a food.";
    if (!chosenId) return "Pick a unit.";
    const stock = stockText.trim() === "" ? 0 : amountOf(stockText);
    if (stock === undefined) return "Type the stock like 2 or 1.5.";

    const product: NewPantryProduct = {
      ...(food ? { foodId: food.id } : { foodName: foodText.trim() }),
      ...(name.trim() ? { name: name.trim() } : {}),
      unitId: chosenId,
      stockQuantity: stock,
      staple,
    };
    // The price is optional, but comes whole.
    if (priceText.trim() || sizeText.trim()) {
      const priceCents = dollarsToCents(priceText);
      if (priceCents === undefined) return "Type the price like 2.49.";
      const packageQuantity = amountOf(sizeText);
      if (!packageQuantity) return "Type the package size.";
      if (!date) return "Pick the date you saw the price.";
      // A later date would stay "the latest price", and real updates would be ignored until then.
      if (date > today()) return "The price date can't be in the future.";
      product.price = { priceCents, packageQuantity, date };
    }
    return product;
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setAdded(undefined);
    const request = read();
    if (typeof request === "string") return setProblem(request);
    setProblem(undefined);
    setBusy(true);
    const result = await addProduct(apiUrl, getToken, request);
    setBusy(false);
    if (result.state === "signed-out") return onSignedOut();
    if (result.state === "error") return setProblem(result.reason);

    const product = result.value;
    // So a food this made is offered, and matched, for the next product.
    if (!foods.some((f) => f.id === product.foodId)) {
      const made = { id: product.foodId, name: foodText.trim(), recipeUnit: null };
      setOptions({ units, foods: [...foods, made].sort((a, b) => a.name.localeCompare(b.name)) });
    }
    setFoodText("");
    setName("");
    setUnitId("");
    setStockText("");
    setStaple(false);
    setPriceText("");
    setSizeText("");
    setDate(today());
    setAdded(product.name);
    onAdded(product);
  }

  return (
    <form aria-label="Add product" className="add-product" noValidate onSubmit={(event) => void save(event)}>
      {/* Locked while saving, or what is typed for the next product would be cleared with this one. */}
      <fieldset className="fields" disabled={busy}>
        <label>
          Food
          <input list={foodListId} value={foodText} autoComplete="off" onChange={(e) => setFoodText(e.target.value)} />
        </label>
        <datalist id={foodListId}>
          {foods.map((f) => (
            <option key={f.id} value={f.name} />
          ))}
        </datalist>
        {foodText.trim() && !food && <p className="new-food">New food: “{foodText.trim()}” will be added.</p>}
        {food && recipeUnit && (
          <p className="recipe-unit">
            Recipes use {food.name} in {recipeUnit.unit} ({recipeUnit.kind}).
            {chosen && chosen.kind !== recipeUnit.kind && (
              <>
                {" "}
                {chosen.abbreviation} is a different kind of unit. It is only counted against those recipes once the app has a measure for {food.name}; “To confirm” asks for it.
              </>
            )}
          </p>
        )}

        <label>
          Product name (optional)
          <input value={name} maxLength={200} placeholder="Same as the food" onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Unit
          <select value={chosenId} onChange={(e) => setUnitId(e.target.value)}>
            <option value="">Pick a unit</option>
            {units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name} ({u.abbreviation})
              </option>
            ))}
          </select>
        </label>
        <label>
          In stock now{inUnit}
          <input inputMode="decimal" value={stockText} placeholder="0" onChange={(e) => setStockText(e.target.value)} />
        </label>
        <label className="staple">
          <input type="checkbox" checked={staple} onChange={(e) => setStaple(e.target.checked)} /> Staple (tracked; anything else is assumed
          needed)
        </label>

        <fieldset>
          <legend>Price (optional)</legend>
          <label>
            Price ($)
            <input inputMode="decimal" value={priceText} onChange={(e) => setPriceText(e.target.value)} />
          </label>
          <label>
            For package of{inUnit}
            <input inputMode="decimal" value={sizeText} onChange={(e) => setSizeText(e.target.value)} />
          </label>
          <label>
            Seen on
            <input type="date" max={today()} value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
        </fieldset>

        <button type="submit">Add to pantry</button>
      </fieldset>
      {problem && <p role="alert">{problem}</p>}
      {added && <p role="status">Added {added}.</p>}
    </form>
  );
}
