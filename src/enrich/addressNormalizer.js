const crypto = require('crypto');

const SUFFIX_MAP = {
  'Ave':    'Avenue',  'Blvd': 'Boulevard', 'Br':    'Branch',
  'Brdg':  'Bridge',  'Byp':  'Bypass',    'Cir':   'Circle',
  'Ct':    'Court',   'Crk':  'Creek',      'Cres':  'Crescent',
  'Xing':  'Crossing','Dr':   'Drive',      'Est':   'Estate',
  'Expy':  'Expressway','Frwy':'Freeway',   'Hwy':   'Highway',
  'Holw':  'Hollow',  'Jct':  'Junction',   'Knl':   'Knoll',
  'Lk':    'Lake',    'Ln':   'Lane',       'Mdws':  'Meadows',
  'Mnr':   'Manor',   'Ml':   'Mill',       'Mls':   'Mills',
  'Mt':    'Mount',   'Mtn':  'Mountain',   'Pkwy':  'Parkway',
  'Pl':    'Place',   'Plz':  'Plaza',      'Pt':    'Point',
  'Prt':   'Port',    'Rdg':  'Ridge',      'Rd':    'Road',
  'Rte':   'Route',   'Sq':   'Square',     'St':    'Street',
  'Ter':   'Terrace', 'Trl':  'Trail',      'Trnpk': 'Turnpike',
  'Vly':   'Valley',  'Vw':   'View',       'Vlg':   'Village',
  'Wl':    'Well',    'Wls':  'Wells',      'Wy':    'Way',
};

const DIR_MAP = {
  'N':  'North', 'S':  'South', 'E':  'East', 'W':  'West',
  'NE': 'Northeast', 'NW': 'Northwest', 'SE': 'Southeast', 'SW': 'Southwest',
};

// Expands suffix abbreviations: "123 Main St" → "123 Main Street"
function expandSuffix(word) {
  const upper = word.replace(/\.$/,'').trim();
  return SUFFIX_MAP[upper] || word;
}

// Expands direction prefix: "N Main" → "North Main" (only at position 2 after house number)
function expandDirection(word) {
  return DIR_MAP[word.toUpperCase()] || word;
}

function normalizeAddress(raw) {
  if (!raw) return { normalized: '', street: '', city: '', state: 'MO', zip: '' };

  // Split address from city/state/zip
  const parts = raw.split(',').map(s => s.trim());
  let streetPart = parts[0] || '';
  let cityPart   = '';
  let state      = 'MO';
  let zip        = '';

  if (parts.length >= 2) {
    // Last part likely "STATE ZIP" or "STATE"
    const last = parts[parts.length - 1];
    const stateZipMatch = last.match(/^(MO|Missouri)\s+(\d{5}(?:-\d{4})?)?$/i);
    if (stateZipMatch) {
      state     = 'MO';
      zip       = stateZipMatch[2] || '';
      cityPart  = parts.slice(1, -1).join(', ');
    } else {
      // Try to extract zip from last part
      const zipMatch = last.match(/(\d{5}(?:-\d{4})?)/);
      if (zipMatch) zip = zipMatch[1];
      cityPart = parts.slice(1).join(', ').replace(/,?\s*(MO|Missouri)\s*\d{5}.*$/i, '').trim();
    }
  }

  // Normalize street: expand abbreviations, fix unit notation
  const streetWords = streetPart.split(/\s+/);
  const normalized  = streetWords.map((word, i) => {
    if (i === 0) return word; // house number
    if (i === 1) return expandDirection(word);
    return expandSuffix(word);
  }).join(' ');

  // Clean city
  const city = cityPart.replace(/\s+/g, ' ').trim();

  // Rebuild full normalized address
  const full = [normalized, city, state + (zip ? ' ' + zip : '')]
    .filter(Boolean)
    .join(', ')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    normalized: full,
    street:     normalized,
    city,
    state,
    zip,
  };
}

// Deterministic source ID from full address
function generateSourceId(fullAddress) {
  return crypto
    .createHash('sha1')
    .update((fullAddress || '').toLowerCase().replace(/\s+/g, ' ').trim())
    .digest('hex')
    .slice(0, 16);
}

module.exports = { normalizeAddress, generateSourceId };
