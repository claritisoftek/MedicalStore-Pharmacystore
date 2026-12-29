import { units, difference } from "./formula.js";
import { suggestions } from "./search.js";
const $ = (selector) => document.querySelector(selector);
const opt = (e, list) =>
  list
    .map(([v, label]) => `<option value="${e(v)}">${e(label)}</option>`)
    .join("");
const rx = (p) =>
  p.prescription === 1
    ? "Prescription required"
    : p.prescription === 0
      ? "No prescription flag"
      : "Prescription unknown";
export function status(p) {
  const n = Number(p.sellable),
    state = n === 0 ? "blocked" : n <= p.reorder ? "low" : "ready";
  return `<span class="indicator ${state}">${n} · ${n === 0 ? "Unavailable" : n <= p.reorder ? "Low" : "Available"}</span>`;
}
export function finderUI(ctx) {
  const { state, e, api, money, notice, cartAdd, chooseSite, refresh, table } =
    ctx;
  const { site, branches, recent, frequent, locations } = state.finder;
  const index = new Map(state.products.map((p) => [p.id, p]));
  const options = opt(
    e,
    branches.map((b) => [b.id, b.name]),
  );
  const picker = () =>
    `<label class="branch">Branch<select id="finder-site">${options}</select></label>`;
  const guard = (fn) => async (ev) => {
    try {
      await fn(ev);
    } catch (err) {
      notice(err.message);
    }
  };
  function initSite() {
    const field = $("#finder-site");
    field.value = site;
    field.onchange = guard(async () => {
      const id = Number(field.value);
      field.value = site;
      await chooseSite(id);
    });
  }
  let eventTimer,
    sequence = 0,
    reload = null;
  function dismiss() {
    sequence++;
    reload = null;
    $("#compare-area")?.replaceChildren();
  }
  async function refreshPanel() {
    if (reload) await reload();
  }
  function log(term, product, unavailable, lost = false, quantity = 1) {
    if (!term.trim()) return;
    return api("/finder/events", {
      branch_id: site,
      term: term.slice(0, 160),
      product_id: product?.id,
      unavailable,
      lost,
      quantity,
    });
  }
  function controls() {
    const forms = [
      ...new Set(state.products.map((p) => p.spec?.form).filter(Boolean)),
    ].sort();
    const chip = (term, label) =>
      `<button type="button" data-term="${e(term)}" title="${e(label)}">${e(label)}</button>`;
    $("#search-form").insertAdjacentHTML(
      "afterend",
      `<div class="finder-filters">${picker()}
 <label>Form<select id="finder-form"><option value="">All forms</option>${opt(
   e,
   forms.map((f) => [f, f]),
 )}</select></label>
 <label>Strength<input id="finder-strength" placeholder="e.g. 10 mg"></label>
 <label class="finder-check"><input type="checkbox" id="finder-stock"> In stock only</label></div>
 <div class="quick-find">${
   recent.length
     ? "Recent " +
       recent
         .slice(0, 4)
         .map((r) => chip(r.term, r.term))
         .join("")
     : ""
 }
 ${
   frequent.length
     ? "Frequent " +
       frequent
         .slice(0, 4)
         .map((r) => index.get(r.product_id))
         .filter(Boolean)
         .map((p) => chip(p.sku, p.name))
         .join("")
     : ""
 }</div>
 <div class="finder-tools"><button class="info" id="review-open">Pharmacist reviews</button><button id="lost-open">Record lost sale</button></div>
 <section id="review-area"></section><section id="compare-area"></section><div id="spell" aria-live="polite"></div>`,
    );
    initSite();
    $("#search").placeholder = "Brand, formula, salt, strength, SKU or barcode";
    const find = (ev) => {
      const btn = ev.target.closest("[data-term]");
      if (!btn) return;
      $("#search").value = btn.dataset.term;
      $("#search").dispatchEvent(new Event("input"));
      $("#search").focus();
    };
    $(".quick-find").onclick = $("#spell").onclick = find;
    for (const x of document.querySelectorAll(
      ".finder-filters :is(input,select):not(#finder-site)",
    ))
      x.oninput = () => $("#search").dispatchEvent(new Event("input"));
    $("#review-open").onclick = guard(reviews);
    $("#lost-open").onclick = () => {
      const node = $("#review-area");
      node.innerHTML = `<form class="finder-inline"><label>Lost sale · medicine or search<input name="term" required maxlength="160" value="${e($("#search").value)}"></label><label>Unfilled units<input name="qty" type="number" min="1" step="1" required value="1"></label><button class="primary">Record</button><button type="button">Cancel</button></form>`;
      node.querySelector("[type=button]").onclick = () =>
        node.replaceChildren();
      node.querySelector("form").onsubmit = guard(async (ev) => {
        ev.preventDefault();
        const v = new FormData(ev.target);
        await log(v.get("term"), null, true, true, Number(v.get("qty")));
        node.replaceChildren();
        notice("Lost sale recorded");
      });
    };
  }
  function filters() {
    return {
      available: $("#finder-stock").checked,
      form: $("#finder-form").value,
      strength: $("#finder-strength").value,
    };
  }
  function searched(q, list, words) {
    clearTimeout(eventTimer);
    $("#spell").replaceChildren();
    if (!q) return;
    const input = $("#search");
    eventTimer = setTimeout(() => {
      if (!input?.isConnected || input.value.trim().toLowerCase() !== q) return;
      log(q, list[0], !list.some((p) => Number(p.sellable) > 0)).catch(
        () => {},
      );
      if (!list.length) {
        const choices = suggestions(words, q);
        if (choices.length)
          $("#spell").innerHTML =
            "Did you mean " +
            choices
              .map(
                (word) => `<button data-term="${e(word)}">${e(word)}</button>`,
              )
              .join(" ");
      }
    }, 300);
  }
  async function compare(id, q = 1, automatic = false) {
    const node = $("#compare-area"),
      token = ++sequence;
    if (!node || !Number.isInteger(q) || q < 1) return;
    clearTimeout(eventTimer);
    const original = index.get(id);
    node.innerHTML = '<p role="status">Checking branch stock…</p>';
    const get = async (quantity) =>
      api(`/finder/compare?id=${id}&branch_id=${site}&quantity=${quantity}`);
    let list;
    try {
      list = await get(q);
    } catch (error) {
      if (token === sequence && node.isConnected)
        node.textContent = error.message;
      return;
    }
    if (token !== sequence || !node.isConnected) return;
    log(
      $("#search").value || original.name,
      original,
      list[0].sellable < q,
    ).catch(() => {});
    const requested = list[0],
      spec = requested.spec;
    const packs = [["unit", spec?.base_unit || "Unit"]];
    if (spec?.units_per_strip) packs.push(["strip", "Strip"]);
    if (spec?.strips_per_box) packs.push(["box", "Box"]);
    node.innerHTML = `<div class="comparison"><div class="compare-head"><h3>Formula comparison</h3><button id="compare-close" aria-label="Close comparison">×</button></div>
 <div class="finder-inline"><label>Requested quantity<input id="compare-qty" type="number" min="1" step="1" value="${q}"></label>
 <label>Unit<select id="pack">${opt(e, packs)}</select></label><label>Sort by<select id="compare-sort">${opt(
   e,
   ["Price", "Stock", "Brand", "Manufacturer", "Rack"].map((s) => [s, s]),
 )}</select></label></div>
 <p class="caution">${!spec?.verified ? "Composition unverified. Exact comparison unavailable." : "Matching specifications do not establish therapeutic equivalence. Substitution requires pharmacist review."}</p>
 <div id="compare-list"></div><div id="review-request"></div></div>`;
    const qty = () =>
      units(spec, $("#pack").value, Number($("#compare-qty").value));
    $("#compare-close").onclick = () => {
      dismiss();
      $("#search").focus();
    };
    const place = (p) =>
      p.lots.map((l) => [l.warehouse, l.rack, l.shelf].join(" / ")).join(", ");
    function draw() {
      const area = $("#compare-list");
      $("#review-request").replaceChildren();
      let count;
      try {
        count = qty();
        if (list.some((p) => !Number.isSafeInteger(p.price * count)))
          throw Error("Quantity total too large");
      } catch {
        area.textContent = "Enter a valid requested quantity";
        return;
      }
      const sort = $("#compare-sort").value;
      const sorted = list
        .slice(1)
        .sort((a, b) =>
          sort === "Price"
            ? a.price - b.price
            : sort === "Stock"
              ? b.sellable - a.sellable
              : (sort === "Brand"
                  ? a.brand
                  : sort === "Manufacturer"
                    ? a.spec.manufacturer
                    : place(a)
                ).localeCompare(
                  sort === "Brand"
                    ? b.brand
                    : sort === "Manufacturer"
                      ? b.spec.manufacturer
                      : place(b),
                ),
        );
      area.innerHTML =
        [requested, ...sorted]
          .map((p, i) => {
            const s = p.spec,
              base = s?.base_unit || "sale unit",
              enough = Number(p.sellable) >= count;
            const { total, delta, savings } = difference(
              requested.price,
              p.price,
              count,
            );
            const blocked = [requested, p].some(
              (x) => x.prescription === null || x.spec?.policy === "Blocked",
            );
            const allowed = !blocked && p.comparable && enough;
            const lots = p.lots
              .map(
                (l) =>
                  `${e(l.batch)} · ${e(l.expiry)} · ${e(l.warehouse)} / ${e(l.rack)} / ${e(l.shelf)} · ${l.available} units`,
              )
              .join("<br>");
            return `<article class="compare-row ${i ? "" : "pinned"}">
 <div class="compare-head"><strong>${i ? "" : "Requested · "}${e(p.name)}</strong>${status(p)}</div>
 <div>${e(p.brand)} · ${e(s?.manufacturer || "Manufacturer not recorded")} · ${e(s?.form || p.variant)}</div>
 <div>${e(s?.composition || "Composition missing")}</div>
 <small>${e([s?.route, s?.release_type, s?.characteristics].filter(Boolean).join(" · "))} · ${rx(p)} · ${s?.verified ? "Verified" : "Unverified"}</small>
 <p>${money(p.price)} / ${e(base)}${s?.units_per_strip ? ` · ${money(p.price * s.units_per_strip)} / strip of ${s.units_per_strip}` : ""}${s?.strips_per_box ? ` · ${money(p.price * s.units_per_strip * s.strips_per_box)} / box of ${s.strips_per_box} strips` : ""}</p>
 <div class="compare-head"><strong>${p.comparable || !i ? count + " × " + e(base) + " · " + money(total) : "Different sale unit"}</strong>${i && p.comparable ? `<span>Difference ${money(delta)} · Potential savings ${money(savings)}</span>` : ""}</div>
 <small>${p.lots.length ? "Nearest eligible batch · " + lots.split("<br>")[0] : "No eligible batch"}${Number(p.expiring) > 0 ? ' · <span class="near">Expires within 90 days</span>' : ""}</small>
 ${p.lots.length > 1 ? `<details><summary>All eligible batches</summary>${lots}</details>` : ""}
 ${!enough ? '<span class="blocked">Insufficient stock</span>' : ""}
 ${!i ? `<button data-original class="primary" ${enough ? "" : "disabled"}>Add requested medicine</button>` : allowed ? `<button class="info" data-review="${p.id}">Request pharmacist review</button>` : "<small>Substitution unavailable</small>"}
 </article>`;
          })
          .join("") +
        (list.length === 1 && spec?.verified
          ? "<p>No other verified formula matches.</p>"
          : "");
      area.querySelector("[data-original]").onclick = guard(() => {
        ctx.acceptStock(requested);
        cartAdd(id, count);
        node.replaceChildren();
      });
      for (const btn of area.querySelectorAll("[data-review]"))
        btn.onclick = () => {
          const target = list.find((p) => p.id === Number(btn.dataset.review)),
            form = $("#review-request");
          form.innerHTML = `<form><h4>Request ${e(target.name)} · ${count} units</h4><label>Reason for substitution<input required name="reason" maxlength="250"></label><button class="info">Send for review</button></form>`;
          form.querySelector("input").focus();
          form.querySelector("form").onsubmit = guard(async (ev) => {
            ev.preventDefault();
            const reason = new FormData(ev.target).get("reason");
            const r = await api("/finder/reviews", {
              requested_id: id,
              replacement_id: target.id,
              quantity: count,
              branch_id: site,
              reason,
            });
            form.textContent =
              "Review #" +
              r.id +
              " pending. Open Pharmacist reviews to check the decision.";
          });
        };
    }
    $("#compare-qty").oninput =
      $("#pack").onchange =
      $("#compare-sort").onchange =
        draw;
    draw();
    let updating = false;
    reload = async () => {
      if (
        updating ||
        !node.isConnected ||
        token !== sequence ||
        !node.querySelector("#compare-list")
      )
        return;
      updating = true;
      try {
        const latest = await get(q);
        if (
          !node.isConnected ||
          token !== sequence ||
          !node.querySelector("#compare-list") ||
          JSON.stringify(latest) === JSON.stringify(list)
        )
          return;
        if (
          latest[0].spec?.verification_id !== spec?.verification_id ||
          latest[0].price !== requested.price
        ) {
          dismiss();
          notice("Requested medicine changed. Reopen comparison.");
          return;
        }
        list = latest;
        Object.assign(requested, latest[0]);
        draw();
        notice(
          "Stock or specifications changed. Check the updated comparison.",
        );
      } finally {
        updating = false;
      }
    };
    if (automatic || requested.sellable < q)
      node.scrollIntoView({ block: "nearest" });
  }
  async function reviews() {
    const node = $("#review-area"),
      list = await api("/finder/reviews?branch_id=" + site);
    if (!node?.isConnected) return;
    node.innerHTML = `<div class="comparison"><div class="compare-head"><h3>Reviews · 30 minute validity</h3><button id="close-reviews">Close</button></div>
 ${
   list
     .map((r) => {
       const first = r.original,
         other = r.alternative;
       const needs = [first, other].some(
         (p) => p?.prescription !== 0 || p?.spec?.policy === "Prescriber",
       );
       const can =
         state.user.role === "Pharmacist" &&
         r.salesperson_id !== state.user.id &&
         r.status === "Pending" &&
         first &&
         other;
       const item = (p) =>
         !p
           ? "Record unavailable"
           : `<p><strong>${e(p?.name)}</strong> · ${e(p?.spec?.manufacturer)} · ${e(p?.spec?.composition)} · ${e(p?.spec?.form)} · ${e(p?.spec?.route)} · ${e(p?.spec?.release_type)} · ${e(p?.spec?.characteristics)} · ${rx(p)} · ${e(p?.spec?.source_ref)}</p>`;
       return `<article class="compare-row"><strong>#${r.id} · ${e(r.status)} · ${r.quantity} units · ${e(r.salesperson)}</strong>
 ${item(first)} → ${item(other)}<p>${money(r.requested_price)} → ${money(r.replacement_price)} · ${e(r.reason)}</p>
 ${
   can
     ? `<form data-decide="${r.id}"><label>Decision note<input required maxlength="250" name="note"></label>
 <label>Prescriber authorization reference ${needs ? "(required for approval)" : "(if applicable)"}<input name="ref" maxlength="160"></label>
 <label class="finder-check"><input type="checkbox" name="confirm"> I verified the prescription, patient suitability, dispensing restrictions and required authorization.</label>
 <button class="primary" value="Approved">Approve</button> <button value="Rejected">Reject</button></form>`
     : e(r.decision_note)
 }
 ${r.status === "Approved" && state.user.id === r.salesperson_id ? `<button data-use="${r.id}" class="info">Add approved replacement</button>` : ""}</article>`;
     })
     .join("") || "No current reviews."
 }</div>`;
    $("#close-reviews").onclick = () => node.replaceChildren();
    for (const form of node.querySelectorAll("[data-decide]"))
      form.onsubmit = guard(async (ev) => {
        ev.preventDefault();
        const fd = new FormData(form);
        await api("/finder/decide", {
          id: Number(form.dataset.decide),
          note: fd.get("note"),
          confirmed: fd.has("confirm"),
          prescriber_ref: fd.get("ref"),
          status: ev.submitter.value,
        });
        await reviews();
      });
    for (const btn of node.querySelectorAll("[data-use]"))
      btn.onclick = guard(async () => {
        const r = list.find((x) => x.id === Number(btn.dataset.use));
        await ctx.addApproved(r);
        node.replaceChildren();
        $("#compare-area").replaceChildren();
      });
  }
  return {
    controls,
    dismiss,
    refreshPanel,
    filters,
    searched,
    compare,
    picker,
    initSite,
    guard,
    locations,
    options,
  };
}
