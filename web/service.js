import { finderTables, defaultLocation } from "./finder-schema.js";
import {
  branch,
  inventory,
  requireRole,
  checkReview,
  specs,
  eligible,
  stockJoins,
  branchSql,
} from "./finder.js";
import {
  randomBytes,
  pbkdf2Sync,
  timingSafeEqual,
  createHash,
} from "node:crypto";
import { rows, tx } from "./db.js";
import ExcelJS from "exceljs";
import { compatibleWorkbook } from "./workbook.js";
import sharp from "sharp";
export const day = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
export const now = () =>
  `${day()}T${new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Karachi", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(new Date())}`;
export function assert(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { status: 400 });
}
export function text(v, max = 250) {
  assert(typeof v === "string" && v.trim().length <= max, "Invalid text");
  return v.trim();
}
export function integer(v, min = 0) {
  assert(
    /^\d+$/.test(String(v)) &&
      Number.isSafeInteger(Number(v)) &&
      Number(v) >= min &&
      Number(v) <= 100000000,
    "Enter a valid whole quantity",
  );
  return Number(v);
}
export function money(v) {
  assert(
    /^\d+(\.\d{1,2})?$/.test(String(v)),
    "Use a positive amount with up to two decimal places",
  );
  const [a, b = ""] = String(v).split(".");
  const n = Number(a) * 100 + Number(b.padEnd(2, "0"));
  assert(Number.isSafeInteger(n) && n <= 1e11, "Amount out of range");
  return n;
}
export function date(v) {
  assert(
    /^\d{4}-\d\d-\d\d$/.test(String(v)) &&
      !Number.isNaN(Date.parse(v)) &&
      new Date(v).toISOString().slice(0, 10) === v,
    "Invalid date",
  );
  return v;
}
export function passwordHash(value) {
  assert(
    typeof value === "string" && value.length >= 10 && value.length <= 200,
    "Password must contain 10–200 characters",
  );
  const salt = randomBytes(16).toString("hex");
  return (
    salt +
    ":" +
    pbkdf2Sync(value, Buffer.from(salt, "hex"), 600000, 32, "sha256").toString(
      "hex",
    )
  );
}
export function verify(value, encoded) {
  try {
    if (typeof value !== "string" || value.length > 200) return false;
    const [salt, hash] = encoded.split(":");
    const a = pbkdf2Sync(value, Buffer.from(salt, "hex"), 600000, 32, "sha256"),
      b = Buffer.from(hash, "hex");
    return a.length === b.length && timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
export const digest = (s) => createHash("sha256").update(s).digest("hex");
export const tables = [
  "users",
  "settings",
  "products",
  "parties",
  "purchases",
  "batches",
  "sales",
  "sale_lines",
  "payments",
  "expenses",
  "audit",
  "imports",
  "stock_adjustments",
  "operation_requests",
  ...finderTables,
];
const operationTables = {
  purchase: "purchases",
  payment: "payments",
  expense: "expenses",
  adjustment: "stock_adjustments",
};
function fingerprint(body) {
  return digest(
    JSON.stringify(body, (_, value) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, value[key]]),
          )
        : value,
    ),
  );
}
function validateMovement(reason, delta, expiry, created) {
  assert(
    ["Damage", "Expiry", "Recount"].includes(reason),
    "Choose a stock adjustment reason",
  );
  assert(
    Number.isSafeInteger(delta) && delta !== 0 && Math.abs(delta) <= 100000000,
    "Enter a non-zero whole stock change",
  );
  assert(
    reason === "Recount" || delta < 0,
    "Damage and expiry can only remove stock",
  );
  assert(
    reason !== "Expiry" || expiry < created.slice(0, 10),
    "This batch has not expired",
  );
}
function validateStock(data) {
  const posted = new Set(
    data.sales.filter((s) => s.status === "Posted").map((s) => s.id),
  );
  const quantities = new Map(
    data.batches.map((b) => [b.id, b.original_quantity]),
  );
  const expiry = new Map(data.batches.map((b) => [b.id, b.expiry]));
  for (const line of data.sale_lines) {
    if (posted.has(line.sale_id))
      quantities.set(
        line.batch_id,
        quantities.get(line.batch_id) - line.quantity,
      );
  }
  for (const a of data.stock_adjustments) {
    assert(
      typeof a.created === "string" && a.operator_name && text(a.note, 500),
      "Invalid stock adjustment",
    );
    date(a.created.slice(0, 10));
    validateMovement(a.reason, a.delta, expiry.get(a.batch_id), a.created);
    quantities.set(a.batch_id, quantities.get(a.batch_id) + a.delta);
  }
  for (const b of data.batches)
    assert(
      Number.isSafeInteger(b.quantity) &&
        b.quantity >= 0 &&
        b.quantity === quantities.get(b.id),
      "Batch quantity does not match stock movements",
    );
  const ids = new Map(
    Object.entries(operationTables).map(([key, table]) => [
      key,
      new Set(data[table].map((row) => row.id)),
    ]),
  );
  for (const r of data.operation_requests)
    assert(
      ids.get(r.operation)?.has(r.result_id) &&
        /^[a-zA-Z0-9-]{16,90}$/.test(r.request_key) &&
        /^[a-f0-9]{64}$/.test(r.fingerprint),
      "Invalid operation receipt in backup",
    );
}
export function prescription(value) {
  if (value === 1 || /^(yes|true|1)$/i.test(String(value))) return 1;
  if (value === 0 || /^(no|false|0)$/i.test(String(value))) return 0;
  assert(false, "Select prescription required: Yes or No");
}
// Read under the history snapshot or the writer lock. Exclude voided sales.
async function batchBalances(c, id, byProduct) {
  const list = await rows(
    c,
    `SELECT b.*,bc.rack_id,bc.reserved,bc.damaged,bc.disposition,bc.revision,COALESCE(w.branch_id,1) AS branch_id,
    COALESCE((SELECT SUM(l.quantity) FROM sale_lines l JOIN sales s ON s.id=l.sale_id
      WHERE l.batch_id=b.id AND s.status='Posted'),0) sold,
    COALESCE((SELECT SUM(a.delta) FROM stock_adjustments a WHERE a.batch_id=b.id),0) adjusted
    FROM batches b ${stockJoins} WHERE ${byProduct ? "b.product_id" : "b.id"}=? ORDER BY b.expiry,b.id`,
    [id],
  );
  for (const b of list) {
    b.sold = Number(b.sold);
    b.adjusted = Number(b.adjusted);
    b.expected = b.original_quantity - b.sold + b.adjusted;
  }
  return list;
}
async function insertGroup(c, statement, values) {
  const placeholders = "(" + values[0].map(() => "?").join(",") + ")";
  await rows(
    c,
    statement + " VALUES " + values.map(() => placeholders).join(","),
    values.flat(),
  );
}
export class Service {
  constructor(pool) {
    this.pool = pool;
  }
  async write(user, fn) {
    return tx(this.pool, async (c) => {
      await rows(c, "SELECT id FROM web_lock WHERE id=1 FOR UPDATE");
      return fn(c);
    });
  }
  async audit(c, user, action, detail = "") {
    await rows(
      c,
      "INSERT INTO audit(created,user_id,action,detail) VALUES(?,?,?,?)",
      [now(), user?.id || null, action, String(detail)],
    );
  }
  async setup(username, password) {
    const name = text(username, 100);
    assert(name, "Username required");
    const hash = passwordHash(password);
    return this.write(null, async (c) => {
      assert(
        !(await rows(c, "SELECT id FROM users LIMIT 1")).length,
        "Already configured",
      );
      await rows(
        c,
        "INSERT INTO users(username,password,role) VALUES(?,?,'Admin')",
        [name, hash],
      );
      await this.audit(c, null, "Initial setup", name);
    });
  }
  async login(username, password) {
    const [user] = await rows(
      this.pool,
      "SELECT * FROM users WHERE username=? AND active=1",
      [text(username, 100)],
    );
    assert(
      user && verify(password, user.password),
      "Incorrect username or password",
    );
    const token = randomBytes(32).toString("hex"),
      csrf = randomBytes(32).toString("hex");
    await rows(this.pool, "DELETE FROM web_sessions WHERE expires<?", [
      Date.now(),
    ]);
    await rows(this.pool, "INSERT INTO web_sessions VALUES(?,?,?,?)", [
      digest(token),
      user.id,
      csrf,
      Date.now() + 8 * 60 * 60 * 1000,
    ]);
    await this.audit(this.pool, user, "Login");
    return {
      token,
      csrf,
      user: { id: user.id, username: user.username, role: user.role },
    };
  }
  async inventory(today = day(), details = false, site = 1) {
    return inventory(this.pool, today, details, site);
  }
  async batchHistory(productId) {
    const id = integer(productId, 1);
    return tx(this.pool, async (c) => {
      const batches = await batchBalances(c, id, true);
      const adjustments = await rows(
        c,
        `SELECT a.*,b.batch FROM stock_adjustments a
        JOIN batches b ON b.id=a.batch_id WHERE b.product_id=? ORDER BY a.id DESC`,
        [id],
      );
      return { batches, adjustments };
    });
  }
  // Check the request key under the same write lock as the ledger entry.
  async recordOnce(user, operation, body, apply) {
    const key = body.request_key;
    assert(
      typeof key === "string" && /^[a-zA-Z0-9-]{16,90}$/.test(key),
      "A unique request key is required",
    );
    const hash = fingerprint(body);
    return this.write(user, async (c) => {
      const [saved] = await rows(
        c,
        "SELECT * FROM operation_requests WHERE request_key=?",
        [key],
      );
      if (saved) {
        assert(
          saved.operation === operation &&
            saved.user_id === user.id &&
            saved.fingerprint === hash,
          "Request key already used for a different transaction",
        );
        return saved.result_id;
      }
      const id = await apply(c);
      await rows(
        c,
        "INSERT INTO operation_requests(request_key,operation,user_id,fingerprint,result_id) VALUES(?,?,?,?,?)",
        [key, operation, user.id, hash, id],
      );
      return id;
    });
  }
  async adjust(user, v) {
    return this.recordOnce(user, "adjustment", v, async (c) => {
      const id = integer(v.batch_id, 1),
        expected = integer(v.expected_quantity);
      const [batch] = await batchBalances(c, id, false);
      assert(batch, "Unknown batch");
      assert(
        batch.quantity === batch.expected,
        "Stock does not match recorded movements. Review this batch before adjusting.",
      );
      assert(
        batch.quantity === expected,
        "Stock changed. Reopen Batches and check the count.",
      );
      const created = now(),
        note = text(v.note, 500);
      assert(note, "Enter a reason for this adjustment");
      validateMovement(v.reason, v.delta, batch.expiry, created);
      const quantity = batch.quantity + v.delta;
      assert(
        quantity >= Number(batch.reserved || 0) + Number(batch.damaged || 0) &&
          quantity <= 100000000,
        "Resulting batch quantity is outside the allowed range",
      );
      const result = await rows(
        c,
        `INSERT INTO stock_adjustments(created,batch_id,user_id,operator_name,reason,note,delta)
        VALUES(?,?,?,?,?,?,?)`,
        [created, id, user.id, user.username, v.reason, note, v.delta],
      );
      await rows(c, "UPDATE batches SET quantity=? WHERE id=?", [quantity, id]);
      await this.audit(
        c,
        user,
        "Stock adjustment",
        `#${result.insertId} · Batch #${id} · ${v.reason} · ${batch.quantity} → ${quantity}`,
      );
      return result.insertId;
    });
  }
  async product(user, v, c = null) {
    const run = async (db) => {
      const a = [
        text(v.sku, 100),
        text(v.name),
        text(v.barcode || "", 100) || null,
        text(v.category || "", 100),
        money(v.price),
        integer(v.reorder ?? 5),
        text(v.brand || ""),
        prescription(v.prescription),
        text(v.variant || ""),
      ];
      assert(
        a[0] && a[1] && a[6],
        "SKU, name and brand/manufacturer are required",
      );
      let id = v.id ? integer(v.id, 1) : null;
      if (id) {
        assert(
          (await rows(db, "SELECT id FROM products WHERE id=?", [id])).length,
          "Unknown medicine",
        );
        await rows(
          db,
          "UPDATE products SET sku=?,name=?,barcode=?,category=?,price=?,reorder=?,brand=?,prescription=?,variant=? WHERE id=?",
          [...a, id],
        );
      } else
        id = (
          await rows(
            db,
            "INSERT INTO products(sku,name,barcode,category,price,reorder,brand,prescription,variant) VALUES(?,?,?,?,?,?,?,?,?)",
            a,
          )
        ).insertId;
      await rows(
        db,
        "INSERT INTO medicine_prices(product_id,price,created) VALUES(?,?,?)",
        [id, a[4], now()],
      );
      if (v.id) {
        await rows(
          db,
          `INSERT INTO medicine_verifications(product_id,user_id,created,source_ref,verified,formula)
          SELECT product_id,?,?,source_ref,0,formula FROM medicine_verifications WHERE product_id=? ORDER BY id DESC LIMIT 1`,
          [user.id, now(), id],
        );
        await rows(
          db,
          "UPDATE substitution_approvals SET status='Invalidated' WHERE (requested_id=? OR replacement_id=?) AND status IN ('Pending','Approved')",
          [id, id],
        );
      }
      await this.audit(db, user, "Save product", id);
      return id;
    };
    return c ? run(c) : this.write(user, run);
  }
  async party(user, v) {
    assert(["Customer", "Supplier"].includes(v.kind), "Invalid party type");
    assert(
      ["Admin", "Manager"].includes(user.role) ||
        (user.role === "Cashier" && v.kind === "Customer"),
      "Admin access required",
    );
    const name = text(v.name);
    assert(name, "Name required");
    return this.write(user, async (c) => {
      const r = await rows(
        c,
        "INSERT INTO parties(kind,name,phone,address) VALUES(?,?,?,?)",
        [v.kind, name, text(v.phone || "", 100), text(v.address || "", 1000)],
      );
      await this.audit(c, user, "Create " + v.kind, r.insertId);
      return r.insertId;
    });
  }
  async updateParty(user, id, v) {
    return this.write(user, async (c) => {
      const [p] = await rows(c, "SELECT * FROM parties WHERE id=?", [
        integer(id, 1),
      ]);
      assert(p, "Unknown customer or supplier");
      assert(
        ["Admin", "Manager"].includes(user.role) ||
          (user.role === "Cashier" &&
            p.kind === "Customer" &&
            v.active === undefined),
        "Permission denied",
      );
      if (v.active !== undefined) {
        assert(v.active === 0 || v.active === 1, "Invalid archive status");
        await rows(c, "UPDATE parties SET active=? WHERE id=?", [
          v.active,
          p.id,
        ]);
        await this.audit(
          c,
          user,
          v.active ? "Restore party" : "Archive party",
          `${p.kind} #${p.id} ${p.name}`,
        );
      } else {
        const name = text(v.name);
        assert(name, "Name required");
        await rows(
          c,
          "UPDATE parties SET name=?,phone=?,address=? WHERE id=?",
          [name, text(v.phone || "", 100), text(v.address || "", 1000), p.id],
        );
        await this.audit(c, user, "Edit party", `${p.kind} #${p.id} ${name}`);
      }
    });
  }
  async updateUser(user, id, v) {
    return this.write(user, async (c) => {
      const [target] = await rows(c, "SELECT * FROM users WHERE id=?", [
        integer(id, 1),
      ]);
      assert(target, "Unknown account");
      assert(
        ["Admin", "IT"].includes(user.role),
        "Account management access required",
      );
      assert(
        ["Admin", "Cashier", "Manager", "IT", "Pharmacist"].includes(v.role),
        "Invalid role",
      );
      assert(v.active === 0 || v.active === 1, "Invalid active status");
      assert(
        user.role === "Admin" ||
          (!["Admin", "Pharmacist"].includes(target.role) &&
            !["Admin", "Pharmacist"].includes(v.role)),
        "Only Admin can manage Admin access",
      );
      const name = text(v.username, 100);
      assert(name, "Username required");
      if (
        target.role === "Admin" &&
        target.active &&
        (v.role !== "Admin" || !v.active)
      ) {
        const admins = await rows(
          c,
          "SELECT id FROM users WHERE role='Admin' AND active=1",
        );
        assert(
          admins.length > 1,
          "The last active Admin cannot be deactivated or demoted",
        );
      }
      await rows(c, "UPDATE users SET username=?,role=?,active=? WHERE id=?", [
        name,
        v.role,
        v.active,
        target.id,
      ]);
      await rows(c, "DELETE FROM web_sessions WHERE user_id=?", [target.id]);
      await this.audit(
        c,
        user,
        "Update account",
        `${target.username} (#${target.id}): ${target.role}/${target.active} to ${name} ${v.role}/${v.active}; sessions revoked`,
      );
    });
  }
  async checkParty(c, id, kind) {
    assert(
      (
        await rows(
          c,
          "SELECT id FROM parties WHERE id=? AND kind=? AND active=1",
          [integer(id, 1), kind],
        )
      ).length,
      kind + " required",
    );
  }
  async purchase(user, v) {
    return this.recordOnce(user, "purchase", v, async (c) => {
      await this.checkParty(c, v.supplier_id, "Supplier");
      const reference = text(v.reference);
      assert(
        reference &&
          Array.isArray(v.lines) &&
          v.lines.length &&
          v.lines.length <= 500,
        "Reference and 1–500 items required",
      );
      const lines = [];
      let total = 0;
      for (const line of v.lines) {
        const pid = integer(line.product_id, 1),
          quantity = integer(line.quantity, 1),
          cost = money(line.cost),
          expiry = date(line.expiry),
          batch = text(line.batch, 100);
        assert(batch && expiry >= day(), "Batch and unexpired date required");
        assert(
          (
            await rows(c, "SELECT id FROM products WHERE id=? AND active=1", [
              pid,
            ])
          ).length,
          "Unknown medicine",
        );
        total += quantity * cost;
        assert(
          Number.isSafeInteger(total) && total <= 1e13,
          "Bill total too large",
        );
        const rack = integer(line.rack_id ?? 1, 1);
        const [location] = await rows(c, "SELECT id FROM racks WHERE id=?", [
          rack,
        ]);
        assert(location, "Unknown receiving location");
        lines.push([rack, pid, batch, expiry, quantity, cost, quantity]);
      }
      const paid = money(v.paid);
      assert(paid <= total, "Paid exceeds bill");
      const id = (
        await rows(
          c,
          "INSERT INTO purchases(created,supplier_id,reference,total,paid) VALUES(?,?,?,?,?)",
          [now(), v.supplier_id, reference, total, paid],
        )
      ).insertId;
      for (const [rack, ...l] of lines) {
        const batch = await rows(
          c,
          "INSERT INTO batches(purchase_id,product_id,batch,expiry,quantity,cost,original_quantity) VALUES(?,?,?,?,?,?,?)",
          [id, ...l],
        );
        await rows(
          c,
          "INSERT INTO batch_controls VALUES(?,?,0,0,'Available',1)",
          [batch.insertId, rack],
        );
      }
      await this.audit(c, user, "Purchase", id);
      return id;
    });
  }
  async sell(user, v) {
    assert(
      typeof v.request_key === "string" &&
        /^[a-zA-Z0-9-]{16,90}$/.test(v.request_key),
      "Checkout request key required",
    );
    return this.write(user, async (c) => {
      const existing = await rows(
        c,
        "SELECT sale_id,user_id FROM web_requests WHERE request_key=?",
        [v.request_key],
      );
      if (existing.length) {
        assert(existing[0].user_id === user.id, "Invalid request key");
        return existing[0].sale_id;
      }
      await requireRole(c, user, ["Admin", "Manager", "Cashier", "Pharmacist"]);
      const site = await branch(c, v.branch_id);
      const approvals = [];
      const customer = v.customer_id ? integer(v.customer_id, 1) : null;
      if (customer) await this.checkParty(c, customer, "Customer");
      assert(
        Array.isArray(v.lines) && v.lines.length && v.lines.length <= 500,
        "Cart must contain 1–500 items",
      );
      const wanted = new Map();
      for (const l of v.lines) {
        const p = integer(l.product_id, 1);
        if (l.approval_id != null || l.requested_id != null || l.substitution) {
          assert(
            v.lines.filter((x) => Number(x.product_id) === p).length === 1 &&
              !v.lines.some((x) => Number(x.product_id) === l.requested_id) &&
              v.lines.filter((x) => x.requested_id === l.requested_id)
                .length === 1,
            "Keep approved substitutions on a separate line",
          );
          approvals.push(await checkReview(c, user, l, site));
        }
        wanted.set(p, (wanted.get(p) || 0) + integer(l.quantity, 1));
      }
      let subtotal = 0;
      const allocations = [],
        saleProducts = [];
      const master = await specs(c, [...wanted.keys()]);
      for (const [pid, q] of [...wanted].sort((a, b) => a[0] - b[0])) {
        const [p] = await rows(
          c,
          "SELECT * FROM products WHERE id=? AND active=1",
          [pid],
        );
        assert(p, "Unknown medicine");
        const spec = master.get(pid);
        saleProducts.push([
          pid,
          p.sku,
          p.name,
          p.brand,
          spec?.verified ? spec.formula : null,
          spec?.verified ? spec.composition : null,
        ]);
        for (const line of v.lines.filter(
          (l) => Number(l.product_id) === pid,
        )) {
          if (line.expected_price !== undefined)
            assert(
              line.expected_price === p.price,
              "Price changed. Refresh the cart.",
            );
        }
        let left = q;
        for (const b of await rows(
          c,
          `SELECT b.id,b.cost,${eligible} quantity FROM batches b ${stockJoins} WHERE b.product_id=? AND b.expiry>=? AND ${eligible}>0 AND ${branchSql}=? ORDER BY b.expiry,b.id FOR UPDATE`,
          [pid, day(), site],
        )) {
          const take = Math.min(left, b.quantity);
          allocations.push([b.id, take, p.price, b.cost]);
          left -= take;
          if (!left) break;
        }
        assert(!left, "Insufficient unexpired stock: " + p.name);
        subtotal += q * p.price;
      }
      assert(
        Number.isSafeInteger(subtotal) && subtotal <= 1e13,
        "Sale total too large",
      );
      if (v.expected_subtotal !== undefined)
        assert(
          v.expected_subtotal === subtotal,
          "Catalogue prices changed. Refresh records and review this cart before retrying.",
        );
      const discount = money(v.discount),
        tender = money(v.tender);
      assert(discount <= subtotal, "Discount exceeds subtotal");
      const total = subtotal - discount,
        paid = Math.min(tender, total);
      assert(
        customer || paid === total,
        "Enter cash received for this walk-in sale, or select a customer to record a credit balance",
      );
      const id = (
        await rows(
          c,
          "INSERT INTO sales(created,user_id,customer_id,subtotal,discount,total,paid) VALUES(?,?,?,?,?,?,?)",
          [now(), user.id, customer, subtotal, discount, total, paid],
        )
      ).insertId;
      await rows(c, "INSERT INTO sale_branches VALUES(?,?)", [id, site]);
      for (const fields of saleProducts)
        await rows(c, "INSERT INTO sale_medicines VALUES(?,?,?,?,?,?,?)", [
          id,
          ...fields,
        ]);
      for (const approval of approvals)
        await rows(
          c,
          "UPDATE substitution_approvals SET status='Dispensed',sale_id=? WHERE id=?",
          [id, approval],
        );
      for (const [batch, q, price, cost] of allocations) {
        await rows(c, "UPDATE batches SET quantity=quantity-? WHERE id=?", [
          q,
          batch,
        ]);
        await rows(
          c,
          "INSERT INTO sale_lines(sale_id,batch_id,quantity,price,cost) VALUES(?,?,?,?,?)",
          [id, batch, q, price, cost],
        );
      }
      await rows(c, "INSERT INTO web_requests VALUES(?,?,?)", [
        v.request_key,
        id,
        user.id,
      ]);
      await this.audit(c, user, "Sale", id);
      return id;
    });
  }
  async balance(c, id) {
    const [p] = await rows(c, "SELECT kind FROM parties WHERE id=?", [id]);
    assert(p, "Unknown party");
    const customer = p.kind === "Customer";
    const [r] = await rows(
      c,
      `SELECT COALESCE(SUM(total-paid),0) owed FROM ${customer ? "sales" : "purchases"} WHERE ${customer ? "customer_id" : "supplier_id"}=? ${customer ? "AND status='Posted'" : ""}`,
      [id],
    );
    const [paid] = await rows(
      c,
      "SELECT COALESCE(SUM(amount),0) paid FROM payments WHERE party_id=?",
      [id],
    );
    return Number(r.owed) - Number(paid.paid);
  }
  async parties() {
    // Aggregate each ledger before joining so multiple payments never multiply invoices.
    const list = await rows(
      this.pool,
      `SELECT p.*,
        (CASE WHEN p.kind='Customer' THEN COALESCE(s.owed,0)
              ELSE COALESCE(v.owed,0) END) - COALESCE(m.paid,0) AS balance
       FROM parties p
       LEFT JOIN (
         SELECT customer_id, SUM(total-paid) AS owed FROM sales
         WHERE status='Posted' AND customer_id IS NOT NULL GROUP BY customer_id
       ) s ON s.customer_id=p.id
       LEFT JOIN (
         SELECT supplier_id, SUM(total-paid) AS owed FROM purchases GROUP BY supplier_id
       ) v ON v.supplier_id=p.id
       LEFT JOIN (
         SELECT party_id, SUM(amount) AS paid FROM payments GROUP BY party_id
       ) m ON m.party_id=p.id
       ORDER BY p.name, p.id`,
    );
    for (const party of list) party.balance = Number(party.balance);
    return list;
  }
  async payment(user, v) {
    return this.recordOnce(user, "payment", v, async (c) => {
      const id = integer(v.party_id, 1),
        amount = money(v.amount);
      assert(
        amount > 0 && amount <= (await this.balance(c, id)),
        "Payment must be positive and no more than the balance",
      );
      const result = await rows(
        c,
        "INSERT INTO payments(created,party_id,amount,note) VALUES(?,?,?,?)",
        [now(), id, amount, text(v.note || "", 1000)],
      );
      await this.audit(c, user, "Payment", id);
      return result.insertId;
    });
  }
  async expense(user, v) {
    const amount = money(v.amount),
      category = text(v.category, 100);
    assert(amount > 0 && category, "Category and positive amount required");
    return this.recordOnce(user, "expense", v, async (c) => {
      const result = await rows(
        c,
        "INSERT INTO expenses(created,category,note,amount) VALUES(?,?,?,?)",
        [now(), category, text(v.note || "", 1000), amount],
      );
      await this.audit(c, user, "Expense", category);
      return result.insertId;
    });
  }
  async void(user, id) {
    return this.write(user, async (c) => {
      const [sale] = await rows(c, "SELECT * FROM sales WHERE id=?", [
        integer(id, 1),
      ]);
      assert(
        sale && sale.status === "Posted" && sale.created.slice(0, 10) === day(),
        "Only posted same-day sales can be cancelled",
      );
      if (sale.customer_id)
        assert(
          (await this.balance(c, sale.customer_id)) >= sale.total - sale.paid,
          "Later payments prevent cancellation",
        );
      for (const l of await rows(
        c,
        "SELECT * FROM sale_lines WHERE sale_id=?",
        [id],
      ))
        await rows(c, "UPDATE batches SET quantity=quantity+? WHERE id=?", [
          l.quantity,
          l.batch_id,
        ]);
      await rows(c, "UPDATE sales SET status='Void' WHERE id=?", [id]);
      await this.audit(c, user, "Void sale", id);
    });
  }
  async report(from, to) {
    date(from);
    date(to);
    assert(from <= to, "Invalid date range");
    const range = [from + "T00:00:00", to + "T23:59:59"];
    return tx(this.pool, async (db) => {
      const [s] = await rows(
        db,
        "SELECT COALESCE(SUM(total),0) revenue,COALESCE(SUM(paid),0) sale_cash FROM sales WHERE status='Posted' AND created BETWEEN ? AND ?",
        range,
      );
      const [c] = await rows(
        db,
        "SELECT COALESCE(SUM(l.quantity*l.cost),0) cogs FROM sale_lines l JOIN sales s ON s.id=l.sale_id WHERE s.status='Posted' AND s.created BETWEEN ? AND ?",
        range,
      );
      const [e] = await rows(
        db,
        "SELECT COALESCE(SUM(amount),0) expenses FROM expenses WHERE created BETWEEN ? AND ?",
        range,
      );
      const [p] = await rows(
        db,
        "SELECT COALESCE(SUM(paid),0) purchase_cash FROM purchases WHERE created BETWEEN ? AND ?",
        range,
      );
      const [pay] = await rows(
        db,
        "SELECT COALESCE(SUM(CASE WHEN p.kind='Customer' THEN m.amount ELSE -m.amount END),0) cash FROM payments m JOIN parties p ON p.id=m.party_id WHERE m.created BETWEEN ? AND ?",
        range,
      );
      return {
        from,
        to,
        revenue: Number(s.revenue),
        cogs: Number(c.cogs),
        expenses: Number(e.expenses),
        profit: Number(s.revenue) - Number(c.cogs) - Number(e.expenses),
        cash:
          Number(s.sale_cash) -
          Number(p.purchase_cash) +
          Number(pay.cash) -
          Number(e.expenses),
      };
    });
  }
  async profile(user, v) {
    const allowed = ["name", "tagline", "address", "phone", "email", "footer"];
    let logo;
    if (v.logo !== undefined) {
      assert(typeof v.logo === "string", "Invalid logo");
      if (v.logo === "") logo = "";
      else {
        assert(
          /^data:image\/(png|jpeg);base64,/.test(v.logo) && v.logo.length < 7e6,
          "Use PNG/JPEG smaller than 5 MB",
        );
        const input = Buffer.from(v.logo.split(",")[1], "base64");
        assert(input.length <= 5 * 1024 * 1024, "Logo exceeds 5 MB");
        const metadata = await sharp(input, {
          limitInputPixels: 12000000,
        }).metadata();
        assert(
          ["png", "jpeg"].includes(metadata.format),
          "Only actual PNG or JPEG files are supported",
        );
        const out = await sharp(input, { limitInputPixels: 12000000 })
          .rotate()
          .resize(512, 512, { fit: "inside", withoutEnlargement: true })
          .png()
          .toBuffer();
        logo = "data:image/png;base64," + out.toString("base64");
      }
    }
    return this.write(user, async (c) => {
      for (const key of allowed)
        if (v[key] !== undefined)
          await rows(
            c,
            "INSERT INTO settings(`key`,value) VALUES(?,?) ON DUPLICATE KEY UPDATE value=VALUES(value)",
            [key, text(v[key], 1000)],
          );
      if (logo !== undefined)
        await rows(
          c,
          "INSERT INTO settings(`key`,value) VALUES('logo',?) ON DUPLICATE KEY UPDATE value=VALUES(value)",
          [logo],
        );
      await this.audit(c, user, "Company profile");
    });
  }
  async importRows(buffer) {
    assert(buffer.length <= 5 * 1024 * 1024, "Workbook exceeds 5 MB");
    const w = new ExcelJS.Workbook();
    try {
      await w.xlsx.load(await compatibleWorkbook(buffer));
    } catch {
      assert(
        false,
        "Cannot read this Excel workbook. Save it as an Excel Workbook (.xlsx) and upload it again. Password-protected or damaged files are not supported.",
      );
    }
    const sheet = w.worksheets[0];
    assert(
      w.worksheets.length === 1 && sheet && sheet.rowCount <= 5001,
      "Use one sheet with at most 5,000 rows",
    );
    const headers = [
      "sku",
      "name",
      "barcode",
      "category",
      "price",
      "reorder",
      "batch",
      "expiry",
      "quantity",
      "cost",
      "brand",
      "prescription",
      "variant",
    ];
    assert(
      headers.every(
        (x, i) =>
          sheet
            .getRow(1)
            .getCell(i + 1)
            .text.trim()
            .toLowerCase() === x,
      ),
      "Columns must be: " + headers.join(", "),
    );
    const result = [];
    sheet.eachRow((row, n) => {
      if (n === 1) return;
      const item = {};
      headers.forEach((key, i) => {
        const cell = row.getCell(i + 1);
        assert(!cell.formula, "Formulas are not supported");
        item[key] =
          cell.value instanceof Date
            ? cell.value.toISOString().slice(0, 10)
            : cell.text.trim();
      });
      assert(
        item.sku && item.name && item.batch,
        "Missing required cell at row " + n,
      );
      text(item.sku, 100);
      text(item.name);
      text(item.barcode, 100);
      text(item.category, 100);
      text(item.batch, 100);
      assert(text(item.brand), "Brand/manufacturer required at row " + n);
      item.prescription = prescription(item.prescription);
      text(item.variant);
      money(item.price);
      money(item.cost);
      integer(item.reorder);
      integer(item.quantity, 1);
      assert(date(item.expiry) >= day(), "Expired stock at row " + n);
      result.push(item);
    });
    assert(result.length, "Workbook is empty");
    return result;
  }
  async import(user, buffer) {
    const list = await this.importRows(buffer),
      hash = digest(buffer);
    return this.write(user, async (c) => {
      assert(
        !(await rows(c, "SELECT id FROM imports WHERE digest=?", [hash]))
          .length,
        "This workbook was already imported",
      );
      // Bound statement size and keep the write lock across the entire workbook.
      for (let i = 0; i < list.length; i += 200) {
        const group = list.slice(i, i + 200);
        const unique = new Map(group.map((v) => [v.sku, v]));
        const skus = [...unique.keys()];
        const lookup = async () => {
          const products = await rows(
            c,
            `SELECT * FROM products WHERE sku IN (${skus.map(() => "?").join(",")})`,
            skus,
          );
          const map = new Map(products.map((p) => [p.sku, p]));
          // MySQL collations may match a differently spelled existing SKU.
          if (products.some((p) => !unique.has(p.sku))) {
            for (const sku of skus)
              if (!map.has(sku)) {
                const [match] = await rows(
                  c,
                  "SELECT * FROM products WHERE sku=?",
                  [sku],
                );
                if (match) map.set(sku, match);
              }
          }
          return map;
        };
        let products = await lookup();
        const added = skus.filter((sku) => !products.has(sku));
        if (added.length) {
          await insertGroup(
            c,
            "INSERT INTO products(sku,name,barcode,category,price,reorder,brand,prescription,variant)",
            added.map((sku) => {
              const v = unique.get(sku);
              return [
                sku,
                v.name,
                v.barcode || null,
                v.category,
                money(v.price),
                integer(v.reorder),
                v.brand,
                v.prescription,
                v.variant,
              ];
            }),
          );
          // Resolve real IDs instead of assuming consecutive auto-increment values.
          products = await lookup();
          const created = now();
          await insertGroup(
            c,
            "INSERT INTO medicine_prices(product_id,price,created)",
            added.map((sku) => [
              products.get(sku).id,
              products.get(sku).price,
              created,
            ]),
          );
          await insertGroup(
            c,
            "INSERT INTO audit(created,user_id,action,detail)",
            added.map((sku) => [
              created,
              user.id,
              "Save product",
              String(products.get(sku).id),
            ]),
          );
        }
        const batches = group.map((v) => {
          const p = products.get(v.sku);
          assert(
            p &&
              p.name === v.name &&
              p.price === money(v.price) &&
              (p.barcode || "") === v.barcode &&
              p.category === v.category &&
              p.reorder === integer(v.reorder) &&
              p.brand === v.brand &&
              p.prescription === v.prescription &&
              p.variant === v.variant,
            "Existing medicine differs from workbook: " + v.sku,
          );
          const quantity = integer(v.quantity, 1);
          return [p.id, v.batch, v.expiry, quantity, money(v.cost), quantity];
        });
        await insertGroup(
          c,
          "INSERT INTO batches(product_id,batch,expiry,quantity,cost,original_quantity)",
          batches,
        );
      }
      await rows(
        c,
        "INSERT INTO imports(digest,created,`rows`) VALUES(?,?,?)",
        [hash, now(), list.length],
      );
      await this.audit(c, user, "Excel import", list.length);
      return list.length;
    });
  }
  async snapshot(c) {
    const data = {};
    for (const table of tables)
      data[table] = await rows(c, `SELECT * FROM \`${table}\``);
    return { format: "pharmacy-web", version: 4, created: now(), data };
  }
  async backup(user) {
    return this.write(user, async (c) => {
      const data = await this.snapshot(c);
      await this.audit(c, user, "Backup download");
      return data;
    });
  }
  async restore(user, backup, password) {
    const [u] = await rows(this.pool, "SELECT password FROM users WHERE id=?", [
      user.id,
    ]);
    assert(verify(password, u.password), "Current password required");
    assert(
      backup?.format === "pharmacy-web" &&
        [1, 2, 3, 4].includes(backup.version) &&
        backup.data,
      "Unsupported web backup",
    );
    // Version 1 backups predate product metadata and party archive flags.
    backup = structuredClone(backup);
    if (backup.version === 1) {
      for (const p of backup.data.products || [])
        Object.assign(p, { brand: "", prescription: null, variant: "" });
      for (const p of backup.data.parties || []) p.active = 1;
    }
    if (backup.version < 4) for (const t of finderTables) backup.data[t] = [];
    if (backup.version < 3) {
      backup.data.stock_adjustments = [];
      backup.data.operation_requests = [];
    }
    for (const table of tables)
      assert(
        Array.isArray(backup.data[table]) &&
          backup.data[table].length <= 100000,
        "Invalid backup table: " + table,
      );
    assert(
      backup.data.users.some((u) => u.role === "Admin" && u.active === 1),
      "Backup needs an active Admin",
    );
    for (const u of backup.data.users)
      assert(
        /^[a-f0-9]{32}:[a-f0-9]{64}$/.test(u.password),
        "Invalid account password hash in backup",
      );
    validateStock(backup.data);
    const balances = new Map(
      backup.data.batches.map((b) => [b.id, b.quantity]),
    );
    for (const b of backup.data.batch_controls)
      assert(
        b.reserved >= 0 &&
          b.damaged >= 0 &&
          b.reserved + b.damaged <= balances.get(b.batch_id),
        "Invalid blocked stock",
      );
    const saleTotals = new Map(),
      purchaseTotals = new Map();
    for (const l of backup.data.sale_lines)
      saleTotals.set(
        l.sale_id,
        (saleTotals.get(l.sale_id) || 0) + l.quantity * l.price,
      );
    for (const b of backup.data.batches)
      if (b.purchase_id !== null)
        purchaseTotals.set(
          b.purchase_id,
          (purchaseTotals.get(b.purchase_id) || 0) +
            b.original_quantity * b.cost,
        );
    for (const s of backup.data.sales) {
      const subtotal = saleTotals.get(s.id) || 0;
      assert(
        Number.isSafeInteger(subtotal) &&
          subtotal === s.subtotal &&
          s.total === s.subtotal - s.discount &&
          s.paid >= 0 &&
          s.paid <= s.total,
        "Inconsistent sale totals in backup",
      );
    }
    for (const p of backup.data.purchases) {
      const total = purchaseTotals.get(p.id) || 0;
      assert(
        Number.isSafeInteger(total) && total === p.total,
        "Inconsistent vendor bill totals in backup",
      );
    }
    return this.write(user, async (c) => {
      for (const table of tables) {
        const cols = (await rows(c, `SHOW COLUMNS FROM \`${table}\``))
          .map((x) => x.Field)
          .sort();
        for (const row of backup.data[table])
          assert(
            JSON.stringify(Object.keys(row).sort()) === JSON.stringify(cols),
            "Invalid columns in " + table,
          );
      }
      const safety = JSON.stringify(await this.snapshot(c));
      await rows(c, "INSERT INTO web_backups(created,content) VALUES(?,?)", [
        now(),
        safety,
      ]);
      await rows(c, "DELETE FROM web_requests");
      await rows(c, "DELETE FROM web_sessions");
      for (const table of [...tables].reverse())
        await rows(c, `DELETE FROM \`${table}\``);
      for (const table of tables)
        for (const row of backup.data[table]) {
          const cols = Object.keys(row);
          await rows(
            c,
            `INSERT INTO \`${table}\` (${cols.map((k) => "`" + k + "`").join(",")}) VALUES (${cols.map(() => "?").join(",")})`,
            cols.map((k) => row[k]),
          );
        }
      await defaultLocation(c);
      await rows(
        c,
        "UPDATE substitution_approvals SET status='Invalidated' WHERE status IN ('Pending','Approved')",
      );
      await this.audit(
        c,
        null,
        "Restore completed",
        "All sessions invalidated; safety snapshot stored",
      );
    });
  }
}
