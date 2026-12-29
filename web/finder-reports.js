import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import { rows } from "./db.js";
import { day, date, assert } from "./service.js";
import {
  inventory,
  branch,
  stockJoins,
  branchSql,
  eligible,
} from "./finder.js";

export async function report(db, q) {
  const id = await branch(db, q.branch_id),
    { from, to, kind } = q;
  date(from);
  date(to);
  assert(from <= to, "Invalid date range");
  const period = [id, from + "T00:00:00", to + "T23:59:59"];
  const groups = new Map();
  function add(key, label, n, record) {
    if (!groups.has(key)) groups.set(key, { label, value: 0, details: [] });
    const group = groups.get(key);
    group.value += Number(n);
    group.details.push(record);
  }
  let unit = "units",
    desc = true;
  if (["searches", "unavailable", "lost"].includes(kind)) {
    const lost = kind === "lost";
    unit = lost ? "units" : "searches";
    const events = await rows(
      db,
      `SELECT e.term,e.created,p.sku,${lost ? "e.quantity" : "1 AS quantity"} FROM ${lost ? "lost_sales" : "medicine_searches"} e LEFT JOIN products p ON p.id=e.product_id WHERE e.branch_id=? AND e.created BETWEEN ? AND ? ${kind === "unavailable" ? "AND e.unavailable=1" : ""}`,
      period,
    );
    for (const ev of events)
      add(ev.term.toLowerCase(), ev.term, ev.quantity, ev);
  } else if (["approved", "savings"].includes(kind)) {
    unit = kind === "approved" ? "approvals" : "PKR";
    const results = await rows(
      db,
      `SELECT a.id,a.decided,p.name requested,t.name replacement,a.quantity,a.requested_price,a.replacement_price,u.username pharmacist,a.sale_id,s.status invoice_status FROM substitution_approvals a JOIN products p ON p.id=a.requested_id JOIN products t ON t.id=a.replacement_id JOIN users u ON u.id=a.pharmacist_id LEFT JOIN sales s ON s.id=a.sale_id WHERE a.branch_id=? AND ${kind === "savings" ? "s.created" : "a.decided"} BETWEEN ? AND ? AND a.status IN ('Approved','Dispensed')`,
      period,
    );
    for (const r of results) {
      if (kind === "savings" && r.invoice_status !== "Posted") continue;
      const n =
        Math.max(0, r.requested_price - r.replacement_price) * r.quantity;
      const label = r.requested + " → " + r.replacement;
      add(label, label, kind === "approved" ? 1 : n, {
        ...r,
        savings_PKR: (n / 100).toFixed(2),
      });
    }
  } else if (kind === "expiry") {
    const list = await rows(
      db,
      `SELECT p.name,p.sku,b.batch,b.expiry,r.rack,r.shelf,b.quantity,${eligible} AS available_before_expiry FROM batches b JOIN products p ON p.id=b.product_id ${stockJoins} WHERE ${branchSql}=? AND b.expiry BETWEEN ? AND ? AND b.quantity>0 ORDER BY b.expiry`,
      [id, from, to],
    );
    for (const r of list) add(r.expiry, r.expiry, r.quantity, r);
  } else {
    assert(
      ["generic", "brand", "duplicate", "slow", "purchase"].includes(kind),
      "Unknown report",
    );
    const list = await inventory(db, day(), true, id);
    const sales = await rows(
      db,
      `SELECT sm.sku,sm.name,sm.brand,sm.formula,sm.composition,b.product_id,s.id invoice,s.created,SUM(l.quantity) quantity,SUM(l.quantity*l.price)/100 gross_PKR FROM sale_lines l JOIN sales s ON s.id=l.sale_id JOIN batches b ON b.id=l.batch_id LEFT JOIN sale_medicines sm ON sm.sale_id=s.id AND sm.product_id=b.product_id LEFT JOIN sale_branches sb ON sb.sale_id=s.id WHERE COALESCE(sb.branch_id,1)=? AND s.created BETWEEN ? AND ? AND s.status='Posted' GROUP BY b.product_id,s.id,s.created,sm.sku,sm.name,sm.brand,sm.formula,sm.composition`,
      period,
    );
    const products = new Map(list.map((p) => [p.id, p])),
      sold = new Map();
    for (const r of sales) {
      const p = products.get(r.product_id);
      if (!p) continue;
      sold.set(p.id, (sold.get(p.id) || 0) + Number(r.quantity));
      if (kind === "brand" || kind === "generic") {
        const { formula, composition, brand, ...detail } = r;
        const generic = kind === "generic",
          name = generic
            ? composition || "Unverified at sale"
            : (brand ?? p.brand) || "Unrecorded";
        add(generic && formula ? formula : name, name, r.quantity, {
          ...detail,
          sku: r.sku ?? p.sku,
          name: r.name ?? p.name,
        });
      }
    }
    if (kind === "duplicate") unit = "medicines";
    if (kind === "slow") desc = false;
    const days = 1 + (Date.parse(to) - Date.parse(from)) / 86400000;
    for (const p of list) {
      const n = sold.get(p.id) || 0,
        qty = Number(p.sellable),
        details = {
          sku: p.sku,
          medicine: p.name,
          brand: p.brand,
          sellable: qty,
          sold: n,
          reorder: p.reorder,
        };
      if (kind === "duplicate" && p.spec?.verified)
        add(p.spec.formula, p.spec.composition, 1, details);
      if (kind === "slow" && qty > 0) add(p.id, p.name, n, details);
      if (kind === "purchase") {
        const target = Math.max(p.reorder, Math.ceil((n * 30) / days));
        if (target > qty)
          add(p.id, p.name, target - qty, { ...details, target });
      }
    }
  }
  const result = [...groups.values()]
    .filter((g) => kind !== "duplicate" || g.value > 1)
    .sort((a, b) =>
      kind === "expiry"
        ? a.label.localeCompare(b.label)
        : (desc ? -1 : 1) * (a.value - b.value),
    );
  if (unit === "PKR")
    for (const r of result) r.value = Number((r.value / 100).toFixed(2));
  return { kind, unit, from, to, branch: id, groups: result };
}
export async function sendReport(res, data, format) {
  if (!format) return res.json(data);
  const title = `Pharmacy · ${data.kind} · Branch ${data.branch} · ${data.from} to ${data.to}`;
  const file = "pharmacy-" + data.kind;
  if (format === "xlsx") {
    const w = new ExcelJS.Workbook(),
      sheet = w.addWorksheet("Summary"),
      details = w.addWorksheet("Details");
    sheet.addRow([title]);
    sheet.addRow(["Group", data.unit]);
    sheet.getColumn(1).width = 80;
    sheet.getColumn(2).width = 24;
    const keys = Object.keys(data.groups[0]?.details[0] || {});
    details.addRow(["Group", ...keys]);
    details.columns.forEach((c) => (c.width = 24));
    for (const g of data.groups) {
      sheet.addRow([g.label, g.value]);
      for (const r of g.details)
        details.addRow([g.label, ...keys.map((k) => r[k])]);
    }
    res.attachment(file + ".xlsx");
    return res.send(Buffer.from(await w.xlsx.writeBuffer()));
  }
  assert(format === "pdf", "Invalid export type");
  const pdf = new PDFDocument({ size: "A4", margin: 36 });
  res.attachment(file + ".pdf");
  pdf.pipe(res);
  const safe = (v) => String(v).replaceAll("→", "->").replace(/[μµ]/g, "u");
  pdf.fontSize(15).fillColor("#20543f").text(title);
  pdf.moveDown();
  if (!data.groups.length) pdf.text("No records");
  for (const g of data.groups) {
    pdf
      .fontSize(12)
      .fillColor("#20543f")
      .text(safe(g.label) + "   " + g.value + " " + data.unit);
    for (const r of g.details)
      pdf
        .fontSize(8)
        .fillColor("#24332b")
        .text(
          safe(
            Object.entries(r)
              .map(([k, v]) => k + " " + (v ?? "-"))
              .join("  |  "),
          ),
        );
    pdf.moveDown();
  }
  pdf.end();
}
