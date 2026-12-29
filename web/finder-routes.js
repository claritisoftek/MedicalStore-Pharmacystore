import { rows, tx } from "./db.js";
import { day, now, text, integer, assert } from "./service.js";
import {
  branch,
  inventory,
  requestReview,
  decide,
  compare,
  specs,
  requireRole,
} from "./finder.js";
import { preview, applyMaster } from "./master.js";
import { report, sendReport } from "./finder-reports.js";
export async function finderState(db, user, site) {
  const [branches, locations, recent, frequent] = await Promise.all([
    rows(db, "SELECT * FROM branches ORDER BY id"),
    rows(
      db,
      "SELECT r.*,w.name warehouse,w.branch_id,b.name branch FROM racks r JOIN warehouses w ON w.id=r.warehouse_id JOIN branches b ON b.id=w.branch_id ORDER BY r.id",
    ),
    rows(
      db,
      "SELECT term FROM medicine_searches WHERE user_id=? AND branch_id=? GROUP BY term ORDER BY MAX(id) DESC LIMIT 8",
      [user.id, site],
    ),
    rows(
      db,
      `SELECT b.product_id,SUM(l.quantity) n FROM sale_lines l JOIN batches b ON l.batch_id=b.id JOIN sales s ON s.id=l.sale_id LEFT JOIN sale_branches sb ON sb.sale_id=s.id WHERE COALESCE(sb.branch_id,1)=? AND s.status='Posted' AND s.created>=DATE_SUB(?,INTERVAL 30 DAY) GROUP BY b.product_id ORDER BY n DESC LIMIT 8`,
      [site, day()],
    ),
  ]);
  return { branches, locations, recent, frequent, site };
}
export function registerFinder(app, svc, business, counter) {
  const db = svc.pool;
  const managerOrPharmacist = (req, res, next) =>
    ["Admin", "Manager", "Pharmacist"].includes(req.user.role)
      ? next()
      : res.sendStatus(403);
  app.get("/api/finder/compare", counter, async (req, res) => {
    const site = await branch(db, req.query.branch_id),
      id = integer(req.query.id, 1),
      q = integer(req.query.quantity, 1);
    res.json(await tx(db, (c) => compare(c, id, site, q)));
  });
  app.get("/api/finder/availability", counter, async (req, res) => {
    const site = await branch(db, req.query.branch_id);
    const ids = String(req.query.ids || "")
      .split(",")
      .map((i) => integer(i, 1));
    assert(ids.length <= 100, "Too many items");
    const products = await inventory(db, day(), false, site, ids);
    res.json(
      products.map(({ id, sellable, price }) => ({ id, sellable, price })),
    );
  });
  app.post("/api/finder/events", counter, async (req, res) => {
    const v = req.body,
      site = await branch(db, v.branch_id),
      term = text(v.term, 160),
      pid = v.product_id ? integer(v.product_id, 1) : null;
    assert(term, "Search text required");
    const product =
      pid && (await rows(db, "SELECT id FROM products WHERE id=?", [pid]))[0];
    const args = [now(), site, req.user.id, product?.id ?? null, term];
    if (v.lost)
      await rows(
        db,
        "INSERT INTO lost_sales(created,branch_id,user_id,product_id,term,quantity) VALUES(?,?,?,?,?,?)",
        [...args, integer(v.quantity, 1)],
      );
    else
      await rows(
        db,
        "INSERT INTO medicine_searches(created,branch_id,user_id,product_id,term,unavailable) VALUES(?,?,?,?,?,?)",
        [...args, v.unavailable ? 1 : 0],
      );
    res.json({ ok: true });
  });
  app.get("/api/finder/reviews", counter, async (req, res) => {
    const site = await branch(db, req.query.branch_id);
    const pharmacist = req.user.role === "Pharmacist";
    const list = await rows(
      db,
      `SELECT a.*,u.username salesperson,p.name requested,t.name replacement,p.prescription original_rx,t.prescription replacement_rx FROM substitution_approvals a JOIN products p ON p.id=a.requested_id JOIN products t ON t.id=a.replacement_id JOIN users u ON u.id=a.salesperson_id WHERE a.branch_id=? AND a.valid_until>? AND a.status IN ('Approved','Rejected','Pending','Invalidated') ${pharmacist ? "" : "AND a.salesperson_id=?"} ORDER BY a.status='Pending' DESC,a.id DESC LIMIT 100`,
      pharmacist ? [site, Date.now()] : [site, Date.now(), req.user.id],
    );
    if (list.length) {
      const ids = [
        ...new Set(list.flatMap((r) => [r.requested_id, r.replacement_id])),
      ];
      const products = new Map(
        (await inventory(db, day(), false, site, ids)).map((p) => [p.id, p]),
      );
      for (const r of list) {
        r.original = products.get(r.requested_id);
        r.alternative = products.get(r.replacement_id);
        delete r.snapshot;
      }
    }
    res.json(list);
  });
  app.post("/api/finder/reviews", counter, async (req, res) => {
    const id = await svc.write(req.user, async (c) => {
      const id = await requestReview(c, req.user, req.body);
      await svc.audit(c, req.user, "Substitution requested", id);
      return id;
    });
    res.json({ id });
  });
  app.post("/api/finder/decide", counter, async (req, res) => {
    if (req.user.role !== "Pharmacist")
      return res.status(403).json({ error: "Pharmacist access required" });
    await svc.write(req.user, async (c) => {
      const id = await decide(c, req.user, req.body);
      await svc.audit(c, req.user, "Substitution " + req.body.status, id);
    });
    res.json({ ok: true });
  });
  app.post("/api/finder/locations", business, async (req, res) => {
    const v = req.body,
      values = [
        text(v.branch, 160),
        text(v.warehouse, 160),
        text(v.rack, 80),
        text(v.shelf, 80),
      ];
    assert(values.every(Boolean), "Complete all location fields");
    await svc.write(req.user, async (c) => {
      await requireRole(c, req.user, ["Admin", "Manager"]);
      const id = (
        await rows(
          c,
          "INSERT INTO branches(name) VALUES(?) ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)",
          [values[0]],
        )
      ).insertId;
      const wh = (
        await rows(
          c,
          "INSERT INTO warehouses(branch_id,name) VALUES(?,?) ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)",
          [id, values[1]],
        )
      ).insertId;
      await rows(
        c,
        "INSERT INTO racks(warehouse_id,rack,shelf) VALUES(?,?,?)",
        [wh, ...values.slice(2)],
      );
      await svc.audit(c, req.user, "New rack", values.join(" / "));
    });
    res.json({ ok: true });
  });
  app.post("/api/finder/controls", business, async (req, res) => {
    const v = req.body,
      bid = integer(v.batch_id, 1),
      rid = integer(v.rack_id, 1),
      reserved = integer(v.reserved),
      damaged = integer(v.damaged);
    assert(
      ["Available", "Quarantine", "Recall"].includes(v.disposition) &&
        text(v.note),
      "Select status and give a reason",
    );
    await svc.write(req.user, async (c) => {
      await requireRole(c, req.user, ["Admin", "Manager"]);
      const [b] = await rows(
        c,
        "SELECT b.quantity,bc.* FROM batches b LEFT JOIN batch_controls bc ON b.id=bc.batch_id WHERE b.id=? FOR UPDATE",
        [bid],
      );
      assert(
        b &&
          (b.revision || 0) === integer(v.revision) &&
          b.quantity === integer(v.expected_quantity),
        "Batch changed. Refresh and reopen Batches.",
      );
      assert(
        reserved + damaged <= b.quantity,
        "Held units exceed on-hand stock",
      );
      assert(
        (await rows(c, "SELECT id FROM racks WHERE id=?", [rid])).length,
        "Unknown rack",
      );
      await rows(
        c,
        `INSERT INTO batch_controls VALUES(?,?,?,?,?,1) ON DUPLICATE KEY UPDATE rack_id=VALUES(rack_id),reserved=VALUES(reserved),damaged=VALUES(damaged),disposition=VALUES(disposition),revision=revision+1`,
        [bid, rid, reserved, damaged, v.disposition],
      );
      await svc.audit(
        c,
        req.user,
        "Batch controls",
        JSON.stringify({
          batch: bid,
          previous: b,
          rack: rid,
          reserved,
          damaged,
          status: v.disposition,
          note: v.note,
        }),
      );
    });
    res.json({ ok: true });
  });
  app.post(
    "/api/finder/master/preview",
    managerOrPharmacist,
    async (req, res) => res.json(await preview(db, req.body)),
  );
  app.post(
    "/api/finder/master/apply",
    managerOrPharmacist,
    async (req, res) => {
      const count = await svc.write(req.user, async (c) => {
        const n = await applyMaster(c, req.user, req.body);
        await svc.audit(c, req.user, "Medicine data import", n);
        return n;
      });
      res.json({ count });
    },
  );
  app.post("/api/finder/verify", counter, async (req, res) => {
    if (req.user.role !== "Pharmacist")
      return res.status(403).json({ error: "Pharmacist access required" });
    await svc.write(req.user, async (c) => {
      await requireRole(c, req.user, ["Pharmacist"]);
      const id = integer(req.body.id, 1),
        spec = (await specs(c, [id])).get(id);
      assert(
        spec &&
          spec.verification_id === req.body.verification_id &&
          req.body.confirmed === true,
        "Review the latest specification and its evidence",
      );
      const source = text(req.body.source_ref);
      assert(source, "Source reference required");
      await rows(
        c,
        "INSERT INTO medicine_verifications(product_id,user_id,created,source_ref,verified,formula) VALUES(?,?,?,?,1,?)",
        [id, req.user.id, now(), source, spec.formula],
      );
      await svc.audit(c, req.user, "Medicine verified", id);
    });
    res.json({ ok: true });
  });
  app.get("/api/finder/report", business, async (req, res) =>
    sendReport(res, await report(db, req.query), req.query.format),
  );
}
