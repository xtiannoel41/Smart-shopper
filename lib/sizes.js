// Pack-size parsing and normalisation.
// Used by the like-for-like size guard: prices are only ever compared
// between products with the same normalised pack size.

function parseSize(text) {
  if (!text) return null;
  const t = String(text).toLowerCase().replace(/,/g, '.');

  // Multi-packs: "12 x 1kg", "6 x 1.9kg", "24 x 375ml"
  let m = t.match(/(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\s*(kg|g|l|ml|litre|litres|liters?)\b/);
  if (m) {
    const count = parseFloat(m[1]);
    const per = parseFloat(m[2]);
    const unit = m[3];
    return normalise(per * count, unit);
  }

  // Single size: "3l", "500ml", "1kg", "700g", "1.5l", "2.25l"
  m = t.match(/(\d+(?:\.\d+)?)\s*(kg|g|l|ml|litre|litres|liters?)\b/);
  if (m) return normalise(parseFloat(m[1]), m[2]);

  // Count-only packs: "6 sheets", "12 pack", "24 pack" — keep the count.
  m = t.match(/(\d+)\s*(pack|pk|sheets?|rolls?|pieces?|pcs|ct)\b/);
  if (m) return { value: parseInt(m[1], 10), unit: 'count', label: `${m[1]} ${m[2]}` };

  return null;
}

function normalise(value, unit) {
  if (unit === 'kg') return { value: value * 1000, unit: 'g', label: `${value}kg` };
  if (unit === 'g') return { value, unit: 'g', label: `${value}g` };
  if (unit === 'l' || unit.startsWith('lit')) return { value: value * 1000, unit: 'ml', label: `${value}L` };
  if (unit === 'ml') return { value, unit: 'ml', label: `${value}mL` };
  return null;
}

// Two sizes are the same pack when they share a unit and are within 1% of
// each other (catches "1kg" vs "1000g" and rounding like 2.25L vs 2250mL).
function sameSize(a, b) {
  if (!a || !b) return false;
  if (a.unit !== b.unit) return false;
  if (a.unit === 'count') return a.value === b.value;
  return Math.abs(a.value - b.value) / Math.max(a.value, b.value) <= 0.01;
}

// Canonical key for grouping: unit + rounded value.
function sizeKey(size) {
  if (!size) return null;
  if (size.unit === 'count') return `count:${size.value}`;
  return `${size.unit}:${Math.round(size.value)}`;
}

function sizeLabel(size) {
  if (!size) return '';
  return size.label || `${size.value}${size.unit}`;
}

module.exports = { parseSize, sameSize, sizeKey, sizeLabel };
