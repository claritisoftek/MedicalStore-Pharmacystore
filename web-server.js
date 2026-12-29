import { registerFinder, finderState } from "./web/finder-routes.js";
import { branch } from "./web/finder.js";
import express from "express";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { timingSafeEqual } from "node:crypto";
import { createPool, initialize, rows } from "./web/db.js";
import {
  Service,
  assert,
  text,
  passwordHash,
  verify,
  digest,
  day,
  tables,
} from "./web/service.js";
import { documentHtml } from "./web/printing.js";
const root = dirname(fileURLToPath(import.meta.url));
export async function createApp(pool, env = process.env) {
  const app = express(),
    svc = new Service(pool),
    production = env.NODE_ENV === "production";
  if (production) {
    assert(
      env.APP_URL?.startsWith("https://"),
      "APP_URL must be your HTTPS origin",
    );
    assert(
      env.SETUP_TOKEN?.length >= 32,
      "SETUP_TOKEN must contain at least 32 characters",
    );
  }
  const origin = new URL(env.APP_URL || "http://localhost:3000").origin;
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", "data:"],
          connectSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: production ? [] : null,
        },
      },
      strictTransportSecurity: production ? undefined : false,
    }),
  );
  app.use(express.json({ limit: "20mb" }));
  app.use("/api", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      if (req.headers.origin !== origin)
        return res.status(403).json({ error: "Invalid request origin" });
      if (!req.is("application/json"))
        return res.status(415).json({ error: "JSON required" });
    }
    next();
  });
  const authLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 25,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many sign-in attempts. Try again in 15 minutes." },
  });
  app.get("/health", async (req, res) => {
    try {
      await rows(pool, "SELECT 1");
      res.json({ ok: true, application: "Pharmacy Web" });
    } catch {
      res.status(503).json({ ok: false });
    }
  });
  app.get("/api/status", async (req, res) =>
    res.json({
      configured: !!(await rows(pool, "SELECT id FROM users LIMIT 1")).length,
    }),
  );
  app.post("/api/setup", authLimit, async (req, res) => {
    const supplied = String(req.body.token || ""),
      expected = String(env.SETUP_TOKEN || "");
    assert(
      expected.length >= 32 &&
        supplied.length === expected.length &&
        timingSafeEqual(Buffer.from(supplied), Buffer.from(expected)),
      "Invalid setup token",
    );
    await svc.setup(req.body.username, req.body.password);
    res.json({ ok: true });
  });
  app.post("/api/login", authLimit, async (req, res) => {
    const data = await svc.login(req.body.username, req.body.password);
    res.cookie("pharmacy_session", data.token, {
      httpOnly: true,
      secure: production,
      sameSite: "strict",
      path: "/",
      maxAge: 8 * 60 * 60 * 1000,
    });
    delete data.token;
    res.json(data);
  });
  app.use(["/api", "/print"], async (req, res, next) => {
    const cookie = (req.headers.cookie || "")
      .split(";")
      .map((s) => s.trim())
      .find((s) => s.startsWith("pharmacy_session="))
      ?.slice(17);
    if (!cookie || !/^[a-f0-9]{64}$/.test(cookie))
      return res.status(401).json({ error: "Please sign in" });
    const [session] = await rows(
      pool,
      "SELECT u.id,u.username,u.role,s.csrf,s.token FROM web_sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>? AND u.active=1",
      [digest(cookie), Date.now()],
    );
    if (!session)
      return res.status(401).json({ error: "Session expired. Please sign in" });
    req.user = {
      id: session.id,
      username: session.username,
      role: session.role,
    };
    req.session = session;
    if (
      !["GET", "HEAD"].includes(req.method) &&
      req.headers["x-csrf-token"] !== session.csrf
    )
      return res
        .status(403)
        .json({ error: "Invalid security token; reload and sign in again" });
    next();
  });
  const admin = (req, res, next) =>
    req.user.role === "Admin"
      ? next()
      : res.status(403).json({ error: "Admin access required" });
  const business = (req, res, next) =>
    ["Admin", "Manager"].includes(req.user.role)
      ? next()
      : res.status(403).json({ error: "Manager access required" });
  const technical = (req, res, next) =>
    ["Admin", "IT"].includes(req.user.role)
      ? next()
      : res.status(403).json({ error: "IT access required" });
  const counter = (req, res, next) =>
    ["Admin", "Manager", "Cashier", "Pharmacist"].includes(req.user.role)
      ? next()
      : res.status(403).json({ error: "Counter access required" });
  app.get("/api/me", (req, res) =>
    res.json({ user: req.user, csrf: req.session.csrf }),
  );
  app.post("/api/logout", async (req, res) => {
    await rows(pool, "DELETE FROM web_sessions WHERE token=?", [
      req.session.token,
    ]);
    res.clearCookie("pharmacy_session", { path: "/" });
    res.json({ ok: true });
  });
  app.post("/api/password", async (req, res) => {
    const [u] = await rows(pool, "SELECT password FROM users WHERE id=?", [
      req.user.id,
    ]);
    assert(verify(req.body.old, u.password), "Current password incorrect");
    const hash = passwordHash(req.body.password);
    await svc.write(req.user, async (c) => {
      await rows(c, "UPDATE users SET password=? WHERE id=?", [
        hash,
        req.user.id,
      ]);
      await rows(c, "DELETE FROM web_sessions WHERE user_id=?", [req.user.id]);
      await svc.audit(c, req.user, "Change password");
    });
    res.json({ ok: true });
  });
  registerFinder(app, svc, business, counter);
  app.get("/api/state", async (req, res) => {
    const isAdmin = ["Admin", "Manager"].includes(req.user.role);
    const isIT = ["Admin", "IT"].includes(req.user.role);
    const today = day(),
      site = await branch(pool, req.query.branch_id);
    const [products, parties, profile, sales] = await Promise.all([
      req.user.role === "IT" ? [] : svc.inventory(today, isAdmin, site),
      req.user.role === "IT" ? [] : svc.parties(),
      rows(pool, "SELECT * FROM settings"),
      req.user.role === "IT"
        ? []
        : rows(
            pool,
            `SELECT s.*,p.name customer FROM sales s LEFT JOIN parties p ON p.id=s.customer_id ${isAdmin ? "" : "WHERE s.user_id=?"} ORDER BY s.id DESC LIMIT 200`,
            isAdmin ? [] : [req.user.id],
          ),
    ]);
    res.json({
      user: req.user,
      permissions: {
        business: isAdmin,
        technical: isIT,
        counter: req.user.role !== "IT",
        restore: req.user.role === "Admin",
      },
      today,
      finder:
        req.user.role === "IT" ? null : await finderState(pool, req.user, site),
      products,
      parties: parties.filter((p) => isAdmin || p.kind === "Customer"),
      profile: Object.fromEntries(profile.map((p) => [p.key, p.value])),
      sales,
      ...(isAdmin
        ? {
            purchases: await rows(
              pool,
              "SELECT v.*,p.name supplier FROM purchases v JOIN parties p ON p.id=v.supplier_id ORDER BY v.id DESC LIMIT 200",
            ),
            expenses: await rows(
              pool,
              "SELECT * FROM expenses ORDER BY id DESC LIMIT 200",
            ),
          }
        : {}),
      ...(isIT
        ? {
            users: await rows(
              pool,
              "SELECT id,username,role,active FROM users",
            ),
            audit: await rows(
              pool,
              "SELECT a.*,u.username FROM audit a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 100",
            ),
            safetyBackups: await rows(
              pool,
              "SELECT id,created FROM web_backups ORDER BY id DESC LIMIT 20",
            ),
          }
        : {}),
    });
  });
  app.get("/api/products/:id/batches", business, async (req, res) =>
    res.json(await svc.batchHistory(req.params.id)),
  );
  app.post("/api/adjustments", business, async (req, res) =>
    res.json({ id: await svc.adjust(req.user, req.body) }),
  );
  app.post("/api/products", business, async (req, res) =>
    res.json({ id: await svc.product(req.user, req.body) }),
  );
  app.post("/api/parties", counter, async (req, res) =>
    res.json({ id: await svc.party(req.user, req.body) }),
  );
  app.post("/api/purchases", business, async (req, res) =>
    res.json({ id: await svc.purchase(req.user, req.body) }),
  );
  app.post("/api/sales", counter, async (req, res) =>
    res.json({ id: await svc.sell(req.user, req.body) }),
  );
  app.post("/api/sales/:id/void", business, async (req, res) => {
    await svc.void(req.user, req.params.id);
    res.json({ ok: true });
  });
  app.post("/api/payments", business, async (req, res) => {
    res.json({ ok: true, id: await svc.payment(req.user, req.body) });
  });
  app.post("/api/expenses", business, async (req, res) => {
    res.json({ ok: true, id: await svc.expense(req.user, req.body) });
  });
  app.get("/api/report", business, async (req, res) =>
    res.json(await svc.report(String(req.query.from), String(req.query.to))),
  );
  app.get("/api/statement/:id", business, async (req, res) => {
    const id = Number(req.params.id);
    await svc.balance(pool, id);
    const [p] = await rows(pool, "SELECT * FROM parties WHERE id=?", [id]);
    res.json({
      party: p,
      balance: await svc.balance(pool, id),
      bills: await rows(
        pool,
        `SELECT * FROM ${p.kind === "Customer" ? "sales" : "purchases"} WHERE ${p.kind === "Customer" ? "customer_id" : "supplier_id"}=? ORDER BY id`,
        [id],
      ),
      payments: await rows(
        pool,
        "SELECT * FROM payments WHERE party_id=? ORDER BY id",
        [id],
      ),
    });
  });
  app.post("/api/profile", technical, async (req, res) => {
    await svc.profile(req.user, req.body);
    res.json({ ok: true });
  });
  app.post("/api/users", technical, async (req, res) => {
    const name = text(req.body.username, 100),
      role = req.body.role;
    assert(
      name &&
        ["Admin", "Cashier", "Manager", "IT", "Pharmacist"].includes(role),
      "Username and role required",
    );
    assert(
      req.user.role === "Admin" || !["Admin", "Pharmacist"].includes(role),
      "Only Admin can create Admin accounts",
    );
    const hash = passwordHash(req.body.password);
    await svc.write(req.user, async (c) => {
      await rows(c, "INSERT INTO users(username,password,role) VALUES(?,?,?)", [
        name,
        hash,
        role,
      ]);
      await svc.audit(c, req.user, "Create user", name);
    });
    res.json({ ok: true });
  });
  app.post("/api/users/:id", technical, async (req, res) => {
    await svc.updateUser(req.user, req.params.id, req.body);
    res.json({ ok: true });
  });
  app.post("/api/parties/:id", counter, async (req, res) => {
    await svc.updateParty(req.user, req.params.id, req.body);
    res.json({ ok: true });
  });
  const workbook = (req) => {
    assert(
      typeof req.body.file === "string" && req.body.file.length < 7e6,
      "Excel file exceeds 5 MB",
    );
    return Buffer.from(req.body.file, "base64");
  };
  app.post("/api/import/preview", business, async (req, res) => {
    const data = await svc.importRows(workbook(req));
    res.json({ rows: data.length, preview: data.slice(0, 50) });
  });
  app.post("/api/import/apply", business, async (req, res) =>
    res.json({ rows: await svc.import(req.user, workbook(req)) }),
  );
  app.get("/api/import/template", business, async (req, res) => {
    const { default: ExcelJS } = await import("exceljs");
    const w = new ExcelJS.Workbook(),
      s = w.addWorksheet("Opening inventory");
    s.addRow([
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
    ]);
    s.columns.forEach((c) => (c.width = 22));
    s.getRow(1).font = { bold: true };
    res.attachment("Opening-inventory.xlsx");
    res.send(Buffer.from(await w.xlsx.writeBuffer()));
  });
  app.get("/api/backup", technical, async (req, res) =>
    res
      .attachment(`Pharmacy-Web-${day()}.json`)
      .json(await svc.backup(req.user)),
  );
  app.get("/api/backup/safety/:id", technical, async (req, res) => {
    const [b] = await rows(pool, "SELECT content FROM web_backups WHERE id=?", [
      Number(req.params.id),
    ]);
    assert(b, "Backup not found");
    res
      .attachment("Pharmacy-Web-before-restore.json")
      .type("json")
      .send(b.content);
  });
  app.post("/api/restore", admin, async (req, res) => {
    await svc.restore(req.user, req.body.backup, req.body.password);
    res.clearCookie("pharmacy_session", { path: "/" });
    res.json({ ok: true });
  });
  app.get("/print/:kind/:id", counter, async (req, res) => {
    const kind = req.params.kind,
      id = Number(req.params.id);
    assert(
      ["sale", "purchase", "statement", "report"].includes(kind),
      "Unknown document",
    );
    if (kind !== "sale" && !["Admin", "Manager"].includes(req.user.role))
      return res.sendStatus(403);
    const profile = Object.fromEntries(
      (await rows(pool, "SELECT * FROM settings")).map((p) => [p.key, p.value]),
    );
    let data;
    if (kind === "report") {
      data = await svc.report(String(req.query.from), String(req.query.to));
    } else if (kind === "statement") {
      const [party] = await rows(pool, "SELECT * FROM parties WHERE id=?", [
        id,
      ]);
      assert(party, "Unknown party");
      data = {
        party,
        balance: await svc.balance(pool, id),
        bills: await rows(
          pool,
          `SELECT * FROM ${party.kind === "Customer" ? "sales" : "purchases"} WHERE ${party.kind === "Customer" ? "customer_id" : "supplier_id"}=?`,
          [id],
        ),
        payments: await rows(pool, "SELECT * FROM payments WHERE party_id=?", [
          id,
        ]),
      };
    } else if (kind === "sale") {
      const [sale] = await rows(
        pool,
        "SELECT s.*,p.name party FROM sales s LEFT JOIN parties p ON p.id=s.customer_id WHERE s.id=?",
        [id],
      );
      assert(sale, "Receipt not found");
      if (
        !["Admin", "Manager"].includes(req.user.role) &&
        sale.user_id !== req.user.id
      )
        return res.sendStatus(403);
      data = {
        ...sale,
        lines: await rows(
          pool,
          "SELECT l.*,p.name,b.batch,b.expiry FROM sale_lines l JOIN batches b ON b.id=l.batch_id JOIN products p ON p.id=b.product_id WHERE l.sale_id=?",
          [id],
        ),
      };
    } else {
      const [bill] = await rows(
        pool,
        "SELECT v.*,p.name party FROM purchases v JOIN parties p ON p.id=v.supplier_id WHERE v.id=?",
        [id],
      );
      assert(bill, "Bill not found");
      data = {
        ...bill,
        lines: await rows(
          pool,
          "SELECT b.*,p.name FROM batches b JOIN products p ON p.id=b.product_id WHERE b.purchase_id=?",
          [id],
        ),
      };
    }
    res
      .set("Cache-Control", "no-store")
      .send(
        documentHtml(
          kind,
          data,
          profile,
          kind === "sale" && ["58", "80"].includes(req.query.size)
            ? req.query.size
            : "A4",
        ),
      );
  });
  app.use("/assets", express.static(join(root, "assets"), { index: false }));
  app.use(express.static(join(root, "web/public")));
  app.use((req, res) => res.status(404).json({ error: "Page not found" }));
  app.use((err, req, res, next) => {
    if (err.code === "ER_DUP_ENTRY")
      return res.status(409).json({
        error:
          "A record with this SKU, barcode, username or import already exists",
      });
    if (err.type === "entity.too.large")
      return res.status(413).json({ error: "Upload too large" });
    if (err.status && err.status < 500)
      return res.status(err.status).json({ error: err.message });
    console.error("Request failed:", err.code || err.name);
    res.status(500).json({
      error:
        "The request could not be completed. No partial transaction was saved. Check server logs.",
    });
  });
  return app;
}
export async function start() {
  // Hostinger may load the entry directly instead of invoking npm start.
  try {
    process.loadEnvFile(join(root, ".env"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  let pool;
  try {
    pool = createPool();
    await initialize(pool);
    const app = await createApp(pool);
    const server = app.listen(Number(process.env.PORT || 3000), "0.0.0.0", () =>
      console.log("Pharmacy Web is ready"),
    );
    for (const signal of ["SIGINT", "SIGTERM"])
      process.on(signal, () =>
        server.close(async () => {
          await pool.end();
          process.exit(0);
        }),
      );
  } catch (e) {
    console.error("Pharmacy Web startup:", e.code || e.message);
    if (pool) await pool.end();
    process.exitCode = 1;
  }
}
