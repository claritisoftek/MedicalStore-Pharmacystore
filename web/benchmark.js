// Run only against a new disposable schema. Does not delete or reset data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import ExcelJS from "exceljs";
import { createPool, initialize, rows } from "./db.js";
import { Service, day } from "./service.js";
import { createApp } from "../web-server.js";

assert.match(process.env.DB_NAME || "", /_bench_test$/);
const pool = createPool();
const app = await createApp(pool, { APP_URL: "http://localhost:3000" });
const svc = new Service(pool);
let server;
try {
  assert.equal(
    (await rows(pool, "SHOW TABLES")).length,
    0,
    "Use a new empty benchmark database",
  );
  await initialize(pool);
  const password = randomUUID();
  await svc.setup("Benchmark", password);
  const { user, token, csrf } = await svc.login("Benchmark", password);
  await svc.party(user, { kind: "Supplier", name: "Benchmark supplier" });
  const products = Array.from({ length: 500 }, (_, i) => [
    i + 1,
    "M" + i,
    "Medicine " + i,
    1000,
    5,
    "Test",
    0,
  ]);
  await pool.query(
    "INSERT INTO products(id,sku,name,price,reorder,brand,prescription) VALUES ?",
    [products],
  );
  const bills = [],
    batches = [],
    sales = [],
    lines = [];
  for (let d = 0; d < 365; d++) {
    const date = new Date(day() + "T00:00:00Z");
    date.setUTCDate(date.getUTCDate() - 364 + d);
    const created = date.toISOString().slice(0, 10) + "T10:00:00";
    date.setUTCDate(date.getUTCDate() + 365);
    const expiry = date.toISOString().slice(0, 10);
    bills.push([d + 1, created, 1, "Bill " + d, 66000, 66000]);
    for (let k = 0; k < 10; k++) {
      const id = batches.length + 1,
        qty = k % 2 ? 20 : 2;
      batches.push([
        id,
        ((id - 1) % 500) + 1,
        d + 1,
        "Batch " + id,
        expiry,
        qty - 2,
        600,
        qty,
      ]);
      for (let j = 0; j < 2; j++) {
        sales.push([sales.length + 1, created, user.id, 1000, 0, 1000, 1000]);
        lines.push([sales.length, id, 1, 1000, 600]);
      }
    }
  }
  await pool.query(
    "INSERT INTO purchases(id,created,supplier_id,reference,total,paid) VALUES ?",
    [bills],
  );
  await pool.query(
    "INSERT INTO batches(id,product_id,purchase_id,batch,expiry,quantity,cost,original_quantity) VALUES ?",
    [batches],
  );
  await pool.query(
    "INSERT INTO sales(id,created,user_id,subtotal,discount,total,paid) VALUES ?",
    [sales],
  );
  await pool.query(
    "INSERT INTO sale_lines(sale_id,batch_id,quantity,price,cost) VALUES ?",
    [lines],
  );

  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  async function request(path, body) {
    const response = await fetch(url + "/api/" + path, {
      method: body ? "POST" : "GET",
      headers: {
        Cookie: "pharmacy_session=" + token,
        Origin: "http://localhost:3000",
        "X-CSRF-Token": csrf,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    const raw = await response.text();
    assert.equal(response.status, 200, raw.slice(0, 120));
    return { bytes: Buffer.byteLength(raw), body: JSON.parse(raw) };
  }
  const sale = () =>
    request("sales", {
      request_key: randomUUID(),
      lines: [{ product_id: 2, quantity: 1 }],
      tender: "10",
      discount: "0",
    });
  const start = await request("state");
  assert.equal(start.body.products.length, 500);
  const elapsed = [];
  for (let i = 0; i < 16; i++) {
    const t = performance.now();
    await sale();
    await request("state");
    if (i) elapsed.push(performance.now() - t);
  }
  elapsed.sort((a, b) => a - b);
  console.log({
    stateBytes: start.bytes,
    medianCheckoutMs: elapsed[7].toFixed(1),
    maxCheckoutMs: elapsed[14].toFixed(1),
  });

  const book = new ExcelJS.Workbook(),
    sheet = book.addWorksheet("Opening");
  sheet.addRow([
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
  for (let i = 0; i < 1000; i++)
    sheet.addRow([
      "I" + i,
      "Import " + i,
      "",
      "",
      10,
      5,
      "B" + i,
      "2099-12-31",
      5,
      6,
      "Test",
      "No",
      "",
    ]);
  const workbook = Buffer.from(await book.xlsx.writeBuffer());
  // Signal once the real import holds the write lock, without delaying it.
  let contenders;
  class TimedImport extends Service {
    async write(actor, fn) {
      return super.write(actor, async (c) => {
        const t = performance.now();
        contenders = Promise.all(
          Array.from({ length: 4 }, async () => {
            await sale();
            return Math.round(performance.now() - t);
          }),
        );
        const count = await fn(c);
        console.log({ importLockedWorkMs: Math.round(performance.now() - t) });
        return count;
      });
    }
  }
  assert.equal(await new TimedImport(pool).import(user, workbook), 1000);
  console.log({ concurrentSaleMs: await contenders });
  const [result] = await rows(pool, "SELECT COUNT(*) n FROM sales");
  assert.equal(result.n, 7320);
  const [stock] = await rows(
    pool,
    "SELECT SUM(quantity) qty FROM batches WHERE product_id=2",
  );
  assert.equal(Number(stock.qty), 8 * 18 - 20);
} finally {
  server?.close();
  await pool.end();
}
