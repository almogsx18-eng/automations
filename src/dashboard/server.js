require('dotenv').config();
const express  = require('express');
const multer   = require('multer');
const path     = require('path');
const {
  getLeads, getLeadById, updateLead, getStats, getLeadsForMap,
  getOutreachLog, logOutreach, addOptOut, logPipelineEvent,
} = require('../db/leads');
const { importCsv }           = require('../ingest/csvImporter');
const { saveLead }            = require('../db/leads');
const { normalizeAddress, generateSourceId } = require('../enrich/addressNormalizer');
const { checkCompliance, calculateLeadScore } = require('../compliance/checker');
const { queueOutreach, handleInboundMessage, buildSmsText } = require('../outreach/quo');
const { runPipeline }         = require('../pipeline');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

function createServer() {
  const app = express();
  app.use(express.json());
  app.use(express.static(path.join(__dirname, 'public')));

  // ── Leads ────────────────────────────────────────────────────────────────

  app.get('/api/leads', (req, res) => {
    const leads = getLeads(req.query);
    res.json(leads);
  });

  app.get('/api/leads/map', (req, res) => {
    res.json(getLeadsForMap());
  });

  app.get('/api/leads/:id', (req, res) => {
    const lead = getLeadById(parseInt(req.params.id));
    if (!lead) return res.status(404).json({ error: 'Not found' });
    const outreach = getOutreachLog(lead.id);
    res.json({ ...lead, outreach_log: outreach });
  });

  app.patch('/api/leads/:id', (req, res) => {
    const allowed = ['pipeline_status', 'follow_up_date', 'compliance_status', 'compliance_notes'];
    const updates = {};
    for (const k of allowed) if (req.body[k] !== undefined) updates[k] = req.body[k];
    if (!Object.keys(updates).length) return res.status(400).json({ error: 'No valid fields' });
    updateLead(parseInt(req.params.id), updates);
    res.json({ ok: true });
  });

  app.post('/api/leads/:id/approve', async (req, res) => {
    const lead = getLeadById(parseInt(req.params.id));
    if (!lead) return res.status(404).json({ error: 'Not found' });
    updateLead(lead.id, { compliance_status: 'approved', pipeline_status: 'approved' });
    logPipelineEvent(lead.id, lead.pipeline_status, 'approved', 'Manually approved');
    res.json({ ok: true });
  });

  app.post('/api/leads/:id/reject', (req, res) => {
    const lead = getLeadById(parseInt(req.params.id));
    if (!lead) return res.status(404).json({ error: 'Not found' });
    const note = req.body.reason || 'Manually rejected';
    updateLead(lead.id, {
      compliance_status: 'rejected',
      pipeline_status:   'dead',
      compliance_notes:  note,
    });
    logPipelineEvent(lead.id, lead.pipeline_status, 'dead', note);
    res.json({ ok: true });
  });

  app.post('/api/leads/:id/send-sms', async (req, res) => {
    try {
      const lead = getLeadById(parseInt(req.params.id));
      if (!lead) return res.status(404).json({ error: 'Not found' });
      const result = await queueOutreach(lead);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/leads/:id/sms-preview', (req, res) => {
    const lead = getLeadById(parseInt(req.params.id));
    if (!lead) return res.status(404).json({ error: 'Not found' });
    res.json({ message: buildSmsText(lead) });
  });

  app.post('/api/leads/:id/outreach', (req, res) => {
    const { channel, direction, status, message_text, notes } = req.body;
    const id = logOutreach(parseInt(req.params.id), { channel, direction, status, message_text, notes });
    res.json({ id });
  });

  // Inbound webhook from Quo/Zapier for opt-outs and replies
  app.post('/api/webhook/inbound', (req, res) => {
    const { lead_id, message } = req.body;
    const lead = getLeadById(parseInt(lead_id));
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    const result = handleInboundMessage(lead, message);
    res.json(result);
  });

  // ── CSV Upload ───────────────────────────────────────────────────────────

  app.post('/api/upload/csv', upload.single('file'), (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
      const content = req.file.buffer.toString('utf8');
      const raw     = importCsv(content);
      let added = 0, dupes = 0;
      for (const r of raw) {
        const addr = normalizeAddress(r.address_raw);
        r.address_normalized = addr.normalized;
        r.source_id = r.source_id || generateSourceId(addr.normalized);
        const { created } = saveLead(r);
        if (created) added++; else dupes++;
      }
      res.json({ parsed: raw.length, added, dupes });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Manual Lead Entry ────────────────────────────────────────────────────

  app.post('/api/leads', (req, res) => {
    try {
      const required = ['address_raw', 'lead_type'];
      for (const f of required) {
        if (!req.body[f]) return res.status(400).json({ error: `Missing field: ${f}` });
      }
      const addr = normalizeAddress(req.body.address_raw);
      const lead = {
        ...req.body,
        address_normalized: addr.normalized,
        street: addr.street,
        city:   addr.city,
        state:  addr.state || 'MO',
        zip:    addr.zip,
        source_id: generateSourceId(addr.normalized),
      };
      const { id, created } = saveLead(lead);
      if (!created) return res.json({ id, duplicate: true });
      res.status(201).json({ id });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Pipeline ─────────────────────────────────────────────────────────────

  app.post('/api/pipeline/run', async (req, res) => {
    try {
      const result = await runPipeline();
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Re-run compliance on a single lead
  app.post('/api/leads/:id/recheck', async (req, res) => {
    try {
      const lead = getLeadById(parseInt(req.params.id));
      if (!lead) return res.status(404).json({ error: 'Not found' });
      const score  = calculateLeadScore(lead);
      const result = await checkCompliance(lead);
      updateLead(lead.id, {
        lead_score:             score,
        compliance_status:      result.status,
        compliance_notes:       result.notes,
        compliance_checked_at:  new Date().toISOString(),
      });
      res.json({ score, ...result });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Stats ────────────────────────────────────────────────────────────────

  app.get('/api/stats', (req, res) => {
    res.json(getStats());
  });

  // ── Opt-outs ─────────────────────────────────────────────────────────────

  app.post('/api/optouts', (req, res) => {
    const { phone, source } = req.body;
    if (!phone) return res.status(400).json({ error: 'phone required' });
    addOptOut(phone.replace(/\D/g,'').replace(/^1/,''), source || 'manual');
    res.json({ ok: true });
  });

  return app;
}

module.exports = { createServer };
