import { rows } from "./db.js";
import { assert, integer, text, day, now, digest } from "./service.js";
import { formulaKey, exact, difference } from "./public/formula.js";

export const stockJoins = `LEFT JOIN batch_controls bc ON bc.batch_id=b.id
 LEFT JOIN racks r ON r.id=COALESCE(bc.rack_id,1)
 LEFT JOIN warehouses w ON w.id=r.warehouse_id`;
export const eligible =
  "CASE WHEN COALESCE(bc.disposition,'Available')='Available' THEN GREATEST(0,b.quantity-COALESCE(bc.reserved,0)-COALESCE(bc.damaged,0)) ELSE 0 END";
export const branchSql = "COALESCE(w.branch_id,1)";
export async function branch(db, id = 1) {
  const n = integer(id, 1);
  assert(
    (await rows(db, "SELECT id FROM branches WHERE id=?", [n])).length,
    "Unknown branch",
  );
  return n;
}
export async function requireRole(db, user, roles) {
  const [current] = await rows(
    db,
    "SELECT role FROM users WHERE id=? AND active=1 FOR UPDATE",
    [user.id],
  );
  assert(
    current && current.role === user.role && roles.includes(current.role),
    "Access changed. Sign in again.",
  );
}
export async function specs(db, ids = null) {
  const filter = ids
    ? ` WHERE m.product_id IN (${ids.map(() => "?").join(",")})`
    : "";
  const specs = await rows(
    db,
    `SELECT m.product_id,m.formula,m.characteristics,m.drap,m.policy,
  f.name AS form,t.name AS release_type,a.name AS route,mf.name AS manufacturer,
  mfills.fill_amount,mfills.fill_unit,u.base_unit,u.units_per_strip,u.strips_per_box,v.id AS verification_id,v.source_ref,
  IF(v.verified=1 AND v.formula=m.formula,1,0) verified
  FROM medicine_specs m JOIN dosage_forms f ON f.id=m.form_id JOIN release_types t ON t.id=m.release_id
  JOIN routes a ON a.id=m.route_id JOIN manufacturers mf ON mf.id=m.manufacturer_id
  JOIN pack_units u ON u.product_id=m.product_id
  LEFT JOIN medicine_fills mfills ON mfills.product_id=m.product_id
  LEFT JOIN medicine_verifications v ON v.id=(SELECT MAX(x.id) FROM medicine_verifications x WHERE x.product_id=m.product_id)${filter}`,
    ids || [],
  );
  const map = new Map(
    specs.map((s) => [s.product_id, { ...s, ingredients: [] }]),
  );
  if (!map.size) return map;
  const parts = await rows(
    db,
    `SELECT m.*,i.name,i.salt,
  (SELECT GROUP_CONCAT(alias SEPARATOR ' | ') FROM ingredient_aliases al WHERE al.ingredient_id=i.id) aliases
 FROM medicine_ingredients m JOIN ingredients i ON m.ingredient_id=i.id${filter} ORDER BY m.product_id,i.id`,
    ids || [],
  );
  for (const i of parts) map.get(i.product_id)?.ingredients.push(i);
  for (const s of map.values()) {
    try {
      if (digest(formulaKey(s)) !== s.formula) s.verified = 0;
    } catch {
      s.verified = 0;
    }
    s.composition = s.ingredients
      .map(
        (i) =>
          `${i.name}${i.salt === "none" ? "" : " (" + i.salt + ")"} ${i.strength} ${i.unit}/${i.denominator} ${i.per_unit}`,
      )
      .join(" + ");
    if (s.fill_amount)
      s.composition +=
        " · Fill " + s.fill_amount + " " + s.fill_unit + " per " + s.base_unit;
  }
  return map;
}
export async function inventory(db, today, details, branchId, ids = null) {
  const end = new Date(today + "T00:00:00Z");
  end.setUTCDate(end.getUTCDate() + 90);
  const filter = ids
    ? ` WHERE b.product_id IN (${ids.map(() => "?").join(",")})`
    : "";
  const summary = details
    ? `,COALESCE(SUM(IF(l.expiry<?,l.quantity,0)),0) expired,
 COALESCE(SUM(IF(l.expiry BETWEEN ? AND ?,l.free,0)),0) expiring,
 MIN(IF(l.expiry>=? AND l.free>0,l.expiry,NULL)) next_expiry`
    : "";
  const products = await rows(
    db,
    `SELECT p.*,COALESCE(SUM(l.quantity),0) stock,COALESCE(SUM(IF(l.expiry>=?,l.free,0)),0) sellable ${summary}
 FROM products p LEFT JOIN (SELECT b.*, ${eligible} free, ${branchSql} branch_id FROM batches b ${stockJoins} ${filter}) l
 ON l.product_id=p.id AND l.branch_id=? WHERE p.active=1 ${ids ? "AND p.id IN (" + ids.map(() => "?").join(",") + ")" : ""}
 GROUP BY p.id ORDER BY p.name`,
    [
      today,
      ...(details ? [today, today, end.toISOString().slice(0, 10), today] : []),
      ...(ids || []),
      branchId,
      ...(ids || []),
    ],
  );
  const master = await specs(db, ids);
  return products.map((p) => ({ ...p, spec: master.get(p.id) || null }));
}
export async function compare(db, original, branchId, quantity) {
  const [requested] = await inventory(db, day(), true, branchId, [original]);
  assert(requested, "Unknown requested medicine");
  const ids = requested.spec?.verified
    ? (
        await rows(
          db,
          "SELECT product_id FROM medicine_specs WHERE formula=? AND product_id<>?",
          [requested.spec.formula, original],
        )
      ).map((r) => r.product_id)
    : [];
  const alternatives = ids.length
    ? await inventory(db, day(), true, branchId, ids)
    : [];
  const list = [
    requested,
    ...alternatives.filter((p) => exact(p.spec, requested.spec)),
  ];
  const lots = await rows(
    db,
    `SELECT b.product_id,b.batch,b.expiry,r.rack,r.shelf,w.name warehouse,${eligible} AS available
 FROM batches b ${stockJoins} WHERE ${branchSql}=? AND b.expiry>=? AND ${eligible}>0 AND b.product_id IN (${list.map(() => "?").join(",")})
 ORDER BY b.expiry,b.id`,
    [branchId, day(), ...list.map((p) => p.id)],
  );
  for (const p of list) {
    p.lots = lots.filter((l) => l.product_id === p.id);
    p.comparable = !!p.spec && p.spec.base_unit === requested.spec?.base_unit;
    if (p.comparable) {
      assert(
        Number.isSafeInteger(Math.max(requested.price, p.price) * quantity),
        "Quantity total too large",
      );
      Object.assign(p, difference(requested.price, p.price, quantity));
    }
  }
  return list;
}
export async function pair(db, requested, replacement) {
  assert(requested !== replacement, "Choose a different medicine");
  const master = await specs(db, [requested, replacement]);
  const products = await rows(
    db,
    "SELECT * FROM products WHERE id IN (?,?) AND active=1",
    [requested, replacement],
  );
  const [a, b] = [requested, replacement].map((id) => ({
    ...products.find((p) => p.id === id),
    spec: master.get(id),
  }));
  assert(
    a.id &&
      b.id &&
      exact(a.spec, b.spec) &&
      a.spec.base_unit === b.spec.base_unit,
    "Both medicines need verified matching specifications and sale units",
  );
  assert(
    [a, b].every(
      (p) =>
        p.prescription !== null &&
        ["Prescriber", "Review"].includes(p.spec.policy),
    ),
    "Substitution blocked or restrictions unknown",
  );
  const restricted = [a, b].some(
    (p) => p.prescription === 1 || p.spec.policy === "Prescriber",
  );
  const snapshot = digest(
    JSON.stringify(
      [a, b].map((p) => [
        p.id,
        p.price,
        p.prescription,
        p.spec.verification_id,
        p.spec.policy,
        p.spec.formula,
        p.spec.base_unit,
      ]),
    ),
  );
  return { a, b, snapshot, restricted };
}
export async function requestReview(db, user, v) {
  await requireRole(db, user, ["Admin", "Manager", "Cashier", "Pharmacist"]);
  const site = await branch(db, v.branch_id),
    q = integer(v.quantity, 1),
    reason = text(v.reason);
  assert(reason, "Enter a substitution reason");
  const { a, b, snapshot } = await pair(
    db,
    integer(v.requested_id, 1),
    integer(v.replacement_id, 1),
  );
  const [stock] = await inventory(db, day(), false, site, [b.id]);
  assert(stock.sellable >= q, "Insufficient replacement stock");
  const result = await rows(
    db,
    `INSERT INTO substitution_approvals(created,branch_id,salesperson_id,requested_id,replacement_id,requested_price,replacement_price,quantity,reason,status,valid_until,snapshot)
 VALUES(?,?,?,?,?,?,?,?,?,'Pending',?,?)`,
    [
      now(),
      site,
      user.id,
      a.id,
      b.id,
      a.price,
      b.price,
      q,
      reason,
      Date.now() + 1800000,
      snapshot,
    ],
  );
  return result.insertId;
}
export async function decide(db, user, v) {
  await requireRole(db, user, ["Pharmacist"]);
  const [review] = await rows(
    db,
    "SELECT * FROM substitution_approvals WHERE id=? FOR UPDATE",
    [integer(v.id, 1)],
  );
  assert(
    review && review.status === "Pending" && review.valid_until > Date.now(),
    "Review expired or already decided",
  );
  assert(
    review.salesperson_id !== user.id,
    "An independent pharmacist must review",
  );
  const note = text(v.note),
    ref = text(v.prescriber_ref || "", 160);
  assert(
    note && ["Approved", "Rejected"].includes(v.status),
    "Decision and note required",
  );
  if (v.status === "Approved") {
    const { snapshot, restricted } = await pair(
      db,
      review.requested_id,
      review.replacement_id,
    );
    assert(
      review.snapshot === snapshot,
      "Medicine or price changed. Request a new review.",
    );
    assert(
      v.confirmed === true && (!restricted || ref),
      "Check prescription restrictions and record required prescriber authorization",
    );
  }
  await rows(
    db,
    "UPDATE substitution_approvals SET status=?,decided=?,decision_note=?,prescriber_ref=?,pharmacist_id=? WHERE id=?",
    [v.status, now(), note, ref, user.id, review.id],
  );
  return review.id;
}
export async function checkReview(db, user, line, site) {
  const [r] = await rows(
    db,
    "SELECT * FROM substitution_approvals WHERE id=? FOR UPDATE",
    [integer(line.approval_id, 1)],
  );
  assert(
    r &&
      r.status === "Approved" &&
      r.valid_until > Date.now() &&
      r.salesperson_id === user.id &&
      r.branch_id === site &&
      r.requested_id === line.requested_id &&
      r.replacement_id === line.product_id &&
      r.quantity === line.quantity &&
      !r.sale_id,
    "A current pharmacist approval is required for this substitution",
  );
  await requireRole(db, { id: r.pharmacist_id, role: "Pharmacist" }, [
    "Pharmacist",
  ]);
  const { snapshot, restricted } = await pair(
    db,
    r.requested_id,
    r.replacement_id,
  );
  assert(
    snapshot === r.snapshot && (!restricted || r.prescriber_ref),
    "Approval invalidated by a medicine or price change",
  );
  return r.id;
}
