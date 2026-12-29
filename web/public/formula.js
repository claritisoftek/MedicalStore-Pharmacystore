// Rational measurements stay exact. No conversion between amount, mass, activity or salt forms.
const measures = {
  g: ["mass", 1000000n],
  mg: ["mass", 1000n],
  mcg: ["mass", 1n],
  µg: ["mass", 1n],
  μg: ["mass", 1n],
  ml: ["volume", 1n],
  l: ["volume", 1000n],
  iu: ["iu", 1n],
  mmol: ["mmol", 1n],
  meq: ["meq", 1n],
};
export const bases = [
  "tablet",
  "capsule",
  "vial",
  "ampoule",
  "sachet",
  "dose",
  "actuation",
  "patch",
  "suppository",
  "bottle",
  "tube",
  "unit",
  "ml",
  "g",
];
const required = (ok, message) => {
  if (!ok) throw Error(message);
};
export function identity(value) {
  const s = String(value ?? "")
    .trim()
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .toLowerCase();
  required(
    s && !["unknown", "unspecified", "?", "n/a", "-"].includes(s),
    "Missing composition field",
  );
  return s;
}
function scaled(value, unit, per) {
  const s = String(value ?? "").trim(),
    u = identity(unit);
  required(
    /^\d{1,12}(\.\d{1,12})?$/.test(s),
    "Use a positive decimal strength and denominator",
  );
  const [whole, fraction = ""] = s.split(".");
  const amount = BigInt(whole + fraction);
  required(amount > 0n, "Measurements must be positive");
  const m = Object.hasOwn(measures, u) ? measures[u] : null;
  const measure = per && bases.includes(u) && !m ? [u, 1n] : m;
  required(
    measure && (!per || ["g", "mg", "ml", "l", ...bases].includes(u)),
    "Unsupported measurement unit",
  );
  return [measure[0], amount * measure[1], 10n ** BigInt(fraction.length)];
}
function normalizedIngredient(i) {
  const [mass, n, d] = scaled(i.strength, i.unit, false),
    [basis, p, q] = scaled(i.denominator, i.per_unit, true);
  let a = n * q,
    b = d * p;
  while (b) [a, b] = [b, a % b];
  return [
    identity(i.name),
    identity(i.salt),
    mass,
    basis,
    String((n * q) / a),
    String((d * p) / a),
  ];
}
// Equal concentrations in different containers can represent different amounts.
function fillKey(spec, parts) {
  const basis = new Set(parts.map((p) => p[3])),
    base = spec.base_unit;
  required(
    basis.size === 1,
    "Use a common denominator dimension for all ingredients",
  );
  const [dim] = basis;
  if (!base) return null;
  required(bases.includes(base), "Unsupported base unit");
  if (["ml", "g"].includes(base))
    required(
      dim === measures[base][0],
      "Sale unit differs from concentration basis",
    );
  else if (dim !== base) {
    required(
      ["mass", "volume"].includes(dim) &&
        [
          "vial",
          "ampoule",
          "bottle",
          "sachet",
          "tube",
          "dose",
          "actuation",
        ].includes(base),
      "Concentration requires a suitable sale unit",
    );
    required(
      spec.fill_amount && spec.fill_unit,
      "Specify a verified fill amount and unit for this concentration",
    );
  }
  if (!spec.fill_amount && !spec.fill_unit) return null;
  const [kind, n, d] = scaled(spec.fill_amount, spec.fill_unit, true);
  required(
    ["mass", "volume"].includes(kind) && (dim === base || kind === dim),
    "Invalid fill dimension",
  );
  let a = n,
    b = d;
  while (b) [a, b] = [b, a % b];
  return [kind, String(n / a), String(d / a)];
}
export function formulaKey(spec) {
  required(
    Array.isArray(spec?.ingredients) && spec.ingredients.length > 0,
    "Active ingredients required",
  );
  const parts = spec.ingredients.map(normalizedIngredient);
  const fill = fillKey(spec, parts);
  required(
    new Set(parts.map((x) => JSON.stringify(x.slice(0, 2)))).size ===
      parts.length,
    "Duplicate active ingredient and salt",
  );
  return JSON.stringify([
    ...[spec.form, spec.route, spec.release_type, spec.characteristics].map(
      identity,
    ),
    fill,
    parts.map((x) => JSON.stringify(x)).sort(),
  ]);
}
export function exact(a, b) {
  try {
    return (
      [a, b].every((x) => x?.verified === 1 || x?.verified === true) &&
      formulaKey(a) === formulaKey(b)
    );
  } catch {
    return false;
  }
}
export function units(pack, kind, q) {
  const multiplier =
    kind === "box"
      ? pack.units_per_strip * pack.strips_per_box
      : kind === "strip"
        ? pack.units_per_strip
        : kind === "unit"
          ? 1
          : 0;
  required(
    Number.isSafeInteger(q) &&
      q > 0 &&
      Number.isSafeInteger(multiplier) &&
      multiplier > 0 &&
      multiplier * q <= 100000000,
    "Invalid quantity or pack size",
  );
  return q * multiplier;
}
export function difference(original, alternative, q) {
  const total = alternative * q,
    delta = (alternative - original) * q;
  required(
    Number.isSafeInteger(total) && Number.isSafeInteger(delta) && q > 0,
    "Amount outside supported range",
  );
  return { total, delta, savings: Math.max(0, -delta) };
}
