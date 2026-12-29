export function normalize(v) {
  return String(v || "")
    .toLowerCase()
    .normalize("NFC")
    .replace(/(\d)(mg|mcg|ml|iu|g)\b/g, "$1 $2")
    .replace(/[+,/()]+/g, " ")
    .trim();
}
export function indexProduct(p) {
  const s = p.spec;
  return {
    product: p,
    search: normalize(
      [
        p.name,
        p.sku,
        p.barcode,
        p.brand,
        p.variant,
        s?.composition,
        s?.manufacturer,
        s?.form,
        s?.route,
        s?.release_type,
        ...(s?.ingredients || []).map((i) => i.aliases),
      ].join(" "),
    ),
  };
}
export function matches(catalogue, q, exact, filters = {}, limit = 40) {
  const words = normalize(q).split(/\s+/).filter(Boolean),
    strength = normalize(filters.strength);
  const pass = (p) =>
    (!filters.available || Number(p.sellable) > 0) &&
    (!filters.form || p.spec?.form === filters.form) &&
    (!strength ||
      normalize(p.spec?.composition || p.variant)
        .split(/(?<![\d.])(?=\d)/)
        .some(
          (part) =>
            part.startsWith(strength) &&
            !/[\d.]/.test(part[strength.length] || ""),
        ));
  const list = exact && pass(exact) ? [exact] : [];
  for (const { product, search } of catalogue) {
    if (
      product === exact ||
      !words.every((w) => search.includes(w)) ||
      !pass(product)
    )
      continue;
    if (list.length === limit) return { list, more: true };
    list.push(product);
  }
  return { list, more: false };
}
// Bounded spelling suggestions never affect matching, verification or item selection.
function near(s, t) {
  if (Math.abs(s.length - t.length) > 1) return false;
  if (s.length < t.length) return near(t, s);
  let i = 0;
  while (i < t.length && s[i] === t[i]) i++;
  if (s.length !== t.length) return s.slice(i + 1) === t.slice(i);
  return (
    s.slice(i + 1) === t.slice(i + 1) ||
    (s[i] === t[i + 1] &&
      s[i + 1] === t[i] &&
      s.slice(i + 2) === t.slice(i + 2))
  );
}
export function suggestions(words, q) {
  const word = normalize(q);
  if (word.length < 4 || word.length > 60 || /\d/.test(word)) return [];
  const result = [];
  for (const candidate of words)
    if (near(candidate, word) && candidate !== word) {
      result.push(candidate);
      if (result.length === 3) break;
    }
  return result;
}
