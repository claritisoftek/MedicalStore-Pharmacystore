import test from "node:test";
import assert from "node:assert/strict";
import { formulaKey, exact, units, difference } from "../public/formula.js";
import { indexProduct, matches, suggestions } from "../public/search.js";
// Fictional test data only. No clinical product or registration is represented.
const spec = {
  verified: 1,
  form: "liquid",
  route: "oral",
  release_type: "immediate",
  characteristics: "fictional A",
  ingredients: [
    {
      name: "fictionalin",
      salt: "test salt",
      strength: "12.5",
      unit: "mg",
      denominator: "5",
      per_unit: "ml",
    },
    {
      name: "pretendin",
      salt: "none",
      strength: "0.125",
      unit: "g",
      denominator: "5",
      per_unit: "ml",
    },
  ],
};
test("Complete verified formulas ignore ingredient order and exactly convert mass and concentration", () => {
  const alt = structuredClone(spec);
  Object.assign(alt.ingredients[0], {
    unit: "mcg",
    strength: "2500",
    denominator: "1",
  });
  Object.assign(alt.ingredients[1], {
    unit: "mg",
    strength: "25000",
    denominator: "1",
    per_unit: "l",
  });
  alt.ingredients.reverse();
  assert(exact(spec, alt));
  assert.equal(formulaKey(spec), formulaKey(alt));
  for (const field of ["form", "route", "release_type", "characteristics"])
    assert(!exact(spec, { ...alt, [field]: "different" }));
  for (const change of [
    { salt: "other" },
    { strength: "12.500000000001" },
    { unit: "IU" },
    { denominator: "1" },
    { name: "fictionalyn" },
    { per_unit: "tablet" },
    { salt: "" },
    { denominator: null },
  ]) {
    const b = structuredClone(spec);
    Object.assign(b.ingredients[0], change);
    assert(!exact(spec, b));
  }
  assert(!exact(spec, { ...alt, ingredients: alt.ingredients.slice(0, 1) }));
  assert(!exact(spec, { ...alt, verified: 0 }));
  assert(!exact(spec, {}));
  assert(!exact(null, null));
});
test("Strip and box conversion, integer paisa totals, savings and negative savings floor", () => {
  const pack = { units_per_strip: 10, strips_per_box: 3 };
  assert.equal(units(pack, "unit", 2), 2);
  assert.equal(units(pack, "strip", 2), 20);
  assert.equal(units(pack, "box", 2), 60);
  assert.throws(() => units(pack, "box", 0.5));
  assert.deepEqual(difference(1001, 800, 3), {
    total: 2400,
    delta: -603,
    savings: 603,
  });
  assert.equal(difference(799, 800, 3).savings, 0);
});
test("Indexed multi-term, alias, spelling and stock searches meet p95 on 20,000 fictional items", () => {
  const catalogue = Array.from({ length: 20000 }, (_, id) =>
    indexProduct({
      id,
      sku: "MOCK-" + id,
      name: "Sample " + id,
      brand: "Test Brand",
      sellable: id % 2,
      spec: {
        ...spec,
        composition: "Fictionalin test salt 12.5 mg + Pretendin",
        manufacturer: "Made Up Works",
        ingredients: [{ aliases: "Examplealias" }],
      },
    }),
  );
  const queries = [
    "sample 19999",
    "12.5mg pretendin fictio",
    "TEST SALT examplealias",
    "notincatalogue",
    "MOCK-1978",
    "works",
    "Fictionalin pretendin",
    "examplealias 19991",
  ];
  const timings = [];
  for (let i = 0; i < 160; i++) {
    const q = queries[i % queries.length],
      t = performance.now();
    const result = matches(catalogue, q, null, {
      available: true,
      form: "liquid",
      strength: "12.5",
    });
    timings.push(performance.now() - t);
    assert.equal(!!result.list.length, q !== "notincatalogue");
    assert(result.list.every((p) => p.sellable === 1));
  }
  assert.deepEqual(suggestions(["fictionalin"], "fictionalni"), [
    "fictionalin",
  ]);
  const p95 = timings.sort((a, b) => a - b)[151];
  console.log("20k local search p95 ms", p95.toFixed(2));
  assert(p95 < 200);
});
test("Fictional liquid packs require a matching, explicit fill size", () => {
  const bottle = {
    ...spec,
    base_unit: "bottle",
    fill_amount: "100",
    fill_unit: "ml",
  };
  assert(exact(bottle, { ...bottle, fill_amount: "0.1", fill_unit: "l" }));
  assert(!exact(bottle, { ...bottle, fill_amount: "50" }));
  assert(!exact(bottle, { ...bottle, fill_amount: "" }));
  assert(!exact(bottle, { ...bottle, fill_unit: "g" }));
  assert(!exact(bottle, { ...bottle, base_unit: "tablet" }));
});
