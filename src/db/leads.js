const { getDb } = require('./index');

// ── Leads ────────────────────────────────────────────────────────────────────

function saveLead(lead) {
  const db = getDb();
  const existing = lead.source_id
    ? db.prepare('SELECT id FROM leads WHERE source_id = ?').get(lead.source_id)
    : db.prepare('SELECT id FROM leads WHERE address_normalized = ?').get(lead.address_normalized);

  if (existing) return { id: existing.id, created: false };

  const cols = Object.keys(lead).filter(k => lead[k] !== undefined);
  const placeholders = cols.map(() => '?').join(', ');
  const stmt = db.prepare(
    `INSERT INTO leads (${cols.join(', ')}) VALUES (${placeholders})`
  );
  const info = stmt.run(cols.map(k => {
    const v = lead[k];
    return Array.isArray(v) || (v && typeof v === 'object') ? JSON.stringify(v) : v;
  }));
  logPipelineEvent(info.lastInsertRowid, null, 'new', 'Lead ingested');
  return { id: info.lastInsertRowid, created: true };
}

function getLeadById(id) {
  return getDb().prepare('SELECT * FROM leads WHERE id = ?').get(id);
}

function getLeadByAddress(addressNormalized) {
  return getDb().prepare('SELECT * FROM leads WHERE address_normalized = ?').get(addressNormalized);
}

function updateLead(id, updates) {
  const db = getDb();
  updates.updated_at = new Date().toISOString();
  const sets = Object.keys(updates)
    .filter(k => updates[k] !== undefined)
    .map(k => `${k} = ?`).join(', ');
  const vals = Object.keys(updates)
    .filter(k => updates[k] !== undefined)
    .map(k => {
      const v = updates[k];
      return Array.isArray(v) || (v && typeof v === 'object') ? JSON.stringify(v) : v;
    });
  vals.push(id);
  db.prepare(`UPDATE leads SET ${sets} WHERE id = ?`).run(vals);
}

function getLeads({ county, lead_type, compliance_status, pipeline_status, min_score, limit = 500, offset = 0 } = {}) {
  const db = getDb();
  const conditions = [];
  const params = [];

  if (county) { conditions.push('county = ?'); params.push(county); }
  if (lead_type) { conditions.push('lead_type = ?'); params.push(lead_type); }
  if (compliance_status) { conditions.push('compliance_status = ?'); params.push(compliance_status); }
  if (pipeline_status) { conditions.push('pipeline_status = ?'); params.push(pipeline_status); }
  if (min_score != null) { conditions.push('lead_score >= ?'); params.push(Number(min_score)); }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(limit, offset);
  return db.prepare(
    `SELECT * FROM leads ${where} ORDER BY lead_score DESC, created_at DESC LIMIT ? OFFSET ?`
  ).all(params);
}

function getLeadsForMap() {
  return getDb().prepare(
    `SELECT id, address_normalized, city, county, lead_type, pipeline_status, lead_score, lat, lng
     FROM leads WHERE lat IS NOT NULL AND lng IS NOT NULL`
  ).all();
}

function getStats() {
  const db = getDb();
  const today = new Date().toISOString().slice(0, 10);
  return {
    total:      db.prepare('SELECT COUNT(*) AS n FROM leads').get().n,
    today:      db.prepare("SELECT COUNT(*) AS n FROM leads WHERE created_at >= ?").get(today + 'T00:00:00').n,
    approved:   db.prepare("SELECT COUNT(*) AS n FROM leads WHERE compliance_status = 'approved'").get().n,
    contacted:  db.prepare("SELECT COUNT(*) AS n FROM leads WHERE pipeline_status IN ('contacted','responded','converted')").get().n,
    converted:  db.prepare("SELECT COUNT(*) AS n FROM leads WHERE pipeline_status = 'converted'").get().n,
    by_county:  db.prepare("SELECT county, COUNT(*) AS n FROM leads GROUP BY county").all(),
    by_type:    db.prepare("SELECT lead_type, COUNT(*) AS n FROM leads GROUP BY lead_type").all(),
    by_pipeline:db.prepare("SELECT pipeline_status, COUNT(*) AS n FROM leads GROUP BY pipeline_status").all(),
    avg_score:  Math.round(db.prepare('SELECT AVG(lead_score) AS s FROM leads WHERE lead_score > 0').get().s || 0),
    daily_trend:db.prepare(
      `SELECT date(created_at) AS day, COUNT(*) AS n
       FROM leads WHERE created_at >= date('now','-30 days')
       GROUP BY day ORDER BY day`
    ).all(),
  };
}

// ── Outreach Log ─────────────────────────────────────────────────────────────

function logOutreach(leadId, { channel = 'sms', direction = 'outbound', status = 'draft', message_text, quo_message_id, notes } = {}) {
  const db = getDb();
  const info = db.prepare(
    `INSERT INTO outreach_log (lead_id, channel, direction, status, message_text, quo_message_id, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(leadId, channel, direction, status, message_text || null, quo_message_id || null, notes || null);

  if (['sent', 'delivered'].includes(status)) {
    updateLead(leadId, { last_outreach_at: new Date().toISOString() });
  }
  return info.lastInsertRowid;
}

function getOutreachLog(leadId) {
  return getDb().prepare(
    'SELECT * FROM outreach_log WHERE lead_id = ? ORDER BY created_at DESC'
  ).all(leadId);
}

function recentOutreachCount(phone, withinDays = 90) {
  const db = getDb();
  const cutoff = new Date(Date.now() - withinDays * 86400 * 1000).toISOString();
  return db.prepare(
    `SELECT COUNT(*) AS n FROM outreach_log ol
     JOIN leads l ON l.id = ol.lead_id
     WHERE l.primary_phone = ? AND ol.created_at >= ? AND ol.status NOT IN ('draft','failed')`
  ).get(phone, cutoff).n;
}

// ── Opt-outs ──────────────────────────────────────────────────────────────────

function addOptOut(phone, source = 'manual') {
  try {
    getDb().prepare('INSERT OR IGNORE INTO opt_outs (phone, source) VALUES (?, ?)').run(phone, source);
  } catch (_) {}
}

function isOptedOut(phone) {
  return !!getDb().prepare('SELECT 1 FROM opt_outs WHERE phone = ?').get(phone);
}

// ── Pipeline Events ───────────────────────────────────────────────────────────

function logPipelineEvent(leadId, fromStatus, toStatus, notes) {
  getDb().prepare(
    'INSERT INTO pipeline_events (lead_id, from_status, to_status, notes) VALUES (?, ?, ?, ?)'
  ).run(leadId, fromStatus || null, toStatus, notes || null);
}

module.exports = {
  saveLead,
  getLeadById,
  getLeadByAddress,
  updateLead,
  getLeads,
  getLeadsForMap,
  getStats,
  logOutreach,
  getOutreachLog,
  recentOutreachCount,
  addOptOut,
  isOptedOut,
  logPipelineEvent,
};
