// Cheaper alternative brands — the own-brand suggestions Smart Shopper is
// known for. Only used to suggest an alternative product to search for;
// the alternative's price is only shown if a live search actually finds it.
const ALTERNATIVES = [
  { match: /dynamo/i, alt: 'Almat Laundry Liquid', brand: 'ALDI own-brand', note: 'ALDI own-brand instead of Dynamo' },
  { match: /fairy/i, alt: 'Power Force Dishwashing Liquid', brand: 'ALDI own-brand', note: 'ALDI own-brand instead of Fairy' },
  { match: /mayver/i, alt: "Bramwells Peanut Butter", brand: 'ALDI own-brand', note: 'ALDI own-brand instead of Mayver\u2019s' },
  { match: /vegemite/i, alt: 'Marmite / ALDI Vegemite-style spread', brand: 'ALDI own-brand', note: 'Check the ALDI spread aisle' },
  { match: /tim tam/i, alt: 'Belmont Choc Biscuits', brand: 'ALDI own-brand', note: 'ALDI own-brand instead of Tim Tam' },
  { match: /nutella/i, alt: 'Nutoka Hazelnut Spread', brand: 'ALDI own-brand', note: 'ALDI own-brand instead of Nutella' },
  { match: /weet-bix/i, alt: 'Weet-Bix style wheat biscuits (ALDI)', brand: 'ALDI own-brand', note: 'ALDI own-brand instead of Weet-Bix' },
  { match: /cadbury/i, alt: 'Choceur Chocolate Block', brand: 'ALDI own-brand', note: 'ALDI own-brand instead of Cadbury' },
  { match: /nescafe|nescaf[eé]/i, alt: 'Café Mondo Instant Coffee', brand: 'ALDI own-brand', note: 'ALDI own-brand instead of Nescafé' },
  { match: /pepsi|coca-?cola|coke/i, alt: 'ALDI cola / soft drink', brand: 'ALDI own-brand', note: 'ALDI own-brand instead of the big cola brands' },
  { match: /pringles/i, alt: 'Snackers Stacked Chips', brand: 'ALDI own-brand', note: 'ALDI own-brand instead of Pringles' },
  { match: /smith'?s|kettle/i, alt: 'ALDI potato chips', brand: 'ALDI own-brand', note: 'ALDI own-brand instead of Smith\u2019s/Kettle' },
  { match: /dolmio/i, alt: 'Cucina Pasta Sauce', brand: 'ALDI own-brand', note: 'ALDI own-brand instead of Dolmio' },
  { match: /masterfoods/i, alt: 'Stonemill Herbs & Spices', brand: 'ALDI own-brand', note: 'ALDI own-brand instead of MasterFoods' },
  { match: /colgate/i, alt: 'Dentitex Toothpaste', brand: 'ALDI own-brand', note: 'ALDI own-brand instead of Colgate' },
  { match: /nivea/i, alt: 'Lacura Skin Care', brand: 'ALDI own-brand', note: 'ALDI own-brand instead of Nivea' },
  { match: /kleenex/i, alt: 'Tandil Tissues', brand: 'ALDI own-brand', note: 'ALDI own-brand instead of Kleenex' },
  { match: /quilted|charmin/i, alt: 'Softis Toilet Paper', brand: 'ALDI own-brand', note: 'ALDI own-brand instead of the big toilet paper brands' },
  { match: /sunlight|omo|persil/i, alt: 'Almat Laundry Range', brand: 'ALDI own-brand', note: 'ALDI own-brand instead of the big laundry brands' },
  { match: /mortein|aerogard/i, alt: 'ALDI insect spray', brand: 'ALDI own-brand', note: 'ALDI own-brand instead of Mortein/Aerogard' },
  { match: /black & gold/i, alt: 'Community Co equivalent', brand: 'IGA own-brand', note: 'IGA own-brand range' },
];

function findAlternatives(query) {
  return ALTERNATIVES.filter((a) => a.match.test(query)).map((a) => ({
    query: a.alt,
    brand: a.brand,
    note: a.note,
  }));
}

module.exports = { findAlternatives, ALTERNATIVES };
