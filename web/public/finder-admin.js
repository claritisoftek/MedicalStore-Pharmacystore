export function finderAdmin(ctx, ui) {
  const {
    api,
    notice,
    e,
    table,
    state,
    refresh,
    dialog,
    field,
    select,
    fileBase64,
  } = ctx;
  const { guard, locations, options } = ui;
  const $ = (s) => document.querySelector(s);
  const racks = locations.map((r) => [
    r.id,
    [r.branch, r.warehouse, r.rack, r.shelf].join(" / "),
  ]);
  function location() {
    dialog(
      "Add rack location",
      ["branch", "warehouse", "rack", "shelf"]
        .map((n) =>
          field(n, n[0].toUpperCase() + n.slice(1), "", "text", "required"),
        )
        .join(""),
      (v) => api("/finder/locations", v),
    );
  }
  function hold(b) {
    dialog(
      "Stock controls · " + b.batch,
      `<p class="full">${b.quantity} on hand. All remaining units in this batch share one location. Enter separate batches for split stock.</p>` +
        select(
          "rack_id",
          "Branch / warehouse / rack / shelf",
          racks,
          b.rack_id || 1,
        ) +
        select(
          "disposition",
          "Sale status",
          ["Available", "Quarantine", "Recall"].map((s) => [s, s]),
          b.disposition || "Available",
        ) +
        field(
          "reserved",
          "Reserved units",
          b.reserved || 0,
          "number",
          "required min=0 step=1",
        ) +
        field(
          "damaged",
          "Damaged units on hold",
          b.damaged || 0,
          "number",
          "required min=0 step=1",
        ) +
        field("note", "Reason", "", "text", "required maxlength=250"),
      (v) =>
        api("/finder/controls", {
          ...v,
          batch_id: b.id,
          revision: b.revision || 0,
          expected_quantity: b.quantity,
        }),
    );
  }
  function master(node) {
    const pharmacist = state.user.role === "Pharmacist";
    node.innerHTML = `<section class="finder-card"><h2>Medicine master</h2>
 <p>Use one row per active ingredient and the existing Stock SKU. Use the current sale unit and price basis. Only a pharmacist can verify a formulation.</p>
 <a href="/medicine-master.csv" download>Download CSV headings</a>
 <label>Composition file · CSV or XLSX<input type="file" id="master-file" accept=".csv,.xlsx"></label>
 <div id="mapping"></div><div id="master-preview"></div></section>
 <section class="finder-card"><h2>Composition register</h2><label>Find SKU or medicine<input id="master-search" type="search"></label><div id="register"></div></section>`;
    const render = () => {
      const q = $("#master-search").value.toLowerCase();
      $("#register").innerHTML = table(
        ["Medicine", "Composition", "Specification", "Evidence", "Status"],
        state.products
          .filter((p) =>
            [p.sku, p.name, p.brand].join(" ").toLowerCase().includes(q),
          )
          .slice(0, 100)
          .map((p) => {
            const s = p.spec;
            return [
              `${e(p.name)}<small>${e(p.sku)} · ${e(p.brand)}</small>`,
              e(s?.composition || "Missing"),
              e(
                s
                  ? [
                      s.manufacturer,
                      s.form,
                      s.route,
                      s.release_type,
                      s.characteristics,
                      s.policy,
                      s.base_unit,
                    ].join(" · ")
                  : "—",
              ),
              `${e(s?.source_ref)}<small>DRAP · ${e(s?.drap || "Not supplied")}</small>`,
              s?.verified
                ? "Verified"
                : pharmacist && s
                  ? `<button class="info" data-verify="${p.id}">Verify</button>`
                  : "Unverified",
            ];
          }),
      );
      for (const b of node.querySelectorAll("[data-verify]"))
        b.onclick = () => {
          const p = state.products.find(
              (x) => x.id === Number(b.dataset.verify),
            ),
            s = p.spec;
          dialog(
            "Verify " + p.name,
            `<p class="full">${e(s.composition)} · ${e(s.form)} · ${e(s.route)} · ${e(s.release_type)} · ${e(s.characteristics)} · ${e(s.policy)} · ${e(s.manufacturer)} · ${e(s.base_unit)} · ${s.units_per_strip} per strip · ${s.strips_per_box} strips per box</p>` +
              field(
                "source_ref",
                "Evidence checked",
                s.source_ref,
                "text",
                "required maxlength=250",
              ) +
              '<label class="finder-check full"><input type="checkbox" name="confirmed" required>I verified every ingredient, salt, strength, denominator, formulation, sale unit, pack and restriction against this source.</label>',
            (v) =>
              api("/finder/verify", {
                id: p.id,
                verification_id: s.verification_id,
                source_ref: v.source_ref,
                confirmed: !!v.confirmed,
              }),
          );
        };
    };
    $("#master-search").oninput = render;
    render();
    $("#master-file").onchange = guard(async (ev) => {
      const f = ev.target.files[0],
        preview = $("#master-preview"),
        map = $("#mapping");
      map.replaceChildren();
      preview.replaceChildren();
      if (!f) return;
      const source = {
        type: f.name.split(".").pop().toLowerCase(),
        file: (await fileBase64(f)).split(",")[1],
      };
      const { fields, headers } = await api("/finder/master/preview", source);
      map.innerHTML =
        '<h3>Map source columns</h3><form><div class="mapping">' +
        fields
          .map((k) =>
            select(k, k, [["", "No column"], ...headers.map((h) => [h, h])], k),
          )
          .join("") +
        '</div><button class="info">Validate and preview</button></form>';
      map.onchange = () => preview.replaceChildren();
      map.querySelector("form").onsubmit = guard(async (event) => {
        event.preventDefault();
        preview.replaceChildren();
        const payload = {
          ...source,
          mapping: Object.fromEntries(new FormData(event.target)),
        };
        const { records, key, errors } = await api(
          "/finder/master/preview",
          payload,
        );
        if (errors.length) {
          preview.innerHTML =
            `<p class="error">${errors.length} errors. No changes saved.</p><a download="medicine-errors.txt" href="">Download errors</a>` +
            table(
              ["Row", "Problem"],
              errors.slice(0, 100).map((r) => [r.row, e(r.error)]),
            );
          preview.querySelector("a").href = URL.createObjectURL(
            new Blob([errors.map((x) => x.row + " · " + x.error).join("\n")], {
              type: "text/plain",
            }),
          );
          return;
        }
        preview.innerHTML =
          `<h3>${records.length} medicines · replaces the listed specifications</h3>` +
          table(
            ["SKU", "Sale basis", "Formula", "Specification", "Source"],
            records.map(({ meta: m, product: p, ingredients }) => [
              e(m.sku),
              e(
                p.name +
                  " · " +
                  m.base_unit +
                  (m.fill_amount
                    ? " · Fill " + m.fill_amount + " " + m.fill_unit
                    : "") +
                  " · " +
                  ctx.money(p.price) +
                  " · " +
                  m.units_per_strip +
                  " × " +
                  m.strips_per_box,
              ),
              e(
                ingredients
                  .map((i) =>
                    [
                      i.name,
                      i.salt,
                      i.strength,
                      i.unit,
                      "/",
                      i.denominator,
                      i.per_unit,
                    ].join(" "),
                  )
                  .join(" + "),
              ),
              e(
                [
                  m.manufacturer,
                  m.form,
                  m.route,
                  m.release_type,
                  m.characteristics,
                  m.policy,
                ].join(" · "),
              ),
              e(m.source_ref + " · " + m.drap),
            ]),
          ) +
          (pharmacist
            ? '<label class="finder-check"><input type="checkbox" id="attest">I checked every specification, sale unit, pack and restriction against its evidence. Mark verified.</label>'
            : "") +
          '<button class="primary" id="apply-master">Apply reviewed file</button>';
        $("#apply-master").onclick = guard(async (ev) => {
          ev.target.disabled = true;
          try {
            const result = await api("/finder/master/apply", {
              ...payload,
              key,
              attest: !!$("#attest")?.checked,
            });
            await refresh();
            notice(result.count + " medicine records updated");
          } finally {
            ev.target.disabled = false;
          }
        });
      });
    });
  }
  function reports(node) {
    const types = [
      ["searches", "Most searched"],
      ["unavailable", "Out-of-stock searches"],
      ["lost", "Lost sales"],
      ["generic", "Generic sales"],
      ["brand", "Brand sales"],
      ["approved", "Pharmacist approvals"],
      ["savings", "Customer savings"],
      ["duplicate", "Formula duplication"],
      ["expiry", "Expiring stock"],
      ["slow", "Slow movers"],
      ["purchase", "Purchase recommendations"],
    ];
    node.innerHTML = `<section class="finder-card"><h2>Medicine reports</h2><form class="finder-inline">${select("kind", "Report", types)}<label>Branch<select name="branch_id">${options}</select></label>
 ${field("from", "Start date", state.today.slice(0, 8) + "01", "date", "required")}${field("to", "End date", state.today, "date", "required")}
 <button class="primary">Run report</button></form>
 <p class="muted">Stock is current. Dates filter events, sales activity or batch expiry. Suggested orders cover 30 days at the observed sales rate or the reorder level, whichever is higher. Savings use posted unit prices before invoice discounts.</p><div id="finder-results"></div></section>`;
    const form = node.querySelector("form"),
      output = $("#finder-results");
    form.elements.branch_id.value = state.finder.site;
    let serial = 0;
    form.oninput = () => {
      serial++;
      output.replaceChildren();
    };
    form.onsubmit = guard(async (ev) => {
      ev.preventDefault();
      const serialAt = ++serial;
      const url = "/finder/report?" + new URLSearchParams(new FormData(form));
      const result = await api(url);
      if (serial !== serialAt) return;
      output.innerHTML =
        `<div class="finder-tools"><a class="button" href="/api${e(url)}&amp;format=xlsx">Excel</a><a class="button" href="/api${e(url)}&amp;format=pdf">PDF</a></div>` +
        result.groups
          .map(
            (g, i) =>
              `<details class="drill" data-row="${i}"><summary>${e(g.label)} <strong>${result.unit === "PKR" ? "PKR " + g.value.toFixed(2) : g.value + " " + result.unit}</strong></summary><div></div></details>`,
          )
          .join("");
      if (!result.groups.length)
        output.insertAdjacentHTML("beforeend", "<p>No matching records.</p>");
      for (const row of output.querySelectorAll("details"))
        row.ontoggle = () => {
          const target = row.querySelector("div");
          if (!row.open || target.children.length) return;
          const details = result.groups[Number(row.dataset.row)].details;
          target.innerHTML = table(
            Object.keys(details[0]),
            details.map((d) => Object.values(d).map(e)),
          );
        };
    });
    form.requestSubmit();
  }
  return { master, reports, hold, location };
}
