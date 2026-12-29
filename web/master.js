import ExcelJS from "exceljs";
import { parse } from "csv-parse/sync";
import { rows } from "./db.js";
import { compatibleWorkbook } from "./workbook.js";
import { assert, integer, text, digest, now } from "./service.js";
import { formulaKey, bases, identity } from "./public/formula.js";
import { requireRole } from "./finder.js";

export const fields =
  "sku manufacturer form route release_type characteristics base_unit units_per_strip strips_per_box policy drap source_ref name salt strength unit denominator per_unit aliases fill_amount fill_unit".split(
    " ",
  );
export async function readSheet(v) {
  const buf = Buffer.from(v.file || "", "base64");
  assert(
    buf.length && buf.length <= 5242880,
    "Upload a CSV or Excel file up to 5 MB",
  );
  let data = [];
  try {
    if (v.type === "csv")
      data = parse(buf, {
        bom: true,
        skip_empty_lines: true,
        trim: true,
        max_record_size: 20000,
      });
    else {
      assert(v.type === "xlsx", "Choose CSV or Excel");
      const w = new ExcelJS.Workbook();
      await w.xlsx.load(await compatibleWorkbook(buf));
      assert(
        w.worksheets.length === 1 && w.worksheets[0].rowCount <= 5001,
        "Use one sheet of up to 5000 rows",
      );
      w.worksheets[0].eachRow((row, n) => {
        assert(row.cellCount <= 100, "Too many columns");
        const rec = [];
        for (let i = 1; i <= row.cellCount; i++) {
          const cell = row.getCell(i);
          assert(!cell.formula, "No Excel formulas allowed on row " + n);
          rec.push(cell.text.trim());
        }
        data.push(rec);
      });
    }
  } catch (err) {
    if (err.status) throw err;
    assert(
      false,
      "Cannot read the file. Check quoting, worksheet and column count.",
    );
  }
  assert(data.length >= 2 && data.length <= 5001, "Use 1–5000 ingredient rows");
  const headers = data.shift().map((s) => s.trim());
  assert(
    headers.every(Boolean) &&
      new Set(headers).size === headers.length &&
      headers.length <= 100,
    "Use unique nonempty column headings",
  );
  return { headers, data };
}
function clean(v) {
  const item = Object.fromEntries(
    fields.map((k) => [k, text(v[k] || "", 250)]),
  );
  for (const field of [
    "manufacturer",
    "form",
    "route",
    "release_type",
    "characteristics",
    "name",
    "salt",
    "base_unit",
    "per_unit",
  ])
    item[field] = identity(item[field]);
  for (const k of [
    "manufacturer",
    "form",
    "route",
    "release_type",
    "name",
    "salt",
  ])
    text(item[k], 160);
  assert(item.sku && item.source_ref, "SKU and evidence source are required");
  text(item.sku, 100);
  text(item.drap, 120);
  assert(
    ["Blocked", "Prescriber", "Review"].includes(item.policy),
    "Specify Blocked, Prescriber or Review",
  );
  assert(bases.includes(item.base_unit), "Unsupported base unit");
  const strip = integer(item.units_per_strip || 0),
    box = integer(item.strips_per_box || 0);
  item.units_per_strip = strip;
  item.strips_per_box = box;
  item.fill_unit = item.fill_unit.toLowerCase();
  item.unit = identity(item.unit);
  assert(
    strip <= 10000 && box <= 10000 && (!box || strip),
    "Check units per strip and strips per box",
  );
  assert(
    item.per_unit === item.base_unit ||
      ["ml", "l", "mg", "g"].includes(item.per_unit),
    "Denominator must match the sale unit or be a concentration",
  );
  item.aliases = item.aliases
    .split("|")
    .filter((s) => s.trim())
    .map((s) => text(identity(s), 160));
  return item;
}
export async function preview(db, v) {
  const { headers, data } = await readSheet(v);
  const errors = [],
    groups = new Map(),
    mapping = v.mapping || {};
  const indices = Object.fromEntries(
    fields.map((k) => [k, headers.indexOf(mapping[k] ?? k)]),
  );
  if (!v.mapping) return { headers, fields };
  const products = new Map(
    (
      await rows(
        db,
        "SELECT id,sku,name,prescription,price,brand,barcode,variant FROM products WHERE active=1",
      )
    ).map((p) => [p.sku, p]),
  );
  data.forEach((record, i) => {
    try {
      const item = clean(
        Object.fromEntries(fields.map((k) => [k, record[indices[k]] || ""])),
      );
      const product = products.get(item.sku);
      assert(product, "Unknown SKU. Create the stock item first.");
      assert(
        product.prescription !== null,
        "Set prescription status in Stock first",
      );
      const {
        name,
        salt,
        strength,
        unit,
        denominator,
        per_unit,
        aliases,
        ...meta
      } = item;
      const group = groups.get(item.sku) || { meta, product, ingredients: [] };
      assert(
        JSON.stringify(group.meta) === JSON.stringify(meta),
        "Conflicting fields for this SKU",
      );
      assert(group.ingredients.length < 30, "Too many ingredients");
      assert(
        Number.isSafeInteger(
          product.price *
            (item.units_per_strip || 1) *
            (item.strips_per_box || 1),
        ),
        "Pack price exceeds supported range",
      );
      group.ingredients.push({
        name,
        salt,
        strength,
        unit,
        denominator,
        per_unit,
        aliases,
      });
      formulaKey({ ...meta, ingredients: group.ingredients });
      groups.set(item.sku, group);
    } catch (error) {
      errors.push({ row: i + 2, error: error.message });
    }
  });
  const records = [...groups.values()];
  const key = digest(JSON.stringify({ records, mapping }));
  if ((await rows(db, "SELECT id FROM imports WHERE digest=?", [key])).length)
    errors.push({ row: 0, error: "This composition file was already applied" });
  return { records, errors, key };
}
async function lookup(c, table, name) {
  const result = await rows(
    c,
    `INSERT INTO ${table}(name) VALUES(?) ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)`,
    [name],
  );
  return result.insertId;
}
export async function applyMaster(c, user, v) {
  await requireRole(c, user, ["Admin", "Manager", "Pharmacist"]);
  const result = await preview(c, v);
  assert(
    result.key === v.key && !result.errors.length && result.records.length,
    "Validate and preview the current records first",
  );
  for (const { meta: m, ingredients, product } of result.records) {
    const id = product.id,
      hash = digest(formulaKey({ ...m, ingredients }));
    const ids = [];
    for (const [table, value] of [
      ["manufacturers", m.manufacturer],
      ["dosage_forms", m.form],
      ["routes", m.route],
      ["release_types", m.release_type],
    ])
      ids.push(await lookup(c, table, value));
    await rows(
      c,
      `INSERT INTO medicine_specs VALUES(?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE manufacturer_id=VALUES(manufacturer_id),form_id=VALUES(form_id),route_id=VALUES(route_id),release_id=VALUES(release_id),characteristics=VALUES(characteristics),drap=VALUES(drap),policy=VALUES(policy),formula=VALUES(formula)`,
      [id, ...ids, m.characteristics, m.drap, m.policy, hash],
    );
    await rows(
      c,
      "INSERT INTO pack_units VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE base_unit=VALUES(base_unit),units_per_strip=VALUES(units_per_strip),strips_per_box=VALUES(strips_per_box)",
      [id, m.base_unit, m.units_per_strip, m.strips_per_box],
    );
    await rows(c, "DELETE FROM medicine_fills WHERE product_id=?", [id]);
    if (m.fill_amount)
      await rows(c, "INSERT INTO medicine_fills VALUES(?,?,?)", [
        id,
        m.fill_amount,
        m.fill_unit,
      ]);
    await rows(c, "DELETE FROM medicine_ingredients WHERE product_id=?", [id]);
    for (const i of ingredients) {
      const ing = (
        await rows(
          c,
          "INSERT INTO ingredients(name,salt) VALUES(?,?) ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)",
          [i.name, i.salt],
        )
      ).insertId;
      for (const alias of i.aliases)
        await rows(c, "INSERT IGNORE INTO ingredient_aliases VALUES(?,?)", [
          ing,
          alias,
        ]);
      await rows(c, "INSERT INTO medicine_ingredients VALUES(?,?,?,?,?,?)", [
        id,
        ing,
        i.strength,
        i.unit,
        i.denominator,
        i.per_unit,
      ]);
    }
    await rows(
      c,
      "INSERT INTO medicine_verifications(product_id,user_id,created,source_ref,verified,formula) VALUES(?,?,?,?,?,?)",
      [
        id,
        user.id,
        now(),
        m.source_ref,
        user.role === "Pharmacist" && v.attest === true ? 1 : 0,
        hash,
      ],
    );
    await rows(
      c,
      "UPDATE substitution_approvals SET status='Invalidated' WHERE (requested_id=? OR replacement_id=?) AND status IN ('Pending','Approved')",
      [id, id],
    );
  }
  await rows(c, "INSERT INTO imports(digest,created,`rows`) VALUES(?,?,?)", [
    result.key,
    now(),
    result.records.length,
  ]);
  return result.records.length;
}
