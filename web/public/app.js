import { finderUI, status } from "./finder-ui.js";
import { finderAdmin } from "./finder-admin.js";
import { indexProduct, matches } from "./search.js";
let site = 1,
  finder,
  finderTools,
  words,
  liveTimer,
  searchTimer;
import { inventorySummary } from "./inventory.js";

const $ = (s, r = document) => r.querySelector(s),
  root = $("#root"),
  modal = $("#modal");
const e = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const amount = (n) =>
  (Number(n) / 100).toLocaleString("en-PK", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
const money = (n) => "PKR " + amount(n),
  icon = (n, cls = "") =>
    `<img class="${cls}" src="/assets/icons/${n}.png" alt="">`;
let state,
  csrf = "",
  page = "Counter",
  cart = [],
  purchaseLines = [],
  requestKey = null,
  pendingSale = null,
  importFile = null,
  reportData = null,
  searchIndex = 0,
  catalogue = [],
  productById = new Map(),
  productByCode = new Map(),
  stockPage = 1,
  stockSummary,
  checkingOut = false;
function timestamp(value) {
  if (!value) return "—";
  const raw = String(value),
    date = new Date(/(?:Z|[+-]\d\d:\d\d)$/.test(raw) ? raw : raw + "+05:00");
  if (Number.isNaN(date.getTime())) return e(raw);
  return `<details class="timestamp"><summary>${e(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Karachi", dateStyle: "medium", timeStyle: "short" }).format(date))} PKT</summary><code>${e(raw)}</code></details>`;
}
function roleOptions() {
  return [
    ["Cashier", "Operator / Cashier"],
    ["Manager", "Manager"],
    ...(state.user.role === "Admin" ? [["Pharmacist", "Pharmacist"]] : []),
    ["IT", "IT"],
    ...(state.user.role === "Admin" ? [["Admin", "Admin"]] : []),
  ];
}
function productDetails(p) {
  return `<small>${e(p.brand || "Brand not recorded")} ${p.variant ? " · " + e(p.variant) : ""}</small><small>${p.prescription === 1 ? "Prescription required" : p.prescription === 0 ? "Prescription not required" : "Prescription status not recorded"}</small>`;
}
function markSearchResult() {
  const rows = [...document.querySelectorAll("[data-result]")];
  if (searchIndex >= rows.length) searchIndex = 0;
  rows.forEach((r, i) =>
    r.closest("tr").classList.toggle("selected-result", i === searchIndex),
  );
}
const signed = (qty) => (qty > 0 ? "+" + qty : String(qty));
async function showBatches(button) {
  const p = productById.get(Number(button.dataset.id));
  const { batches, adjustments } = await api(`/products/${p.id}/batches`);
  if (!button.isConnected || modal.open) return;
  const stock = table(
    [
      "Batch",
      "Expiry",
      "Received",
      "Sold",
      "Adjusted",
      "On hand",
      "Unit cost",
      "Location / status",
      "",
    ],
    batches.map((b) => [
      `${e(b.batch)}<small>#${b.id}</small>`,
      `${e(b.expiry)}${b.expiry < state.today ? '<small class="stock-alert">Expired · blocked from sale</small>' : ""}`,
      b.original_quantity,
      b.sold,
      signed(b.adjusted),
      b.expected === b.quantity
        ? b.quantity
        : `${b.quantity}<small class="stock-alert">Expected ${b.expected}</small>`,
      money(b.cost),
      `<button type="button" class="info" data-controls="${b.id}">Stock controls</button><small>${e(finder.locations.find((r) => r.id === (b.rack_id || 1))?.branch)} · ${e(b.disposition || "Available")} · ${b.reserved || 0} reserved · ${b.damaged || 0} damaged</small>`,
      `<button type="button" data-adjust="${b.id}" ${b.expected !== b.quantity ? "disabled" : ""}>Adjust</button>`,
    ]),
    "No batches received.",
  );
  const history = table(
    ["Date (PKT)", "Batch", "Change", "Reason", "Operator"],
    adjustments.map((a) => [
      timestamp(a.created),
      `${e(a.batch)} #${a.batch_id}`,
      signed(a.delta),
      `${e(a.reason)}<small>${e(a.note)}</small>`,
      e(a.operator_name),
    ]),
    "No adjustments recorded.",
  );
  modal.classList.add("batch-history");
  modal.setAttribute("aria-labelledby", "dialog-title");
  modal.innerHTML = `<div class="modal-heading"><h2 id="dialog-title">Batches: ${e(p.name)}</h2><button type="button" id="close-history" aria-label="Close">×</button></div>
    <p class="muted">On hand equals units received minus posted sales plus adjustments.</p>
    ${stock}<h3>Adjustment history</h3>${history}`;
  $("#close-history").onclick = () => modal.close();
  modal.oncancel = null;
  for (const btn of modal.querySelectorAll("[data-controls]"))
    btn.onclick = () => {
      modal.close();
      finderTools.hold(
        batches.find((x) => x.id === Number(btn.dataset.controls)),
      );
    };
  for (const btn of modal.querySelectorAll("[data-adjust]"))
    btn.onclick = () => {
      modal.close();
      adjustBatch(
        p,
        batches.find((b) => b.id === Number(btn.dataset.adjust)),
      );
    };
  modal.showModal();
}
function adjustBatch(product, batch) {
  const reasons = [
    ["Damage", "Damage"],
    ["Recount", "Recount"],
  ];
  if (batch.expiry < state.today) reasons.push(["Expiry", "Expiry"]);
  dialog(
    "Adjust stock",
    `<p class="full"><strong>${e(product.name)}</strong><br>Batch ${e(batch.batch)} #${batch.id} · Expires ${e(batch.expiry)} · ${batch.quantity} on hand</p>` +
      select("reason", "Reason", reasons) +
      field(
        "units",
        "Units to remove",
        "",
        "number",
        'required min="1" max="' + batch.quantity + '" step="1"',
      ) +
      '<label class="full">Adjustment note<textarea name="note" required maxlength="500"></textarea></label><output class="full" id="stock-change" aria-live="polite"></output>',
    retryable("/adjustments", (v) => ({
      batch_id: batch.id,
      expected_quantity: batch.quantity,
      reason: v.reason,
      note: v.note,
      delta:
        v.reason === "Recount"
          ? Number(v.units) - batch.quantity
          : -Number(v.units),
    })),
    "Record adjustment",
  );
  const reason = $("[name=reason]", modal),
    units = $("[name=units]", modal);
  function preview() {
    const count = reason.value === "Recount";
    const after = count
      ? Number(units.value)
      : batch.quantity - Number(units.value);
    $("#stock-change").textContent =
      units.value && units.validity.valid
        ? `New quantity ${after} · Change ${signed(after - batch.quantity)}`
        : "";
  }
  reason.onchange = () => {
    const count = reason.value === "Recount";
    units.parentElement.firstChild.textContent = count
      ? "Counted quantity"
      : "Units to remove";
    units.min = count ? 0 : 1;
    units.max = count ? 100000000 : batch.quantity;
    units.value = "";
    preview();
  };
  units.oninput = preview;
  if (!batch.quantity) {
    reason.value = "Recount";
    reason.onchange();
  }
}
function stockAlerts() {
  const counts = { out: 0, low: 0, expiry: 0, expired: 0 };
  for (const info of stockSummary.values())
    for (const key of Object.keys(counts)) if (info[key]) counts[key]++;
  return [
    ["out", "Out of stock"],
    ["low", "At or below reorder level"],
    ["expiry", "Expiring within 90 days"],
    ["expired", "Expired stock"],
  ]
    .map(
      ([key, label]) =>
        `<button data-stock-filter="${key}" aria-pressed="false"><strong>${counts[key]}</strong>${label}</button>`,
    )
    .join("");
}
function expiryDetails(id) {
  const { next, expiry, expired } = stockSummary.get(id);
  return [
    next ? e(next) : "—",
    expiry ? `<small>${expiry} units within 90 days</small>` : "",
    expired
      ? `<small class="stock-alert">${expired} expired units</small>`
      : "",
  ].join("");
}
function stockView() {
  const q = $("[name=stock-search]").value.trim().toLowerCase(),
    category = $("[name=stock-category]").value,
    filter = $("[name=stock-filter]").value;
  const list = state.products.filter((p) => {
    if (category && p.category !== category) return false;
    if (filter === "metadata") {
      if (p.brand && p.prescription !== null) return false;
    } else if (filter !== "all" && !stockSummary.get(p.id)[filter])
      return false;
    return [p.name, p.sku, p.barcode, p.brand, p.variant].some((v) =>
      (v || "").toLowerCase().includes(q),
    );
  });
  for (const button of document.querySelectorAll("[data-stock-filter]"))
    button.setAttribute(
      "aria-pressed",
      String(filter === button.dataset.stockFilter),
    );
  const pages = Math.max(1, Math.ceil(list.length / 25));
  stockPage = Math.min(stockPage, pages);
  $("#stock-results").innerHTML =
    `<p>${list.length} medicines · Page ${stockPage} of ${pages}</p>` +
    table(
      [
        "Medicine / SKU",
        "Category",
        "Sellable / all units",
        "Next expiry",
        "Price",
        "Actions",
      ],
      list
        .slice((stockPage - 1) * 25, stockPage * 25)
        .map((p) => [
          `${e(p.name)}<small>${e(p.sku)} · ${e(p.barcode || "No barcode")}</small>${productDetails(p)}`,
          e(p.category),
          `${p.sellable} / ${p.stock}${p.sellable <= p.reorder ? '<small class="stock-alert">Low stock</small>' : ""}`,
          expiryDetails(p.id),
          money(p.price),
          `<button data-action="medicine" data-id="${p.id}">Edit</button> <button data-action="batches" data-id="${p.id}">Batches</button>`,
        ]),
    ) +
    `<div class="toolbar"><button id="stock-prev" ${stockPage <= 1 ? "disabled" : ""}>Previous</button><button id="stock-next" ${stockPage >= pages ? "disabled" : ""}>Next</button></div>`;
  $("#stock-prev").onclick = () => {
    stockPage--;
    stockView();
  };
  $("#stock-next").onclick = () => {
    stockPage++;
    stockView();
  };
}
function auditDetail(a) {
  const links = {
    "Save product": ["Stock", "Medicine"],
    "Create Customer": ["Customers", "Customer"],
    "Create Supplier": ["Suppliers", "Supplier"],
    Sale: ["Sales", "Receipt"],
    "Void sale": ["Sales", "Receipt"],
    Purchase: ["Purchases", "Vendor bill"],
  };
  const ref = links[a.action];
  return ref && /^\d+$/.test(a.detail)
    ? state.permissions.business
      ? `<button data-page="${ref[0]}">${ref[1]} #${e(a.detail)}</button>`
      : `${ref[1]} #${e(a.detail)}`
    : e(a.detail);
}
function notice(message) {
  $("#notices").textContent = message;
  setTimeout(() => {
    $("#notices").textContent = "";
  }, 6000);
}
async function api(path, data) {
  const res = await fetch("/api" + path, {
    method: data === undefined ? "GET" : "POST",
    headers:
      data === undefined
        ? {}
        : { "Content-Type": "application/json", "X-CSRF-Token": csrf },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  let body;
  try {
    body = await res.json();
  } catch {
    throw Error("The server response was interrupted.");
  }
  if (!res.ok) {
    if (res.status === 401) {
      csrf = "";
      await loginScreen();
    }
    throw Object.assign(Error(body.error || "Request failed"), {
      status: res.status,
    });
  }
  return body;
}
function table(headers, data, empty = "No records yet.") {
  return `<div class="table-wrap"><table><thead><tr>${headers.map((h) => `<th>${e(h)}</th>`).join("")}</tr></thead><tbody>${data.length ? data.map((row) => `<tr>${row.map((v, i) => `<td data-label="${e(headers[i])}">${v}</td>`).join("")}</tr>`).join("") : `<tr><td colspan="${headers.length}" class="empty">${e(empty)}</td></tr>`}</tbody></table></div>`;
}
function field(name, label, value = "", type = "text", extra = "") {
  return `<label>${e(label)}<input name="${e(name)}" type="${type}" value="${e(value)}" ${extra}></label>`;
}
function select(name, label, options, value = "") {
  return `<label>${e(label)}<select name="${name}" aria-label="${e(label)}">${options.map(([v, l]) => `<option value="${e(v)}" ${String(v) === String(value) ? "selected" : ""}>${e(l)}</option>`).join("")}</select></label>`;
}
const productOptions = () =>
  state.products.map((p) => [p.id, `${p.name} · ${p.sku}`]);
const partyOptions = (kind) =>
  state.parties
    .filter((p) => p.kind === kind && p.active)
    .map((p) => [p.id, p.name]);
// Keep the submitted values and key together until the server confirms the write.
function retryable(path, build = (values) => values) {
  let pending;
  return async (values) => {
    if (!pending)
      pending = structuredClone({
        ...build(values),
        request_key: crypto.randomUUID(),
      });
    const form = $("#dialog-form"),
      grid = $(".form-grid", form);
    grid.inert = true;
    const submit = $("button[type=submit]", form);
    const close = $("#close-dialog"),
      cancel = $("#cancel-dialog");
    close.disabled = cancel.disabled = true;
    modal.oncancel = (ev) => ev.preventDefault();
    try {
      return await api(path, pending);
    } catch (error) {
      if (error.status === 401) {
        modal.close();
        throw error;
      }
      if (error.status >= 400 && error.status < 500 && error.status !== 408) {
        pending = null;
        grid.inert = false;
        submit.textContent = submit.dataset.originalLabel;
        modal.oncancel = null;
        close.disabled = cancel.disabled = false;
        throw error;
      }
      submit.textContent = "Retry same save";
      close.disabled = cancel.disabled = false;
      const abandon = () =>
        confirm(
          "This save may have completed. Close and check the records before entering it again?",
        );
      modal.oncancel = (ev) => {
        if (!abandon()) ev.preventDefault();
      };
      close.onclick = cancel.onclick = () => {
        if (abandon()) modal.close();
      };
      throw Error(
        "Save not confirmed. Retry the same save to check it without posting twice.",
      );
    }
  };
}
function dialog(title, content, submit, label = "Save") {
  modal.classList.remove("batch-history");
  modal.oncancel = null;
  modal.setAttribute("aria-labelledby", "dialog-title");
  modal.innerHTML = `<div class="modal-heading"><h2 id="dialog-title">${e(title)}</h2><button type="button" id="close-dialog" aria-label="Close">×</button></div><form id="dialog-form"><div class="form-grid">${content}</div><p class="error hidden" id="dialog-error" role="alert"></p><div class="actions"><button type="button" id="cancel-dialog">Cancel</button><button class="primary" type="submit">${e(label)}</button></div></form>`;
  $("#close-dialog").onclick = $("#cancel-dialog").onclick = () =>
    modal.close();
  $("#dialog-form").onsubmit = async (event) => {
    event.preventDefault();
    const button = $("button[type=submit]", event.target);
    if (button.disabled) return;
    button.disabled = true;
    button.dataset.originalLabel = label;
    try {
      await submit(Object.fromEntries(new FormData(event.target)));
      modal.close();
      if (state && csrf) {
        try {
          await refresh();
        } catch {
          return notice(
            "Saved. Refresh records before entering another transaction.",
          );
        }
      }
      notice("Saved successfully");
    } catch (err) {
      $("#dialog-error").textContent = err.message;
      $("#dialog-error").classList.remove("hidden");
    } finally {
      button.disabled = false;
    }
  };
  $("[name=prescription]", modal)?.setAttribute("required", "");
  modal.showModal();
}
async function loginScreen() {
  const status = await api("/status");
  state = null;
  const setup = !status.configured;
  root.innerHTML = `<section class="login"><img src="/assets/pharmacy-icon.png" alt="Medicine capsule"><h1>${setup ? "Welcome to your pharmacy" : "Welcome back"}</h1><p class="muted">${setup ? "Set up your pharmacy Admin account. Enter your private setup token, then choose a username and a password with at least 10 characters. You will use this username and password to sign in. Medicines and opening stock can be imported after setup." : "Sign in to manage your counter and pharmacy."}</p><form id="login-form">${setup ? field("token", "Private setup token", "", "password", 'required autocomplete="off"') : ""}${field("username", "Username", "", "text", 'required autocomplete="username" maxlength="100"')}${field("password", "Password", "", "password", `required autocomplete="${setup ? "new-password" : "current-password"}" ${setup ? 'minlength="10"' : ""} maxlength="200"`)}<p id="login-error" class="error hidden" role="alert"></p><button type="submit" class="primary">${setup ? "Create Admin account" : "Sign in"}</button></form><p class="muted"><small>Pharmacy Web · English · PKR</small></p></section>`;
  $("#login-form").onsubmit = async (ev) => {
    ev.preventDefault();
    const b = $("button", ev.target);
    b.disabled = true;
    try {
      const values = Object.fromEntries(new FormData(ev.target));
      if (setup) {
        await api("/setup", values);
        notice("Admin created. Sign in to continue.");
        await loginScreen();
      } else {
        const data = await api("/login", values);
        csrf = data.csrf;
        page = "Counter";
        await refresh();
      }
    } catch (err) {
      const target = $("#login-error");
      if (target) {
        target.textContent = err.message;
        target.classList.remove("hidden");
      }
    } finally {
      b.disabled = false;
    }
  };
}
async function refresh() {
  state = await api(site === 1 ? "/state" : "/state?branch_id=" + site);
  productById = new Map();
  productByCode = new Map();
  catalogue = state.products.map((p) => {
    productById.set(p.id, p);
    for (const code of [p.sku, p.barcode]) {
      if (code && !productByCode.has(code.toLowerCase()))
        productByCode.set(code.toLowerCase(), p);
    }
    return indexProduct(p);
  });
  words = new Set(
    catalogue.flatMap((entry) =>
      entry.search.split(/\s+/).filter((w) => w.length >= 4),
    ),
  );
  if (state.finder) {
    const context = {
      state,
      e,
      api,
      money,
      notice,
      refresh,
      table,
      dialog,
      field,
      select,
      fileBase64,
      cartAdd: addCart,
      acceptStock: (p) => {
        const item = productById.get(p.id);
        if (item.price !== p.price)
          throw Error("Price changed. Refresh the cart.");
        item.sellable = p.sellable;
      },
      chooseSite: async (id) => {
        if (cart.length || pendingSale)
          throw Error("Complete or clear the cart before switching branches");
        const previous = site;
        site = id;
        try {
          await refresh();
        } catch (err) {
          site = previous;
          throw err;
        }
      },
      addApproved: async (review) => {
        editable();
        if (
          cart.some(
            (l) =>
              [review.requested_id, review.replacement_id].includes(
                l.product_id,
              ) || l.requested_id === review.requested_id,
          )
        )
          throw Error(
            "Remove those medicines from the cart before adding the approved line",
          );
        const item = productById.get(review.replacement_id);
        if (item.price !== review.replacement_price)
          throw Error("Price changed. Refresh records.");
        cart.push({
          product_id: review.replacement_id,
          quantity: review.quantity,
          requested_id: review.requested_id,
          approval_id: review.id,
          expected_price: item.price,
        });
        cartView();
      },
    };
    finder = finderUI(context);
    finderTools = finderAdmin(context, finder);
  }
  render();
}
function render() {
  const admin = state.permissions.business,
    p = state.profile;
  const pages = admin
    ? [
        "Counter",
        "Stock",
        "Purchases",
        "Sales",
        "Customers",
        "Suppliers",
        "Expenses",
        "Reports",
        ...(state.permissions.technical ? ["Administration"] : []),
      ]
    : state.permissions.technical
      ? ["Administration"]
      : ["Counter", "Sales", "Customers"];
  if (admin || state.user.role === "Pharmacist") pages.push("Medicine master");
  if (admin) pages.push("Medicine reports");
  if (!pages.includes(page)) page = pages[0];
  root.innerHTML = `<header><div class="app-identity"><img src="/assets/pharmacy-icon.png" alt="Medicine capsule"><span>Pharmacy</span></div><div class="company"><img src="${e(p.logo || "/assets/company-default.png")}" alt="Company logo"><div><strong>${e(p.name || "Your Pharmacy")}</strong><small>${e(p.tagline || "Your health, our care")}</small></div></div><div class="account">${e(state.user.username)} · ${e(state.user.role)}<br><button data-action="password">Password</button><button data-action="logout">Sign out</button></div></header><nav aria-label="Main navigation">${pages.map((n) => `<button data-page="${n}" class="${page === n ? "active" : ""}" ${page === n ? 'aria-current="page"' : ""}>${n}</button>`).join("")}</nav><section class="workspace"><div class="intro"><div><h1>${e(page === "Counter" ? "Sales counter" : page)}</h1><p class="muted">${e({ Counter: "Scan a barcode or search by medicine, brand or SKU.", Stock: "Counts cover all medicines. Select a count to filter the list.", Purchases: "Receive stock and keep vendor bills together.", Sales: "Review and reprint your latest 200 sales.", Customers: "Keep customer accounts and receivables in view.", Suppliers: "Manage vendors and outstanding payables.", Expenses: "Record operating costs with a clear audit trail.", Reports: "Understand your sales, costs and recorded cash movement.", Administration: "Manage your company, team and business data." }[page])}</p></div><div class="tag">${e(state.today)} · PKR</div></div><div id="page-content"></div></section><footer class="foot">Pharmacy Web · Shared online database · <button data-action="refresh">Refresh records</button></footer>`;
  renderPage();
}
function renderPage() {
  clearInterval(liveTimer);
  clearTimeout(searchTimer);
  const node = $("#page-content");
  if (page === "Medicine master") return finderTools.master(node);
  if (page === "Medicine reports") return finderTools.reports(node);
  if (page === "Counter") {
    searchIndex = 0;
    node.innerHTML = `<div class="counter"><section><h2>Smart medicine finder</h2><form id="search-form" class="search"><label class="muted" for="search">Use ↑ ↓ to select, Tab for quantity and Enter to add</label><input id="search" placeholder="Search or scan a medicine…" autocomplete="off"></form><div id="medicines"></div></section><aside class="cart" id="current-sale"><h2>Current sale <small id="cart-count"></small></h2>${select("customer", "Customer", [["", "Walk-in customer"], ...partyOptions("Customer")])}<div class="cart-lines" id="cart-lines"></div><div class="payment"><div class="pair"><span>Subtotal</span><strong id="subtotal"></strong></div><div class="two">${field("discount", "Discount (PKR)", "0", "number", 'min="0" step="0.01"')}${field("tender", "Cash received (PKR)", "0", "number", 'min="0" step="0.01"')}</div><button data-action="exact-cash">Exact cash</button><p id="payment-validation" class="error hidden" role="alert"></p><div class="pair total"><span>Total</span><span id="total"></span></div><div class="pair"><span>Change / balance</span><strong id="change"></strong></div><p class="error hidden" id="checkout-error" role="alert"></p><button class="primary" data-action="checkout">${icon("credit-card-white")} Complete sale · F5</button><button data-action="clear-cart">Clear cart</button></div></aside></div><a href="#current-sale" id="mobile-cart-link" class="button primary hidden">Review sale</a>`;
    $(".intro p").innerHTML =
      `<span class="shortcuts"><span><kbd>F2</kbd> Search</span><span><kbd>F3</kbd> Cash received</span><span><kbd>F4</kbd> Exact cash</span><span><kbd>F5</kbd> Complete sale</span><span><kbd>F6</kbd> Compare</span></span>`;
    $("#search").setAttribute("aria-keyshortcuts", "F2");
    $("[name=tender]").setAttribute("aria-keyshortcuts", "F3");
    $("[data-action=exact-cash]").setAttribute("aria-keyshortcuts", "F4");
    $("[data-action=checkout]").setAttribute("aria-keyshortcuts", "F5");
    finder.controls();
    liveTimer = setInterval(checkAvailability, 10000);
    $("#search").oninput = () => {
      finder.dismiss();
      searchIndex = 0;
      medicineTable();
      clearTimeout(searchTimer);
      const results = document.querySelectorAll("[data-result]");
      const exact = productByCode.get($("#search").value.trim().toLowerCase());
      const selected =
        exact ||
        (results.length === 1
          ? productById.get(Number(results[0].dataset.result))
          : null);
      if (selected && Number(selected.sellable) === 0)
        searchTimer = setTimeout(
          () => finder.compare(selected.id, 1, true),
          350,
        );
    };
    $("#search").onkeydown = (ev) => {
      if (ev.key === "F6" || ev.key === "Enter") clearTimeout(searchTimer);
      const results = [...document.querySelectorAll("[data-result]")];
      if (ev.key === "F6" && results[searchIndex]) {
        ev.preventDefault();
        const target = results[searchIndex];
        finder.compare(
          Number(target.dataset.result),
          Number(target.querySelector("input").value),
          true,
        );
      }
      if (["ArrowDown", "ArrowUp"].includes(ev.key)) {
        ev.preventDefault();
        searchIndex = Math.max(
          0,
          Math.min(
            results.length - 1,
            searchIndex + (ev.key === "ArrowDown" ? 1 : -1),
          ),
        );
        markSearchResult();
        results[searchIndex]
          ?.closest("tr")
          .scrollIntoView({ block: "nearest" });
      }
      if (ev.key === "Tab" && !ev.shiftKey && results[searchIndex]) {
        ev.preventDefault();
        results[searchIndex].querySelector("input").focus();
      }
    };
    $("#search-form").onsubmit = (ev) => {
      ev.preventDefault();
      clearTimeout(searchTimer);
      const q = $("#search").value.trim().toLowerCase(),
        found = productByCode.get(q);
      if (found && searchIndex === 0) {
        if (Number(found.sellable) <= 0) finder.compare(found.id, 1, true);
        else if (finder.filters().form || finder.filters().strength) {
          if (
            document.querySelector("[data-result]")?.dataset.result ===
            String(found.id)
          )
            addCart(found.id);
          else notice("Scanned item is outside the current filters");
        } else addCart(found.id);
      } else {
        const result = document.querySelectorAll("[data-result]")[searchIndex];
        if (result)
          addCart(
            Number(result.dataset.result),
            Number(result.querySelector("input").value),
          );
      }
    };
    for (const name of ["discount", "tender"])
      $(`[name=${name}]`).oninput = totals;
    $("[name=customer]").onchange = totals;
    if (pendingSale) {
      $("[name=discount]").value = pendingSale.discount;
      $("[name=tender]").value = pendingSale.tender;
      $("[name=customer]").value = pendingSale.customer_id || "";
    }
    medicineTable();
    cartView();
    if (matchMedia("(pointer: fine)").matches)
      $("#search").focus({ preventScroll: true });
    return;
  }
  if (page === "Stock") {
    stockSummary = inventorySummary(state.products);
    node.innerHTML = `<div class="stock-alerts" role="group" aria-label="Medicine counts across all stock">${stockAlerts()}</div><div class="toolbar"><button class="primary" data-action="medicine">Add medicine</button><button data-action="import">Import Excel</button><a class="button" href="/api/import/template">Download Excel template</a></div><div class="toolbar">${field("stock-search", "Search stock (name, SKU, barcode, brand)", "", "search")}${select("stock-category", "Category", [["", "All categories"], ...[...new Set(state.products.map((p) => p.category))].map((c) => [c, c])])}${select(
      "stock-filter",
      "Show",
      [
        ["all", "All stock"],
        ["low", "Low stock"],
        ["out", "Out of stock"],
        ["expiry", "Expires within 90 days"],
        ["expired", "Expired batches"],
        ["metadata", "Missing product details"],
      ],
    )}</div><div id="stock-results"></div>`;
    node
      .querySelector(".toolbar")
      .insertAdjacentHTML(
        "beforeend",
        finder.picker() + '<button id="new-rack">Add rack</button>',
      );
    finder.initSite();
    $("#new-rack").onclick = finderTools.location;
    stockPage = 1;
    for (const button of node.querySelectorAll("[data-stock-filter]"))
      button.onclick = () => {
        const filter = $("[name=stock-filter]");
        filter.value =
          filter.value === button.dataset.stockFilter
            ? "all"
            : button.dataset.stockFilter;
        stockPage = 1;
        stockView();
      };
    for (const input of node.querySelectorAll("input,select"))
      input.oninput = () => {
        stockPage = 1;
        stockView();
      };
    stockView();
  }
  if (page === "Purchases") {
    node.innerHTML = `<div class="toolbar"><button class="primary" data-action="purchase">New vendor bill</button><button data-action="party" data-kind="Supplier">Add supplier</button></div>${table(
      [
        "Bill",
        "Date",
        "Supplier",
        "Vendor reference",
        "Total",
        "Paid",
        "Balance",
        "",
      ],
      state.purchases.map((p) => [
        p.id,
        timestamp(p.created),
        e(p.supplier),
        e(p.reference),
        money(p.total),
        money(p.paid),
        money(p.total - p.paid),
        `<a class="button" target="_blank" rel="noopener" href="/print/purchase/${p.id}">Print A4</a>`,
      ]),
    )}`;
  }
  if (page === "Sales") {
    node.innerHTML =
      `<button class="primary" data-page="Counter" aria-keyshortcuts="F2">Back to counter · F2</button>` +
      table(
        ["Receipt", "Date", "Customer", "Total", "Paid", "Status", "Actions"],
        state.sales.map((s) => [
          s.id,
          timestamp(s.created),
          e(s.customer || "Walk-in"),
          money(s.total),
          money(s.paid),
          e(s.status),
          `<a class="button" target="_blank" rel="noopener" href="/print/sale/${s.id}?size=80">Print</a> ${state.permissions.business && s.status === "Posted" && s.created.slice(0, 10) === state.today ? `<button class="danger" data-action="void" data-id="${s.id}">Cancel sale</button>` : ""}`,
        ]),
      );
  }
  if (page === "Customers" || page === "Suppliers") {
    const kind = page === "Customers" ? "Customer" : "Supplier";
    node.innerHTML = `<button class="primary" data-action="party" data-kind="${kind}">Add ${kind.toLowerCase()}</button><p class="muted">Archived records retain statements and history and cannot be selected for new transactions.</p>${table(
      ["Name", "Phone", "Address", "Outstanding", ""],
      state.parties
        .filter((p) => p.kind === kind)
        .map((p) => [
          `${e(p.name)}${!p.active ? "<small>Archived</small>" : ""}`,
          e(p.phone),
          e(p.address),
          money(p.balance),
          `<button data-action="edit-party" data-id="${p.id}">Edit</button> ` +
            (state.permissions.business
              ? `<button data-action="archive-party" data-id="${p.id}">${p.active ? "Archive" : "Restore"}</button> <button data-action="payment" data-id="${p.id}">Record payment</button> <a class="button" href="/print/statement/${p.id}" target="_blank" rel="noopener">Statement</a>`
              : ""),
        ]),
    )}`;
  }
  if (page === "Expenses")
    node.innerHTML = `<button class="primary" data-action="expense">Record expense</button>${table(
      ["Date", "Category", "Note", "Amount"],
      state.expenses.map((v) => [
        timestamp(v.created),
        e(v.category),
        e(v.note),
        money(v.amount),
      ]),
    )}`;
  if (page === "Reports") {
    node.innerHTML = `<form id="report-form" class="toolbar">${field("from", "From", state.today.slice(0, 8) + "01", "date", "required")}${field("to", "To", state.today, "date", "required")}<button class="primary" type="submit">Generate report</button></form><div id="report-result" class="muted">Choose a date range to view the financial report.</div>`;
    let reportRequest = 0;
    $("#report-form").oninput = () => {
      reportRequest++;
      reportData = null;
      $("#report-result").textContent = "Dates changed. Generate a new report.";
    };
    $("#report-form").onsubmit = async (ev) => {
      ev.preventDefault();
      try {
        const v = Object.fromEntries(new FormData(ev.target)),
          request = ++reportRequest;
        reportData = null;
        $("#report-result").textContent = "Loading report…";
        if (v.from > v.to)
          throw Error("From date must be on or before To date");
        const result = await api(`/report?from=${v.from}&to=${v.to}`);
        if (request !== reportRequest) return;
        reportData = result;
        $("#report-result").innerHTML =
          `<p><strong>Report: ${e(v.from)} to ${e(v.to)} · PKT</strong></p><div class="stats">${[
            ["Sales revenue", "revenue"],
            ["Cost of goods", "cogs"],
            ["Expenses", "expenses"],
            ["Operating result", "profit"],
            ["Recorded cash movement", "cash"],
          ]
            .map(
              ([l, k]) =>
                `<div class="stat">${e(l)}<strong>${money(reportData[k])}</strong></div>`,
            )
            .join(
              "",
            )}</div><p class="muted">Cash movement = sale payments + customer collections − vendor payments − purchase payments − expenses. Opening cash is excluded.</p><a class="button" target="_blank" rel="noopener" href="/print/report/0?from=${v.from}&to=${v.to}">Print A4 / Save PDF</a>`;
      } catch (err) {
        reportData = null;
        $("#report-result").textContent = err.message;
      }
    };
  }
  if (page === "Administration")
    node.innerHTML = `<div class="toolbar"><button class="primary" data-action="profile">Company profile & logo</button><button data-action="user">Add team member</button><a class="button" href="/api/backup">Download database backup</a>${state.permissions.restore ? '<button data-action="restore">Restore backup</button>' : ""}</div><p class="muted">Backups contain private business data and password hashes. Keep downloads in a secure location.</p><h2>Team</h2>${table(
      ["Username", "Role", "Active", "Actions"],
      state.users.map((u) => [
        e(u.username),
        e(u.role),
        u.active ? "Yes" : "No",
        state.user.role === "Admin" || !["Admin", "Pharmacist"].includes(u.role)
          ? `<button data-action="edit-user" data-id="${u.id}">Manage</button>`
          : "Admin managed",
      ]),
    )}<h2>Safety backups before changes</h2>${table(
      ["Date", ""],
      state.safetyBackups.map((b) => [
        timestamp(b.created),
        `<a href="/api/backup/safety/${b.id}" class="button">Download</a>`,
      ]),
    )}<h2>Recent activity</h2>${table(
      ["Date (PKT)", "User", "Action", "Detail"],
      state.audit.map((a) => [
        timestamp(a.created),
        e(a.username || (a.user_id ? `Account #${a.user_id}` : "System")),
        e(a.action),
        auditDetail(a),
      ]),
    )}`;
}
const resultSize = 40;
function medicineTable(limit = resultSize) {
  const q = $("#search").value.trim().toLowerCase();
  const exact = productByCode.get(q);
  const { list, more } = matches(catalogue, q, exact, finder.filters(), limit);
  finder.searched(q, list, words);
  $("#medicines").innerHTML = table(
    ["Medicine", "Available", "Price", ""],
    list.map((p) => [
      `${icon("pill", "pill-icon")} <strong>${e(p.name)}</strong><small>${e(p.sku)} · ${e(p.category || "Medicine")}</small>${productDetails(p)}<small>${e(p.spec?.composition)} ${e(p.spec?.manufacturer)} ${e(p.spec?.form)}</small><button class="compare-link" data-compare="${p.id}">Compare · F6</button>`,
      status(p),
      money(p.price),
      `<div class="search-add" data-result="${p.id}"><input type="number" min="1" max="${p.sellable}" step="1" value="1" aria-label="Add quantity for ${e(p.name)}"><button class="primary" data-action="add" data-id="${p.id}" >${Number(p.sellable) > 0 ? "+ Add" : "Check alternatives"}</button></div>`,
    ]),
    "No medicines found. Admin or Manager can add medicines and receive stock.",
  );
  if (more) {
    const next = document.createElement("button");
    next.textContent = "Show more medicines";
    next.onclick = () => {
      searchIndex = limit;
      medicineTable(limit + resultSize);
      document.querySelectorAll("[data-result] input")[searchIndex]?.focus();
    };
    $("#medicines").append(next);
  }
  for (const input of document.querySelectorAll("[data-result] input"))
    input.onkeydown = (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        addCart(
          Number(input.closest("[data-result]").dataset.result),
          Number(input.value),
        );
      }
    };
  for (const b of document.querySelectorAll("[data-compare]"))
    b.onclick = () => {
      clearTimeout(searchTimer);
      finder.compare(
        Number(b.dataset.compare),
        Number(b.closest("tr").querySelector("input").value),
        true,
      );
    };
  for (const input of document.querySelectorAll("[data-result] input"))
    input.oninput = () => {
      const p = productById.get(
        Number(input.closest("[data-result]").dataset.result),
      );
      clearTimeout(searchTimer);
      if (Number(input.value) > Number(p.sellable))
        searchTimer = setTimeout(
          () => finder.compare(p.id, Number(input.value), true),
          250,
        );
    };
  markSearchResult();
}
async function checkAvailability() {
  if (document.hidden || !state || !$("#medicines") || pendingSale) return;
  finder
    .refreshPanel()
    .catch(() => notice("Refresh comparison to check current stock."));
  const ids = [...document.querySelectorAll("[data-result]")]
    .map((n) => n.dataset.result)
    .slice(0, 100);
  if (!ids.length) return;
  const active = state;
  try {
    const updated = await api(
      "/finder/availability?branch_id=" + site + "&ids=" + ids.join(","),
    );
    if (active !== state || !$("#medicines")) return;
    for (const item of updated) {
      const p = productById.get(item.id);
      if (p.price !== item.price) {
        notice("Price changed. Refresh records before checkout.");
        continue;
      }
      p.sellable = item.sellable;
      const row = document.querySelector('[data-result="' + item.id + '"]');
      if (row) {
        row.closest("tr").cells[1].innerHTML = status(p);
        row.querySelector("input").max = p.sellable;
        row.querySelector("button").textContent =
          Number(p.sellable) > 0 ? "+ Add" : "Check alternatives";
      }
    }
  } catch {
    notice("Cannot refresh availability. Check connection.");
  }
}
function editable() {
  if (pendingSale)
    throw Error(
      "Checkout result is pending. Retry Complete sale before editing this cart.",
    );
  requestKey = null;
}
function addCart(id, quantity = 1) {
  try {
    editable();
    const p = productById.get(id),
      line = cart.find((l) => l.product_id === id),
      q = (line?.quantity || 0) + quantity;
    if (!Number.isInteger(quantity) || quantity < 1)
      throw Error("Enter a positive whole quantity");
    if (cart.some((l) => l.requested_id === id))
      throw Error("Remove the approved replacement first.");
    if (line?.approval_id)
      throw Error("Approved quantity is fixed. Request another review.");
    if (q > p.sellable) {
      finder.compare(id, q, true);
      return;
    }
    const term = $("#search").value.trim() || p.name;
    api("/finder/events", {
      term: term.slice(0, 160),
      product_id: id,
      branch_id: site,
      unavailable: false,
    }).catch(() => {});
    if (line) line.quantity = q;
    else cart.push({ product_id: id, quantity, expected_price: p.price });
    cartView();
    finder.dismiss();
    $("#search").value = "";
    searchIndex = 0;
    medicineTable();
    $("#search").focus();
  } catch (err) {
    notice(err.message);
  }
}
function resetSale() {
  cart = [];
  requestKey = null;
  pendingSale = null;
  if (!$("#cart-lines")) return;
  $("[name=customer]").value = "";
  $("[name=discount]").value = "0";
  $("[name=tender]").value = "0";
  $("#checkout-error").classList.add("hidden");
  cartView();
  $("#search").focus();
}
function cartView() {
  if (!$("#cart-lines")) return;
  $("#cart-count").textContent = `(${cart.length})`;
  $("#mobile-cart-link").textContent = `Review sale (${cart.length})`;
  $("#mobile-cart-link").classList.toggle("hidden", cart.length === 0);
  $("#cart-lines").innerHTML = cart.length
    ? cart
        .map((l) => {
          const p = productById.get(l.product_id);
          return `<div class="cart-line"><div><strong>${e(p?.name || "Unavailable medicine")}</strong>${l.approval_id ? `<small>Approved #${l.approval_id} for ${e(productById.get(l.requested_id)?.name)} · fixed quantity</small>` : ""}<small>${money(p?.price || 0)} per unit</small></div><strong>${money((p?.price || 0) * l.quantity)}</strong><div class="quantity"><button data-action="quantity" data-id="${l.product_id}" data-step="-1" aria-label="Decrease quantity">−</button><input aria-label="Quantity for ${e(p?.name)}" data-quantity="${l.product_id}" ${l.approval_id ? "readonly" : ""} type="number" min="1" step="1" value="${l.quantity}"><button data-action="quantity" data-id="${l.product_id}" data-step="1" aria-label="Increase quantity">+</button><button class="remove" data-action="remove" data-id="${l.product_id}">Remove</button></div></div>`;
        })
        .join("")
    : '<div class="empty"><img src="/assets/icons/pill.png" alt=""><p>Your cart is ready.<br>Add a medicine to begin.</p></div>';
  for (const input of document.querySelectorAll("[data-quantity]"))
    input.onchange = () => {
      try {
        editable();
        const q = Number(input.value),
          id = Number(input.dataset.quantity),
          p = productById.get(id);
        if (cart.find((l) => l.product_id === id)?.approval_id)
          throw Error("Approved quantity is fixed");
        if (q > p.sellable) finder.compare(id, q, true);
        if (!Number.isInteger(q) || q < 1 || q > p.sellable)
          throw Error("Enter a whole quantity within available stock");
        cart.find((l) => l.product_id === id).quantity = q;
        cartView();
      } catch (err) {
        notice(err.message);
        cartView();
      }
    };
  totals();
}
function totals() {
  const subtotal = cart.reduce(
    (sum, l) => sum + (productById.get(l.product_id)?.price || 0) * l.quantity,
    0,
  );
  const parse = (value) =>
    /^\d+(\.\d{1,2})?$/.test(value) ? Math.round(Number(value) * 100) : NaN;
  const discount = parse($("[name=discount]").value),
    tender = parse($("[name=tender]").value);
  let error = "";
  if (!Number.isFinite(discount) || discount > subtotal)
    error =
      "Discount must be between zero and the subtotal, with up to two decimal places.";
  else if (!Number.isFinite(tender))
    error =
      "Enter cash received as zero or a positive amount, with up to two decimal places.";
  const total = error ? null : subtotal - discount;
  if (!error && cart.length && !$("[name=customer]").value && tender < total)
    error = "Enter cash received for this walk-in sale, or use Exact cash.";
  for (const control of document.querySelectorAll(
    "[name=discount],[name=tender],[name=customer],[data-action=exact-cash]",
  ))
    control.disabled = !!pendingSale;
  $("#subtotal").textContent = money(subtotal);
  $("#total").textContent = total === null ? "—" : money(total);
  $("#change").textContent =
    total === null || !Number.isFinite(tender)
      ? "—"
      : tender >= total
        ? money(tender - total) + " change"
        : money(total - tender) + " due";
  $("#payment-validation").textContent = error;
  $("#payment-validation").classList.toggle("hidden", !error);
  $("[data-action=checkout]").disabled =
    checkingOut || (!pendingSale && (!cart.length || !!error));
  return { subtotal, total, error };
}
async function fileBase64(file) {
  if (!file || file.size > 5 * 1024 * 1024)
    throw Error("Select a file up to 5 MB");
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(Error("Could not read file"));
    r.readAsDataURL(file);
  });
}
async function checkout() {
  if (checkingOut) return;
  if (!cart.length && !pendingSale) throw Error("Add a medicine first");
  if (!pendingSale) {
    const summary = totals();
    if (summary.error) throw Error(summary.error);
    requestKey = requestKey || crypto.randomUUID();
    pendingSale = {
      request_key: requestKey,
      branch_id: site,
      expected_subtotal: summary.subtotal,
      lines: cart.map((l) => ({ ...l })),
      customer_id: $("[name=customer]").value || null,
      discount: $("[name=discount]").value,
      tender: $("[name=tender]").value,
    };
  }
  checkingOut = true;
  totals();
  let result;
  try {
    result = await api("/sales", pendingSale);
  } catch (err) {
    const target = $("#checkout-error");
    if (target) {
      target.textContent =
        err.message +
        (!err.status || err.status >= 500
          ? " Select Complete sale again to safely check this payment. Do not create another sale."
          : " Correct the highlighted details and try again.");
      target.classList.remove("hidden");
    }
    if (err.status >= 400 && err.status < 500 && err.status !== 401) {
      pendingSale = null;
      requestKey = null;
    }
    throw err;
  } finally {
    checkingOut = false;
    if ($("#subtotal")) totals();
  }
  // The sale is confirmed. A failed follow-up read must never invite another charge.
  resetSale();
  page = "Sales";
  render();
  $("#page-content").innerHTML =
    `<p role="status">Sale #${e(result.id)} completed. Refreshing records…</p>`;
  const receipt = `/print/sale/${result.id}?size=80`;
  try {
    await refresh();
    notice("Sale completed. Open Sales to print the receipt.");
    $(`a[href="${receipt}"]`)?.focus();
  } catch {
    const content = $("#page-content");
    if (!content || page !== "Sales")
      return notice("Sale completed. Refresh records to view the receipt.");
    content.innerHTML = `<p role="status">Sale #${e(result.id)} completed. Records could not refresh. Do not repeat this sale.</p>
      <a class="button" target="_blank" rel="noopener" href="${receipt}">Print receipt</a>
      <button data-action="refresh">Retry refresh</button>`;
  }
}
const actions = {
  refresh: () => {
    if (pendingSale)
      throw Error("Retry the pending checkout before refreshing");
    return refresh();
  },
  add: (b) =>
    addCart(
      Number(b.dataset.id),
      Number(b.closest("[data-result]").querySelector("input").value),
    ),
  "exact-cash": () => {
    editable();
    const t = totals();
    if (t.total === null) throw Error("Correct the discount first");
    $("[name=tender]").value = (t.total / 100).toFixed(2);
    totals();
  },
  "edit-party": (b) => {
    const p = state.parties.find((p) => p.id === Number(b.dataset.id));
    dialog(
      "Edit " + p.kind.toLowerCase(),
      field("name", "Name", p.name, "text", "required maxlength=250") +
        field("phone", "Phone", p.phone, "tel", "maxlength=100") +
        field("address", "Address", p.address, "text", "maxlength=1000"),
      (v) => api(`/parties/${p.id}`, v),
    );
  },
  "archive-party": async (b) => {
    const p = state.parties.find((p) => p.id === Number(b.dataset.id));
    if (
      confirm(
        `${p.active ? "Archive" : "Restore"} ${p.name}? Transaction history and balances are preserved.`,
      )
    ) {
      await api(`/parties/${p.id}`, { active: p.active ? 0 : 1 });
      await refresh();
    }
  },
  "edit-user": (b) => {
    const u = state.users.find((u) => u.id === Number(b.dataset.id));
    dialog(
      "Manage account",
      field(
        "username",
        "Username",
        u.username,
        "text",
        "required maxlength=100",
      ) +
        select("role", "Role", roleOptions(), u.role) +
        select(
          "active",
          "Account status",
          [
            [1, "Active"],
            [0, "Inactive"],
          ],
          u.active,
        ) +
        `<p class="full">Changing this account signs it out. The last active Admin is protected.</p>`,
      async (v) => {
        if (
          !confirm(`Update access for ${u.username} and revoke its sessions?`)
        )
          throw Error("Account update cancelled");
        await api(`/users/${u.id}`, { ...v, active: Number(v.active) });
      },
    );
  },
  batches: showBatches,
  quantity: (b) => {
    editable();
    const l = cart.find((l) => l.product_id === Number(b.dataset.id)),
      p = productById.get(l.product_id),
      q = l.quantity + Number(b.dataset.step);
    if (l.approval_id)
      throw Error("Approved quantity is fixed. Request another review.");
    if (q > p.sellable) finder.compare(p.id, q, true);
    if (q < 1 || q > p.sellable)
      throw Error("Quantity is outside available stock");
    l.quantity = q;
    cartView();
  },
  remove: (b) => {
    editable();
    cart = cart.filter((l) => l.product_id !== Number(b.dataset.id));
    if (!cart.length) resetSale();
    else cartView();
  },
  "clear-cart": () => {
    editable();
    resetSale();
  },
  checkout,
  logout: async () => {
    if (pendingSale)
      throw Error("Retry the pending checkout before signing out");
    await api("/logout", {});
    cart = [];
    await loginScreen();
  },
  password: () =>
    dialog(
      "Change your password",
      field(
        "old",
        "Current password",
        "",
        "password",
        'required autocomplete="current-password"',
      ) +
        field(
          "password",
          "New password",
          "",
          "password",
          'required minlength="10" maxlength="200" autocomplete="new-password"',
        ),
      async (v) => {
        await api("/password", v);
        modal.close();
        csrf = "";
        await loginScreen();
      },
    ),
  medicine: (b) => {
    const p = state.products.find((p) => p.id === Number(b.dataset.id)) || {};
    dialog(
      p.id ? "Edit medicine" : "Add medicine",
      field("sku", "SKU", p.sku || "", "text", 'required maxlength="100"') +
        field(
          "name",
          "Medicine name",
          p.name || "",
          "text",
          'required maxlength="250"',
        ) +
        field(
          "brand",
          "Brand / manufacturer",
          p.brand || "",
          "text",
          'required maxlength="250"',
        ) +
        select(
          "prescription",
          "Prescription required",
          [
            ["", "Choose Yes or No"],
            ["yes", "Yes"],
            ["no", "No"],
          ],
          p.prescription === 1 ? "yes" : p.prescription === 0 ? "no" : "",
        ) +
        field(
          "variant",
          "Variant (strength / form / pack)",
          p.variant || "",
          "text",
          'maxlength="250"',
        ) +
        field(
          "barcode",
          "Barcode",
          p.barcode || "",
          "text",
          'maxlength="100"',
        ) +
        field(
          "category",
          "Category",
          p.category || "Medicine",
          "text",
          'maxlength="100"',
        ) +
        field(
          "price",
          "Sale price per unit (PKR)",
          p.id ? (p.price / 100).toFixed(2) : "0",
          "number",
          'required min="0" step="0.01"',
        ) +
        field(
          "reorder",
          "Reorder level",
          p.reorder ?? 5,
          "number",
          'required min="0" step="1"',
        ),
      (v) => api("/products", { ...v, id: p.id }),
    );
  },
  party: (b) => {
    const kind = b.dataset.kind;
    dialog(
      "Add " + kind.toLowerCase(),
      field("name", "Name", "", "text", 'required maxlength="250"') +
        field("phone", "Phone", "", "tel", 'maxlength="100"') +
        '<label class="full">Address<textarea name="address" maxlength="1000"></textarea></label>',
      (v) => api("/parties", { ...v, kind }),
    );
  },
  payment: (b) => {
    const p = state.parties.find((p) => p.id === Number(b.dataset.id));
    dialog(
      `${p.kind === "Customer" ? "Receive from" : "Pay"} ${p.name}`,
      `<p class="full">Outstanding: <strong>${money(p.balance)}</strong></p>` +
        field(
          "amount",
          "Payment (PKR)",
          "",
          "number",
          `required min="0.01" max="${p.balance / 100}" step="0.01"`,
        ) +
        field("note", "Reference / note", "", "text", 'maxlength="1000"'),
      retryable("/payments", (v) => ({ ...v, party_id: p.id })),
    );
  },
  expense: () =>
    dialog(
      "Record expense",
      field("category", "Category", "", "text", 'required maxlength="100"') +
        field(
          "amount",
          "Amount (PKR)",
          "",
          "number",
          'required min="0.01" step="0.01"',
        ) +
        field("note", "Note", "", "text", 'maxlength="1000"'),
      retryable("/expenses"),
    ),
  user: () =>
    dialog(
      "Add team member",
      field(
        "username",
        "Username",
        "",
        "text",
        'required maxlength="100" autocomplete="off"',
      ) +
        select("role", "Role", roleOptions()) +
        field(
          "password",
          "Password",
          "",
          "password",
          'required minlength="10" maxlength="200" autocomplete="new-password"',
        ),
      (v) => api("/users", v),
    ),
  void: async (b) => {
    if (
      confirm(
        "Cancel this entire sale and return its units to stock? This action is recorded in the audit trail.",
      )
    ) {
      await api(`/sales/${b.dataset.id}/void`, {});
      await refresh();
      notice("Sale cancelled");
    }
  },
  profile: () => {
    const p = state.profile;
    dialog(
      "Company profile",
      `<div class="full"><img id="logo-preview" class="logo-preview" src="${e(p.logo || "/assets/company-default.png")}" alt="Company logo preview"></div><label>Replace logo (PNG / JPEG, max 5 MB)<input type="file" id="logo-file" accept="image/png,image/jpeg"></label><label><span>Remove custom logo</span><input type="checkbox" name="remove" value="yes"></label>` +
        ["name", "tagline", "address", "phone", "email", "footer"]
          .map((k) =>
            field(
              k,
              {
                name: "Company name",
                tagline: "Tagline",
                address: "Address",
                phone: "Phone",
                email: "Email",
                footer: "Receipt footer",
              }[k],
              p[k] || "",
              "text",
              'maxlength="1000"',
            ),
          )
          .join(""),
      async (v) => {
        const file = $("#logo-file").files[0];
        delete v.remove;
        if ($("[name=remove]").checked) v.logo = "";
        else if (file) v.logo = await fileBase64(file);
        await api("/profile", v);
      },
      "Save company profile",
    );
    $("#logo-file").onchange = async (ev) => {
      try {
        $("#logo-preview").src = await fileBase64(ev.target.files[0]);
      } catch (err) {
        notice(err.message);
      }
    };
  },
  purchase: () => {
    purchaseLines = [];
    dialog(
      "New vendor bill",
      select("supplier_id", "Supplier", partyOptions("Supplier")) +
        select(
          "rack_id",
          "Receive at branch / warehouse / rack / shelf",
          finder.locations.map((r) => [
            r.id,
            [r.branch, r.warehouse, r.rack, r.shelf].join(" / "),
          ]),
          finder.locations.find((r) => r.branch_id === site)?.id,
        ) +
        field(
          "reference",
          "Vendor bill reference",
          "",
          "text",
          'required maxlength="250"',
        ) +
        `<section class="full"><div class="two">${select("product_id", "Medicine", productOptions())}${field("quantity", "Quantity", "1", "number", 'min="1" step="1"')}${field("cost", "Unit cost (PKR)", "0", "number", 'min="0" step="0.01"')}${field("batch", "Batch", "", "text", 'maxlength="100"')}${field("expiry", "Expiry", "", "date", "")}</div><button type="button" id="add-purchase">Add batch to bill</button><div id="purchase-lines"></div></section>` +
        field(
          "paid",
          "Paid (PKR)",
          "0",
          "number",
          'required min="0" step="0.01"',
        ),
      retryable("/purchases", (v) => ({
        supplier_id: v.supplier_id,
        reference: v.reference,
        paid: v.paid,
        lines: purchaseLines,
      })),
      "Save vendor bill",
    );
    $("#add-purchase").onclick = () => {
      const v = Object.fromEntries(new FormData($("#dialog-form")));
      if (!v.product_id || !v.batch || !v.expiry || Number(v.quantity) < 1) {
        notice("Medicine, batch, expiry and whole quantity are required");
        return;
      }
      purchaseLines.push({
        rack_id: Number(v.rack_id),
        product_id: v.product_id,
        quantity: v.quantity,
        cost: v.cost,
        batch: v.batch,
        expiry: v.expiry,
      });
      purchaseView();
    };
  },
  import: () => {
    importFile = null;
    dialog(
      "Import opening inventory",
      `<p class="full">Download the template from Stock, enter opening inventory and batches, then upload it here. Preview is required before import. Existing medicines must exactly match their catalogue fields.</p><label class="full">Workbook (.xlsx, max 5 MB)<input id="import-file" type="file" accept=".xlsx" required></label><div class="full"><button type="button" id="preview-import">Validate & preview</button><div id="import-preview"></div></div>`,
      async () => {
        if (!importFile) throw Error("Validate and preview the workbook first");
        const result = await api("/import/apply", { file: importFile });
        notice(`Imported ${result.rows} rows`);
      },
      "Apply opening stock",
    );
    $("#preview-import").onclick = async () => {
      try {
        const file = (await fileBase64($("#import-file").files[0])).split(
            ",",
          )[1],
          data = await api("/import/preview", { file });
        importFile = file;
        $("#import-preview").innerHTML =
          `<p>${data.rows} validated rows · first 50 shown</p>` +
          table(
            ["SKU", "Medicine", "Batch", "Expiry", "Quantity"],
            data.preview.map((x) => [
              e(x.sku),
              e(x.name),
              e(x.batch),
              e(x.expiry),
              e(x.quantity),
            ]),
          );
      } catch (err) {
        importFile = null;
        $("#dialog-error").textContent = err.message;
        $("#dialog-error").classList.remove("hidden");
      }
    };
    $("#import-file").onchange = () => {
      importFile = null;
      $("#import-preview").innerHTML = "";
    };
  },
  restore: () => {
    dialog(
      "Restore a web database backup",
      `<p class="full error">This replaces current business records and accounts with the selected web backup. A safety backup is stored first. All users will be signed out. Windows SQLite backups use a different format.</p><label class="full">Web backup (.json)<input id="restore-file" type="file" accept=".json" required></label>` +
        field(
          "password",
          "Your current Admin password",
          "",
          "password",
          'required autocomplete="current-password"',
        ) +
        '<label class="full"><span>I understand this replaces the current database</span><input type="checkbox" required></label>',
      async (v) => {
        const file = $("#restore-file").files[0];
        if (!file || file.size > 12 * 1024 * 1024)
          throw Error("Select a web JSON backup up to 12 MB");
        await api("/restore", {
          backup: JSON.parse(await file.text()),
          password: v.password,
        });
        cart = [];
        csrf = "";
        modal.close();
        await loginScreen();
      },
      "Restore and sign out",
    );
  },
};
function purchaseView() {
  $("#purchase-lines").innerHTML = table(
    ["Medicine", "Batch / expiry", "Location", "Qty", "Cost", ""],
    purchaseLines.map((l, i) => [
      e(state.products.find((p) => p.id === Number(l.product_id))?.name),
      `${e(l.batch)} / ${e(l.expiry)}`,
      e(
        finder.locations
          .filter((r) => r.id === l.rack_id)
          .map((r) => [r.branch, r.warehouse, r.rack, r.shelf].join(" / "))
          .join(""),
      ),
      e(l.quantity),
      e(l.cost),
      `<button type="button" data-purchase-remove="${i}">Remove</button>`,
    ]),
  );
  for (const b of document.querySelectorAll("[data-purchase-remove]"))
    b.onclick = () => {
      purchaseLines.splice(Number(b.dataset.purchaseRemove), 1);
      purchaseView();
    };
}
document.addEventListener("click", async (ev) => {
  const b = ev.target.closest("[data-page],[data-action]");
  if (!b) return;
  try {
    if (b.dataset.page) {
      if (pendingSale)
        throw Error("Retry the pending checkout before navigating");
      page = b.dataset.page;
      render();
    } else await actions[b.dataset.action]?.(b);
  } catch (err) {
    notice(err.message);
  }
});
document.addEventListener("keydown", (ev) => {
  if (
    modal.open ||
    !state ||
    ev.altKey ||
    ev.ctrlKey ||
    ev.metaKey ||
    ev.shiftKey
  )
    return;
  if (ev.key === "F2" && page === "Sales") {
    ev.preventDefault();
    page = "Counter";
    render();
    $("#search").focus();
    return;
  }
  if (page !== "Counter") return;
  if (ev.key === "F2" || ev.key === "F3") {
    ev.preventDefault();
    const field = $(ev.key === "F2" ? "#search" : "[name=tender]");
    field.focus();
    field.select();
  }
  if (ev.key === "F4") {
    ev.preventDefault();
    if (!ev.repeat) $("[data-action=exact-cash]").click();
  }
  if (ev.key === "F5") {
    ev.preventDefault();
    if (!ev.repeat) $("[data-action=checkout]")?.click();
  }
});
(async () => {
  try {
    const me = await api("/me");
    csrf = me.csrf;
    await refresh();
  } catch {
    if (!$("#login-form")) await loginScreen();
  }
})();
