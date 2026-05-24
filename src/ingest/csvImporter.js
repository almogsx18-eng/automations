/**
 * Imports Foreclosure.com CSV exports.
 * Supports both the standard Foreclosure.com export format and custom column mappings.
 */
const { parse } = require('csv-parse/sync');
const { generateSourceId } = require('../enrich/addressNormalizer');
const fs = require('fs');

const COLUMN_MAP = {
  address:      ['PropertyAddress', 'Address', 'Property Address', 'property_address'],
  city:         ['PropertyCity', 'City', 'property_city'],
  state:        ['PropertyState', 'State', 'property_state'],
  zip:          ['PropertyZip', 'Zip', 'ZipCode', 'property_zip'],
  county:       ['County', 'county'],
  lead_type:    ['LeadType', 'Lead Type', 'Type', 'lead_type'],
  filing_date:  ['FilingDate', 'Filing Date', 'filing_date'],
  filing_type:  ['FilingType', 'Filing Type', 'filing_type'],
  assessed_value: ['AssessedValue', 'Assessed Value', 'AskingPrice', 'asking_price'],
  beds:         ['Beds', 'Bedrooms', 'BedCount', 'beds'],
  baths:        ['Baths', 'Bathrooms', 'BathCount', 'baths'],
  sqft:         ['SquareFeet', 'Sqft', 'SqFt', 'sqft'],
};

function resolveColumn(headers, candidates) {
  for (const c of candidates) {
    const found = headers.find(h => h.trim().toLowerCase() === c.toLowerCase());
    if (found) return found;
  }
  return null;
}

function normalizeLeadType(raw) {
  if (!raw) return 'pre_foreclosure';
  const s = raw.toLowerCase();
  if (s.includes('short')) return 'short_sale';
  return 'pre_foreclosure';
}

function normalizeCounty(raw) {
  if (!raw) return null;
  const s = raw.trim().replace(/\s+/g, ' ');
  if (/st\.?\s*louis\s*city/i.test(s))    return 'St. Louis City';
  if (/st\.?\s*charles/i.test(s))         return 'St. Charles County';
  if (/st\.?\s*louis/i.test(s))           return 'St. Louis County';
  return s;
}

const TARGET_COUNTIES = new Set([
  'st. louis city', 'st. louis county', 'st. charles county',
]);

function importCsv(csvContent) {
  const records = parse(csvContent, {
    columns:          true,
    skip_empty_lines: true,
    trim:             true,
  });

  if (!records.length) return [];

  const headers = Object.keys(records[0]);
  const colMap  = {};
  for (const [field, candidates] of Object.entries(COLUMN_MAP)) {
    colMap[field] = resolveColumn(headers, candidates);
  }

  const leads = [];

  for (const row of records) {
    const street = colMap.address  ? row[colMap.address]  : '';
    const city   = colMap.city     ? row[colMap.city]     : '';
    const state  = colMap.state    ? row[colMap.state]    : 'MO';
    const zip    = colMap.zip      ? row[colMap.zip]      : '';
    const county = colMap.county   ? normalizeCounty(row[colMap.county]) : null;

    if (!street) continue;
    if (county && !TARGET_COUNTIES.has(county.toLowerCase())) continue;

    const full_address = `${street}, ${city}, ${state} ${zip}`.trim().replace(/\s+,/, ',');
    const lead_type    = normalizeLeadType(colMap.lead_type ? row[colMap.lead_type] : '');
    const filing_date  = colMap.filing_date ? normalizeDate(row[colMap.filing_date]) : null;
    const assessed_val = colMap.assessed_value ? parseFloat((row[colMap.assessed_value] || '').replace(/[$,]/g, '')) || null : null;

    leads.push({
      source_id:      generateSourceId(full_address),
      address_raw:    full_address,
      street,
      city,
      state:          state || 'MO',
      zip,
      county,
      lead_type,
      filing_date,
      filing_type:    colMap.filing_type ? row[colMap.filing_type] || null : null,
      assessed_value: isNaN(assessed_val) ? null : assessed_val,
      beds:           colMap.beds  ? parseInt(row[colMap.beds])  || null : null,
      baths:          colMap.baths ? parseFloat(row[colMap.baths]) || null : null,
      sqft:           colMap.sqft  ? parseInt((row[colMap.sqft] || '').replace(/,/g, '')) || null : null,
    });
  }

  // Deduplicate within file
  const seen = new Set();
  return leads.filter(l => {
    if (seen.has(l.source_id)) return false;
    seen.add(l.source_id);
    return true;
  });
}

function importCsvFile(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  return importCsv(content);
}

function normalizeDate(str) {
  if (!str) return null;
  const parts = str.split(/[\/\-]/);
  if (parts.length !== 3) return str;
  let [m, d, y] = parts;
  if (parseInt(m) > 12) [m, d] = [d, m]; // handle D/M/Y
  if (y.length === 2) y = '20' + y;
  return `${y}-${m.padStart(2,'0')}-${d.padStart(2,'0')}`;
}

module.exports = { importCsv, importCsvFile };
