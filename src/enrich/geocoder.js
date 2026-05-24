/**
 * Geocodes addresses using the free US Census Geocoder API.
 * No API key required.
 */
const axios = require('axios');

const CENSUS_URL = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress';

async function geocode(fullAddress) {
  try {
    const res = await axios.get(CENSUS_URL, {
      params: {
        address:   fullAddress,
        benchmark: 'Public_AR_Current',
        format:    'json',
      },
      timeout: 8000,
    });

    const matches = res.data?.result?.addressMatches;
    if (!matches || !matches.length) return null;

    const { x: lng, y: lat } = matches[0].coordinates;
    return { lat: parseFloat(lat), lng: parseFloat(lng) };
  } catch (err) {
    console.warn(`[geocoder] Failed for "${fullAddress}": ${err.message}`);
    return null;
  }
}

module.exports = { geocode };
