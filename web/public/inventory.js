// Dates come from the server as Pakistan business dates. The expiry day is sellable.
export function inventorySummary(products, batches, today) {
  const end = new Date(today + "T00:00:00Z");
  end.setUTCDate(end.getUTCDate() + 90);
  const cutoff = end.toISOString().slice(0, 10);
  const byProduct = new Map(
    products.map((p) => [
      p.id,
      {
        low: Number(p.sellable) <= p.reorder,
        out: Number(p.sellable) === 0,
        expired: 0,
        expiry: 0,
        next: null,
      },
    ]),
  );
  for (const batch of batches) {
    const info = byProduct.get(batch.product_id);
    if (!info || batch.quantity <= 0) continue;
    if (batch.expiry < today) {
      info.expired += batch.quantity;
    } else {
      if (!info.next || batch.expiry < info.next) info.next = batch.expiry;
      if (batch.expiry <= cutoff) info.expiry += batch.quantity;
    }
  }
  return byProduct;
}
