// Use the same Pakistan business date and expiry cutoff as the server's stock query.
export function inventorySummary(products) {
  return new Map(
    products.map((p) => [
      p.id,
      {
        low: Number(p.sellable) <= p.reorder,
        out: Number(p.sellable) === 0,
        expired: Number(p.expired),
        expiry: Number(p.expiring),
        next: p.next_expiry,
      },
    ]),
  );
}
