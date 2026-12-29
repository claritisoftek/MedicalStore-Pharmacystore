import { test, expect } from "@playwright/test";
import { mkdir } from "node:fs/promises";
test("Counter, print receipt, admin forms, responsive layout and logout", async ({
  page,
  context,
}) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await page.getByLabel("Username", { exact: true }).fill("Admin");
  await page.getByLabel("Password", { exact: true }).fill("test-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Sales counter" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Administration", exact: true })
    .click();
  await page.getByRole("button", { name: "Company profile & logo" }).click();
  await page
    .getByLabel("Replace logo (PNG / JPEG, max 5 MB)")
    .setInputFiles("assets/company-default.png");
  await page.getByLabel("Company name", { exact: true }).fill("Your Pharmacy");
  await page
    .getByLabel("Tagline", { exact: true })
    .fill("Your health, our care");
  await page.getByRole("button", { name: "Save company profile" }).click();
  await expect(page.locator("#modal")).not.toBeVisible();
  await page.getByRole("button", { name: "Counter", exact: true }).click();
  // Keyboard entry, quantities, exact cash, validation and long-name layout.
  await page.locator("#search").fill("IMPORTED");
  await page.locator("#search").press("Tab");
  await expect(page.getByLabel(/Add quantity for Imported/)).toBeFocused();
  await page.getByLabel(/Add quantity for Imported/).fill("2");
  await page.getByLabel(/Add quantity for Imported/).press("Enter");
  await expect(page.locator("#search")).toBeFocused();
  await expect(page.locator("#total")).toContainText("20.00");
  await expect(
    page.getByRole("button", { name: "Complete sale" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Exact cash", exact: true }).click();
  await expect(page.locator("#change")).toContainText("0.00 change");
  await expect(
    page.getByRole("button", { name: "Complete sale" }),
  ).toBeEnabled();
  await page.getByLabel("Discount (PKR)", { exact: true }).fill("99999");
  await expect(page.locator("#total")).toHaveText("—");
  await expect(
    page.getByRole("button", { name: "Complete sale" }),
  ).toBeDisabled();
  await page.getByLabel("Discount (PKR)", { exact: true }).fill("0");
  await page.getByRole("button", { name: "Clear cart", exact: true }).click();
  await page.getByRole("button", { name: "Stock", exact: true }).click();
  await page
    .getByLabel("Search stock (name, SKU, barcode, brand)")
    .fill("IMPORTED");
  await expect(page.locator("#stock-results")).toContainText("1 medicines");
  await page.getByRole("button", { name: "Batches", exact: true }).click();
  await expect(page.getByRole("dialog", { name: /Batches:/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Batches", exact: true }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByLabel("Brand / manufacturer")).toHaveAttribute(
    "required",
    "",
  );
  await expect(
    page.getByLabel("Prescription required", { exact: true }),
  ).toHaveAttribute("required", "");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Customers", exact: true }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).first().click();
  await expect(
    page.getByRole("dialog", { name: "Edit customer" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Reports", exact: true }).click();
  await page
    .getByRole("button", { name: "Generate report", exact: true })
    .click();
  await expect(page.locator("#report-result")).toContainText("Report:");
  await page.getByLabel("From", { exact: true }).fill("2099-12-31");
  await expect(page.locator("#report-result")).toContainText("Dates changed");
  await expect(
    page.getByRole("link", { name: "Print A4 / Save PDF" }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Generate report", exact: true })
    .click();
  await expect(page.locator("#report-result")).toContainText(
    "From date must be",
  );
  await page
    .getByRole("button", { name: "Administration", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Add team member", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Add team member" }),
  ).toBeVisible();
  await expect(
    page.getByRole("option", { name: "Manager", exact: true }),
  ).toHaveCount(1);
  await expect(
    page.getByRole("option", { name: "IT", exact: true }),
  ).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Counter", exact: true }).click();
  await page.locator("#search").fill("IMPORTED");
  await page.getByRole("button", { name: "+ Add", exact: true }).click();
  await expect(page.locator("#cart-lines")).toContainText("Imported medicine");
  await page.getByLabel("Cash received (PKR)", { exact: true }).fill("100");
  await expect(page.locator("#change")).toContainText("90.00 change");
  await mkdir("web/test-output/screenshots", { recursive: true });
  await expect(page.locator("#notices")).toHaveText("", { timeout: 8000 });
  await page.screenshot({
    path: "web/test-output/screenshots/counter-desktop.png",
    fullPage: true,
  });
  for (const b of await page
    .getByRole("button", { name: "+ Add", exact: true })
    .all()) {
    const box = await b.boundingBox();
    expect(box.x + box.width).toBeLessThanOrEqual(1440);
  }
  const beforeSales = (await (await page.request.get("/api/state")).json())
    .sales.length;
  let interrupted = false;
  await page.route("**/api/sales", async (route) => {
    if (!interrupted) {
      interrupted = true;
      await route.fetch();
      await route.fulfill({
        status: 502,
        contentType: "text/html",
        body: "Upstream interrupted",
      });
    } else await route.continue();
  });
  await page.getByRole("button", { name: "Complete sale" }).click();
  await expect(page.locator("#checkout-error")).toContainText("interrupted");
  await page.getByRole("button", { name: "Complete sale" }).click();
  await expect(
    page.getByRole("heading", { name: "Sales", exact: true }),
  ).toBeVisible();
  expect(
    (await (await page.request.get("/api/state")).json()).sales.length,
  ).toBe(beforeSales + 1);
  await page.unroute("**/api/sales");
  await expect(
    page.getByRole("heading", { name: "Sales", exact: true }),
  ).toBeVisible();
  const receiptPromise = context.waitForEvent("page");
  await page.getByRole("link", { name: "Print", exact: true }).first().click();
  const receipt = await receiptPromise;
  await expect(
    receipt.getByRole("heading", { name: "Customer receipt" }),
  ).toBeVisible();
  await receipt.close();
  await page
    .getByRole("button", { name: "Administration", exact: true })
    .click();
  await page.getByRole("button", { name: "Company profile & logo" }).click();
  await expect(
    page.getByRole("heading", { name: "Company profile", exact: true }),
  ).toBeVisible();
  await expect(page.locator("#notices")).toHaveText("", { timeout: 8000 });
  await page.screenshot({
    path: "web/test-output/screenshots/company-profile.png",
  });
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Purchases", exact: true }).click();
  await page.getByRole("button", { name: "New vendor bill" }).click();
  await page.getByLabel("Vendor bill reference").fill("UI-PREVIEW");
  await page.getByLabel("Batch", { exact: true }).fill("UI-BATCH");
  await page.getByLabel("Expiry", { exact: true }).fill("2099-01-01");
  await page.getByRole("button", { name: "Add batch to bill" }).click();
  await expect(page.locator("#purchase-lines")).toContainText("UI-BATCH");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Reports", exact: true }).click();
  await page.getByRole("button", { name: "Generate report" }).click();
  await expect(page.locator("#report-result")).toContainText("Sales revenue");
  await page.getByRole("button", { name: "Counter", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("button", { name: "+ Add", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("link", { name: "Review sale (1)" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Review sale (1)" }).click();
  await page.getByLabel("Cash received (PKR)", { exact: true }).fill("20");
  await expect(page.locator("#change")).toContainText("10.00 change");

  await expect(page.locator("#notices")).toHaveText("", { timeout: 8000 });
  await page.screenshot({
    path: "web/test-output/screenshots/counter-mobile.png",
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBeTruthy();
  await page.getByRole("button", { name: "Stock", exact: true }).click();
  await page
    .getByLabel("Search stock (name, SKU, barcode, brand)")
    .fill("IMPORTED");
  await expect(
    page.getByRole("button", { name: "Edit", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: "web/test-output/screenshots/stock-mobile.png",
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBeTruthy();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Sign in", exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

async function openCounter(page) {
  await page.goto("/");
  await page.getByLabel("Username", { exact: true }).fill("Admin");
  await page.getByLabel("Password", { exact: true }).fill("test-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.locator("#search")).toBeVisible();
}

test("Clearing or removing the last item starts a clean walk-in sale", async ({
  page,
}) => {
  await openCounter(page);
  for (const action of ["clear-cart", "remove"]) {
    await page.locator("#search").fill("999");
    await page.keyboard.press("Enter");
    await page.locator("[name=customer]").selectOption({ index: 1 });
    await page.locator("[name=discount]").fill("3");
    await page.locator("[name=tender]").fill("10");
    await page.locator(`[data-action=${action}]`).click();
    await expect(page.locator("[name=customer]")).toHaveValue("");
    await expect(page.locator("[name=discount]")).toHaveValue("0");
    await expect(page.locator("[name=tender]")).toHaveValue("0");
  }
  await page.locator("#search").fill("999");
  await page.keyboard.press("Enter");
  await expect(page.locator("#total")).toContainText("10.00");
  await expect(page.locator("[data-action=checkout]")).toBeDisabled();
});

test("Keyboard checkout confirms a posted sale even when refreshing records fails", async ({
  page,
}) => {
  await openCounter(page);
  const sales = async () =>
    (await (await page.request.get("/api/state")).json()).sales;
  const before = await sales();
  await page.keyboard.press("F2");
  await expect(page.locator("#search")).toBeFocused();
  await page.keyboard.type("999");
  await page.keyboard.press("Enter");
  await page.keyboard.press("F3");
  await expect(page.locator("[name=tender]")).toBeFocused();
  await page.keyboard.press("F4");
  await expect(page.locator("[name=tender]")).toHaveValue("10.00");
  await page.route("**/api/state", (route) => route.abort(), { times: 1 });
  await page.keyboard.press("F5");
  await expect(page.locator("#page-content")).toContainText(
    "Do not repeat this sale.",
  );
  const after = await sales();
  expect(after.length).toBe(before.length + 1);
  await expect(page.getByText("Print receipt")).toHaveAttribute(
    "href",
    `/print/sale/${after[0].id}?size=80`,
  );
  await page.getByText("Retry refresh").click();
  await expect(page.getByText("Retry refresh")).toHaveCount(0);
  await page.keyboard.press("F2");
  await expect(page.locator("#search")).toBeFocused();
  await expect(page.locator("#cart-count")).toHaveText("(0)");
  expect((await sales()).length).toBe(after.length);
});

test("Large catalogues keep exact scans accessible and filter stock by expiry", async ({
  page,
}) => {
  await page.route("**/api/state", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.today = "2027-01-01";
    data.products = Array.from({ length: 1000 }, (_, i) => ({
      ...data.products[0],
      id: i + 1,
      name: "Item " + i,
      sku: "SKU" + i,
      barcode: String(100000 + i),
      stock: 5,
      sellable: i === 0 ? "0" : "5",
      reorder: 1,
    }));
    Object.assign(data.products[0], {
      expired: 5,
      expiring: 0,
      next_expiry: null,
    });
    Object.assign(data.products[1], {
      expired: 0,
      expiring: 5,
      next_expiry: data.today,
    });
    await route.fulfill({ response, json: data });
  });
  await openCounter(page);
  await expect(page.locator("[data-result]")).toHaveCount(40);
  await page.getByText("Show more medicines").click();
  await expect(page.locator("[data-result]")).toHaveCount(80);
  await page.locator("#search").fill("100999");
  await page.keyboard.press("Enter");
  await expect(page.locator("#cart-lines")).toContainText("Item 999");
  await page.locator("[data-page=Stock]").click();
  for (const key of ["out", "low", "expired", "expiry"]) {
    const filter = page.locator(`[data-stock-filter=${key}]`);
    await expect(filter.locator("strong")).toHaveText("1");
    await filter.click();
    await expect(filter).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#stock-results tbody tr")).toHaveCount(1);
    await expect(page.locator("#stock-results")).toContainText(
      key === "expiry" ? "Item 1" : "Item 0",
    );
  }
});

async function interruptSave(page, path) {
  const bodies = [];
  await page.route("**/api/" + path, async (route) => {
    bodies.push(route.request().postDataJSON());
    if (bodies.length === 1) {
      const response = await route.fetch();
      expect(response.ok()).toBeTruthy();
      await route.fulfill({
        status: 502,
        contentType: "text/html",
        body: "Lost response",
      });
    } else await route.continue();
  });
  await page.locator("#dialog-form button[type=submit]").click();
  await expect(page.locator("#dialog-error")).toContainText(
    "Save not confirmed",
  );
  await expect(page.locator("#dialog-form .form-grid")).toHaveAttribute(
    "inert",
    "",
  );
  const refreshed = page.waitForResponse("**/api/state");
  await page.getByRole("button", { name: "Retry same save" }).click();
  await refreshed;
  await expect(page.locator("#modal")).not.toBeVisible();
  expect(bodies).toHaveLength(2);
  expect(bodies[0].request_key).toBeTruthy();
  expect(bodies[0]).toEqual(bodies[1]);
}

test("Lost bill, payment and expense responses can be retried without posting twice", async ({
  page,
}) => {
  await openCounter(page);
  const state = async () => await (await page.request.get("/api/state")).json();
  const before = await state();
  await page.locator("[data-page=Purchases]").click();
  await page.locator("[data-action=purchase]").click();
  await page.getByLabel("Vendor bill reference").fill("UI-RETRY");
  await page.getByLabel("Batch", { exact: true }).fill("UI-RETRY");
  await page.getByLabel("Expiry", { exact: true }).fill("2099-01-01");
  await page.getByLabel("Unit cost (PKR)").fill("2");
  await page.getByRole("button", { name: "Add batch to bill" }).click();
  await interruptSave(page, "purchases");
  const saved = await state();
  expect(saved.purchases.length).toBe(before.purchases.length + 1);
  expect(Number(saved.products[0].stock)).toBe(
    Number(before.products[0].stock) + 1,
  );
  await page.locator("[data-page=Suppliers]").click();
  await page.locator("[data-action=payment]").first().click();
  await page.getByLabel("Payment (PKR)").fill("1");
  await interruptSave(page, "payments");
  const vendor = (s) => s.parties.find((p) => p.kind === "Supplier").balance;
  expect(vendor(await state())).toBe(vendor(saved) - 100);
  await page.locator("[data-page=Expenses]").click();
  await page.locator("[data-action=expense]").click();
  await page.getByLabel("Category", { exact: true }).fill("Packaging");
  await page.getByLabel("Amount (PKR)").fill("2");
  await interruptSave(page, "expenses");
  expect((await state()).expenses.length).toBe(before.expenses.length + 1);
});

test("Batch details load on demand and show a single audited recount after retry", async ({
  page,
}) => {
  let reads = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/batches")) reads++;
  });
  await openCounter(page);
  await page.locator("[data-page=Stock]").click();
  const open = async () => {
    await page.locator("[name=stock-search]").fill("IMPORTED");
    await page.locator("[data-action=batches]").click();
    await expect(page.locator("#modal")).toContainText("OPENING");
  };
  expect(reads).toBe(0);
  await open();
  expect(reads).toBe(1);
  await page
    .locator("#modal tr")
    .filter({ hasText: "OPENING" })
    .getByText("Adjust", { exact: true })
    .click();
  await page.getByLabel("Reason", { exact: true }).selectOption("Recount");
  await page.getByLabel("Counted quantity").fill("26");
  await page.getByLabel("Adjustment note").fill("Shelf count verified");
  await expect(page.locator("#stock-change")).toContainText("New quantity 26");
  await interruptSave(page, "adjustments");
  await open();
  await expect(
    page.getByText("Shelf count verified", { exact: true }),
  ).toHaveCount(1);
  await expect(
    page.locator("#modal tr").filter({ hasText: "Shelf count verified" }),
  ).toContainText("Admin");
  await expect(
    page
      .locator("#modal tr")
      .filter({ hasText: "OPENING" })
      .first()
      .locator('[data-label="On hand"]'),
  ).toHaveText("26");
  await page.screenshot({
    path: "web/test-output/screenshots/stock-adjustments.png",
  });
  await page.keyboard.press("Escape");
});
