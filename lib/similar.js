// Duplicate / similarity detection for the shopping list.
// Same product, an own-brand version of it, or a different pack size of it
// all count as "already on your list" — matching is size-insensitive and
// token-based, the same rule the Muse version used.

const STOP = new Set([
  'the', 'a', 'an', 'and', 'or', 'of', 'with', 'for', 'in', 'on', 'by',
  'full', 'cream', 'lite', 'light', 'low', 'fat', 'free', 'long', 'life',
  'fresh', 'australian', 'original', 'regular', 'classic', 'value',
]);

// Light plural stemming so "mango" matches "mangoes", "potato" matches
// "potatoes" and "berry" matches "berries". A naive strip of a trailing
// "s" breaks exactly these: "mangoes" would become "mangoe", which
// matches nothing — and a product that scores 0 gets hidden by the
// relevance guard. Rules, in order:
//   -ies  -> y   (berries -> berry, cherries -> cherry)
//   -oes, -ches, -shes, -sses, -xes, -zes -> strip "es"
//           (mangoes -> mango, potatoes -> potato, peaches -> peach)
//   -s    -> strip "s" (apples -> apple, oranges -> orange, bananas -> banana)
function stem(word) {
  if (word.length > 3 && word.endsWith('ies')) return word.slice(0, -3) + 'y';
  if (/(oes|ches|shes|sses|xes|zes)$/.test(word)) return word.slice(0, -2);
  if (word.length > 2 && word.endsWith('s')) return word.slice(0, -1);
  return word;
}

function tokens(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !STOP.has(w) && !/^\d+(\.\d+)?(kg|g|l|ml|pk|pack|x)?$/.test(w))
    .map(stem);
}

// Jaccard similarity over meaningful tokens.
function similarity(a, b) {
  const ta = new Set(tokens(a));
  const tb = new Set(tokens(b));
  if (!ta.size || !tb.size) return 0;
  let shared = 0;
  for (const w of ta) if (tb.has(w)) shared++;
  return shared / Math.max(ta.size, tb.size);
}

// Own-brand equivalents share the product type, not the brand name, so
// similarity also matches when the non-brand tokens overlap strongly.
function findSimilarItem(list, name) {
  let best = null;
  let bestScore = 0;
  for (const item of list) {
    const score = similarity(item.name, name);
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  // 0.6 catches "Dynamo Laundry Liquid 4L" vs "Almat Laundry Liquid 4L"
  // (shared: laundry, liquid) and same-product different-size adds.
  return bestScore >= 0.6 ? { item: best, score: bestScore } : null;
}

module.exports = { tokens, similarity, findSimilarItem };
