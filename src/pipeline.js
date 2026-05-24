/**
 * Daily lead automation pipeline:
 *   1. Ingest new leads from Foreclosure.com email alerts
 *   2. Normalize addresses + deduplicate
 *   3. Enrich via PropStream (owner, phones, value, equity)
 *   4. Geocode for map view
 *   5. Calculate lead score
 *   6. Run compliance checks
 *   7. Queue approved leads in Quo as drafts (or auto-send if enabled)
 */
require('dotenv').config();
const { fetchEmailLeads }                    = require('./ingest/emailParser');
const { normalizeAddress, generateSourceId } = require('./enrich/addressNormalizer');
const { enrichLead, verifyPhoneType }        = require('./enrich/propstream');
const { geocode }                             = require('./enrich/geocoder');
const { checkCompliance, calculateLeadScore }= require('./compliance/checker');
const { queueOutreach }                      = require('./outreach/quo');
const {
  saveLead, getLeads, updateLead, logPipelineEvent,
} = require('./db/leads');

const MIN_SCORE = parseInt(process.env.OUTREACH_MIN_SCORE || '50', 10);

async function runPipeline() {
  const stats = {
    ingested: 0, new: 0, duplicate: 0, enriched: 0,
    approved: 0, manual_review: 0, rejected: 0, queued: 0, errors: [],
  };

  console.log('[pipeline] Step 1: Fetching email leads…');
  let rawLeads = [];
  try {
    rawLeads = await fetchEmailLeads();
    stats.ingested = rawLeads.length;
    console.log(`[pipeline] Fetched ${rawLeads.length} lead(s) from email`);
  } catch (err) {
    stats.errors.push(`Email fetch: ${err.message}`);
    console.error('[pipeline] Email fetch error:', err.message);
  }

  // Step 2: Normalize + deduplicate
  for (const raw of rawLeads) {
    try {
      const addr = normalizeAddress(raw.address_raw);
      raw.address_normalized = addr.normalized;
      raw.street = addr.street || raw.street;
      raw.city   = addr.city   || raw.city;
      raw.state  = addr.state  || 'MO';
      raw.zip    = addr.zip    || raw.zip;
      raw.source_id = raw.source_id || generateSourceId(addr.normalized);

      const { id, created } = saveLead(raw);
      raw._dbId = id;
      if (created) stats.new++;
      else         stats.duplicate++;
    } catch (err) {
      stats.errors.push(`Save lead: ${err.message}`);
    }
  }

  // Step 3: Enrich all un-enriched leads (new from this run + existing backlog)
  const toEnrich = getLeads({ pipeline_status: 'new', limit: 100 });
  console.log(`[pipeline] Step 3: Enriching ${toEnrich.length} lead(s) via PropStream…`);

  for (const lead of toEnrich) {
    try {
      const enrichment = await enrichLead(lead);
      if (!enrichment) continue;

      // If phone type unknown, try AbstractAPI verification
      if (enrichment.primary_phone && (!enrichment.primary_phone_type || enrichment.primary_phone_type === 'unknown')) {
        const type = await verifyPhoneType(enrichment.primary_phone);
        if (type) enrichment.primary_phone_type = type;
      }

      updateLead(lead.id, { ...enrichment, pipeline_status: 'enriched' });
      logPipelineEvent(lead.id, 'new', 'enriched', 'PropStream enrichment complete');
      stats.enriched++;

      // Geocode
      const addressStr = `${lead.street || lead.address_normalized}, ${lead.city}, MO ${lead.zip || ''}`;
      const coords = await geocode(addressStr);
      if (coords) updateLead(lead.id, { lat: coords.lat, lng: coords.lng });
    } catch (err) {
      stats.errors.push(`Enrich lead ${lead.id}: ${err.message}`);
    }
  }

  // Step 4: Compliance check all enriched leads
  const toCheck = getLeads({ pipeline_status: 'enriched', limit: 200 });
  console.log(`[pipeline] Step 4: Compliance checks on ${toCheck.length} lead(s)…`);

  for (const lead of toCheck) {
    try {
      const score  = calculateLeadScore(lead);
      updateLead(lead.id, { lead_score: score });

      const result = await checkCompliance(lead);
      updateLead(lead.id, {
        compliance_status:      result.status,
        compliance_notes:       result.notes,
        compliance_checked_at:  new Date().toISOString(),
        pipeline_status:        result.status === 'approved' ? 'approved' : 'compliance_check',
      });
      logPipelineEvent(lead.id, 'enriched', result.status, result.notes);

      if (result.status === 'approved')        stats.approved++;
      else if (result.status === 'manual_review') stats.manual_review++;
      else                                        stats.rejected++;
    } catch (err) {
      stats.errors.push(`Compliance lead ${lead.id}: ${err.message}`);
    }
  }

  // Step 5: Queue approved leads in Quo
  const toQueue = getLeads({ compliance_status: 'approved', pipeline_status: 'approved', min_score: MIN_SCORE, limit: 100 });
  console.log(`[pipeline] Step 5: Queuing ${toQueue.length} approved lead(s) in Quo…`);

  for (const lead of toQueue) {
    try {
      await queueOutreach(lead);
      stats.queued++;
    } catch (err) {
      stats.errors.push(`Queue lead ${lead.id}: ${err.message}`);
    }
  }

  console.log('[pipeline] Done:', stats);
  return stats;
}

module.exports = { runPipeline };
