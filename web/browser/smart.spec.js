import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import ExcelJS from "exceljs";

// All products, ingredients, evidence, users and prescription references below are fictional.
async function signIn(browser, baseURL, username) {
  const ctx = await browser.newContext({ baseURL }),
    headers = { Origin: baseURL };
  const post = async (path, data, status = 200) => {
    const response = await ctx.request.post("/api/" + path, { headers, data });
    if (response.status() !== status)
      throw Error(
        path +
          " returned " +
          response.status() +
          " " +
          (await response.text()).slice(0, 200),
      );
    return response.json();
  };
  const get = async (path) => {
    const r = await ctx.request.get("/api/" + path);
    expect(r.status(), path).toBe(200);
    return r.json();
  };
  headers["X-CSRF-Token"] = (
    await post("login", { username, password: "test-password" })
  ).csrf;
  return { ctx, get, post };
}
test("Fictional two-ingredient master, stock holds, independent review, checkout and reports", async ({
  browser,
  baseURL,
}) => {
  const admin = await signIn(browser, baseURL, "Admin");
  for (const role of ["Pharmacist", "Cashier"])
    await admin.post("users", {
      username: "Mock" + role,
      role,
      password: "test-password",
    });
  const pharmacist = await signIn(browser, baseURL, "MockPharmacist"),
    seller = await signIn(browser, baseURL, "MockCashier");
  const create = async (sku, price) =>
    (
      await admin.post("products", {
        name: "Fictional " + sku,
        brand: sku,
        sku,
        price,
        prescription: "yes",
        reorder: 5,
      })
    ).id;
  const a = await create("MOCKONE", "12"),
    b = await create("MOCKTWO", "9.50");
  const supplier = (
    await admin.post("parties", {
      kind: "Supplier",
      name: "Fictional test wholesaler",
    })
  ).id;
  const lots = [
    { batch: "Mock early", quantity: 13, expiry: "2098-01-01" },
    { batch: "Mock late", quantity: 10, expiry: "2099-01-01" },
  ];
  await admin.post("purchases", {
    supplier_id: supplier,
    reference: "Mock bill",
    paid: "0",
    request_key: randomUUID(),
    lines: lots.map((l) => ({ ...l, cost: "1", product_id: b })),
  });
  const header = (await readFile("web/public/medicine-master.csv", "utf8"))
    .trim()
    .replace("sku,", "Item,");
  const first = "fictionalin,test salt,5,mg,1,tablet,mockalias",
    second = "madeupin,none,10,mg,1,tablet,";
  const data = [
    header,
    ...["MOCKONE", "MOCKTWO"].flatMap((sku, i) =>
      (i ? [second, first.replace("5,mg", "5000,mcg")] : [first, second]).map(
        (ing) =>
          sku +
          ",test maker,tablet,oral,immediate,plain,tablet,5,2,Prescriber,,Fictional source," +
          ing +
          ",,",
      ),
    ),
  ];
  const file = {
    type: "csv",
    mapping: { sku: "Item" },
    file: Buffer.from(data.join("\n")).toString("base64"),
  };
  const masterPage = await pharmacist.ctx.newPage();
  await masterPage.goto("/");
  await masterPage.locator('[data-page="Medicine master"]').click();
  await masterPage
    .locator("#master-file")
    .setInputFiles({
      name: "fictional.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(file.file, "base64"),
    });
  await masterPage.locator("#mapping [name=sku]").selectOption("Item");
  await masterPage.getByText("Validate and preview").click();
  await expect(masterPage.locator("#master-preview")).toContainText(
    "2 medicines",
  );
  await masterPage.close();
  const preview = await pharmacist.post("finder/master/preview", file);
  expect(preview.errors).toEqual([]);
  const book = new ExcelJS.Workbook();
  book.addWorksheet("Fictional").addRows(data.map((r) => r.split(",")));
  const excel = await pharmacist.post("finder/master/preview", {
    ...file,
    type: "xlsx",
    file: Buffer.from(await book.xlsx.writeBuffer()).toString("base64"),
  });
  expect(excel.key).toBe(preview.key);
  expect(
    (
      await pharmacist.post("finder/master/apply", {
        ...file,
        key: preview.key,
        attest: true,
      })
    ).count,
  ).toBe(2);
  expect(
    (await pharmacist.post("finder/master/preview", file)).errors.length,
  ).toBe(1);
  const compare = (branch = 1) =>
    seller.get(
      "finder/compare?id=" + a + "&branch_id=" + branch + "&quantity=10",
    );
  const list = await compare();
  expect(list.map((x) => x.id)).toEqual([a, b]);
  expect(list[1].savings).toBe(2500);
  await admin.post("finder/locations", {
    branch: "Fictional branch",
    warehouse: "W2",
    rack: "R7",
    shelf: "S1",
  });
  const { finder, today } = await admin.get("state"),
    rack = finder.locations.find((l) => l.rack === "R7");
  const control = async (disposition, rack_id = 1) => {
    const [lot] = (await admin.get("products/" + b + "/batches")).batches;
    await admin.post("finder/controls", {
      batch_id: lot.id,
      expected_quantity: lot.quantity,
      revision: lot.revision || 0,
      reserved: 2,
      damaged: 1,
      disposition,
      rack_id,
      note: "Fictional stock check",
    });
  };
  await control("Available", rack.id);
  expect((await compare(rack.branch_id))[1].lots[0].rack).toBe("R7");
  await control("Quarantine");
  expect(Number((await compare())[1].sellable)).toBe(10);
  await control("Recall");
  expect((await compare())[1].lots[0].batch).toBe("Mock late");
  await control("Available");
  const page = await seller.ctx.newPage(),
    errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/");
  await page.locator("#search").fill("mockalias madeupin");
  await expect(page.locator("[data-result]")).toHaveCount(2);
  await page.locator("#finder-stock").check();
  await expect(page.locator("[data-result]")).toHaveCount(1);
  await page.locator("#finder-stock").uncheck();
  await page.locator("#search").fill("MOCKONE");
  await expect(page.locator("#compare-list article")).toHaveCount(2);
  await page.locator("#pack").selectOption("box");
  await expect(page.locator("#compare-list .pinned")).toContainText("MOCKONE");
  await expect(page.locator("#compare-list")).toContainText("25.00");
  await expect(page.locator("#cart-lines")).not.toContainText("MOCKTWO");
  await page.setViewportSize({ width: 1024, height: 860 });
  await expect(page.locator("#current-sale")).toBeInViewport();
  await page.screenshot({
    path: "web/test-output/screenshots/finder-tablet.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const request = async () => {
    await page.locator("[data-review]").click();
    await page.locator("[name=reason]").fill("Fictional stockout");
    const resp = page.waitForResponse(
      (r) =>
        r.url().endsWith("/finder/reviews") && r.request().method() === "POST",
    );
    await page.getByText("Send for review").click();
    return (await (await resp).json()).id;
  };
  const id = await request(),
    decision = {
      id,
      note: "Fictional decision",
      status: "Approved",
      confirmed: true,
    };
  await seller.post("finder/decide", decision, 403);
  await pharmacist.post("finder/decide", decision, 400);
  await pharmacist.post("finder/decide", { ...decision, status: "Rejected" });
  const attempt = (approval_id, quantity = 10, expected_price = 950) =>
    seller.post(
      "sales",
      {
        request_key: randomUUID(),
        discount: "0",
        tender: "1000",
        lines: [
          {
            requested_id: a,
            approval_id,
            quantity,
            product_id: b,
            expected_price,
          },
        ],
      },
      400,
    );
  await attempt(id);
  const approved = await request();
  const review = await pharmacist.ctx.newPage();
  await review.goto("/");
  await review.locator("#review-open").click();
  const form = review.locator('[data-decide="' + approved + '"]');
  await form.locator("[name=note]").fill("Mock pharmacist acceptance");
  await form.locator("[name=ref]").fill("Fictional test reference");
  await form.locator("[name=confirm]").check();
  await form.getByText("Approve", { exact: true }).click();
  await expect(review.locator("#review-area")).toContainText("Approved");
  await attempt(approved, 9);
  await attempt(approved, 10, 500);
  await control("Recall");
  await seller.post(
    "sales",
    {
      request_key: randomUUID(),
      discount: "0",
      tender: "1000",
      lines: [{ product_id: b, quantity: 11 }],
    },
    400,
  );
  await control("Available");
  await page.locator("#review-open").click();
  await page.locator("[data-use]").click();
  await expect(page.locator("#cart-lines")).toContainText("MOCKTWO");
  await page.keyboard.press("F4");
  const posted = page.waitForResponse((r) => r.url().endsWith("/api/sales"));
  await page.keyboard.press("F5");
  expect((await posted).status()).toBe(200);
  await attempt(approved);
  const batches = (await admin.get("products/" + b + "/batches")).batches;
  expect(batches.map((r) => r.quantity)).toEqual([3, 10]);
  await seller.post("finder/events", {
    term: "Fictional unavailable",
    quantity: 2,
    lost: true,
  });
  const report =
    "finder/report?branch_id=1&from=" + today + "&to=" + today + "&kind=";
  for (const kind of [
    "searches",
    "unavailable",
    "lost",
    "generic",
    "brand",
    "approved",
    "savings",
    "duplicate",
    "expiry",
    "slow",
    "purchase",
  ]) {
    const result = await admin.get(report + kind);
    expect(result.kind).toBe(kind);
    if (kind === "savings") expect(result.groups[0].value).toBe(25);
  }
  for (const [fmt, start] of [
    ["pdf", "%PDF"],
    ["xlsx", "PK"],
  ]) {
    const r = await admin.ctx.request.get(
      "/api/" + report + "savings&format=" + fmt,
    );
    expect((await r.body()).toString("ascii", 0, start.length)).toBe(start);
  }
  expect(errors).toEqual([]);
  const reportPage = await admin.ctx.newPage();
  await reportPage.goto("/");
  await reportPage.locator('[data-page="Medicine reports"]').click();
  await reportPage.locator('[name="kind"]').selectOption("savings");
  await reportPage.getByText("Run report").click();
  await reportPage.locator("#finder-results summary").first().click();
  await expect(reportPage.locator("#finder-results table")).toContainText(
    "MockPharmacist",
  );
  await reportPage.close();
  const pending = await seller.post("finder/reviews", {
    requested_id: a,
    replacement_id: b,
    quantity: 10,
    branch_id: 1,
    reason: "Fictional change test",
  });
  await pharmacist.post("finder/decide", {
    ...decision,
    id: pending.id,
    prescriber_ref: "Fictional authorization",
  });
  await admin.post("products", {
    id: b,
    name: "Fictional MOCKTWO",
    sku: "MOCKTWO",
    brand: "MOCKTWO",
    prescription: "yes",
    price: "11",
    reorder: 5,
  });
  await attempt(pending.id, 10, 1100);
  expect(await compare()).toHaveLength(1);
  const backup = await admin.get("backup");
  expect(
    backup.data.substitution_approvals.find((r) => r.id === pending.id).status,
  ).toBe("Invalidated");
  expect(
    backup.data.medicine_verifications
      .filter((v) => v.product_id === b)
      .map((v) => v.verified),
  ).toEqual([1, 0]);
  const row = backup.data.substitution_approvals.find((x) => x.id === approved);
  expect(row.status).toBe("Dispensed");
  expect(row.sale_id).toBeTruthy();
  expect(row.pharmacist_id).not.toBe(row.salesperson_id);
  await admin.post("restore", { backup, password: "test-password" });
  const restored = await signIn(browser, baseURL, "Admin");
  expect((await restored.get(report + "savings")).groups[0].value).toBe(25);
  await restored.ctx.close();
  await Promise.all([admin, pharmacist, seller].map((x) => x.ctx.close()));
});
test("Browser search to paint on 20,000 fictional records", async ({
  browser,
  baseURL,
}) => {
  const admin = await signIn(browser, baseURL, "Admin");
  const page = await admin.ctx.newPage();
  await page.route("**/api/state", async (route) => {
    const response = await route.fetch(),
      data = await response.json();
    data.products = Array.from({ length: 20000 }, (_, i) => ({
      id: i + 1,
      sku: "DEMO-" + i,
      name: "Fictional " + i,
      brand: "Mock",
      sellable: 20,
      price: 100,
      reorder: 2,
      spec: {
        form: "tablet",
        composition: "fictionalin 5 mg + testin 50 mg",
        ingredients: [],
      },
    }));
    await route.fulfill({ response, json: data });
  });
  await page.goto("/");
  await page.locator("#search").waitFor();
  const p95 = await page.evaluate(async () => {
    const timings = [],
      input = document.querySelector("#search");
    for (let i = 0; i < 60; i++) {
      const start = performance.now();
      input.value = [
        "fictional 19999",
        "mock",
        "testin 5mg",
        "absent",
        "fictionalin 1876",
        "DEMO-1234",
      ][i % 6];
      input.dispatchEvent(new Event("input"));
      await new Promise((res) =>
        requestAnimationFrame(() => requestAnimationFrame(res)),
      );
      timings.push(performance.now() - start);
    }
    return timings.sort((a, b) => a - b)[56];
  });
  console.log("Browser p95 ms", p95.toFixed(2));
  expect(p95).toBeLessThan(200);
  await admin.ctx.close();
});
