function initializeSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS leads (
      id                     INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id              TEXT UNIQUE,
      address_raw            TEXT NOT NULL,
      address_normalized     TEXT,
      street                 TEXT,
      city                   TEXT,
      state                  TEXT DEFAULT 'MO',
      zip                    TEXT,
      county                 TEXT,
      lead_type              TEXT CHECK(lead_type IN ('pre_foreclosure','short_sale')) NOT NULL,
      filing_date            TEXT,
      filing_type            TEXT,
      assessed_value         REAL,
      beds                   INTEGER,
      baths                  REAL,
      sqft                   INTEGER,

      owner_name             TEXT,
      owner_first_name       TEXT,
      owner_last_name        TEXT,
      owner_mailing_address  TEXT,
      owner_mailing_city     TEXT,
      owner_mailing_state    TEXT,
      owner_mailing_zip      TEXT,
      phones                 TEXT,        -- JSON: [{number,type,dnc}]
      primary_phone          TEXT,
      primary_phone_type     TEXT,
      dnc_status             INTEGER DEFAULT 0,
      absentee_owner         INTEGER DEFAULT 0,
      estimated_value        REAL,
      loan_balance           REAL,
      equity_pct             REAL,
      motivation_tags        TEXT,        -- JSON array
      propstream_enriched    INTEGER DEFAULT 0,

      lat                    REAL,
      lng                    REAL,

      lead_score             INTEGER DEFAULT 0,

      compliance_status      TEXT DEFAULT 'pending'
                               CHECK(compliance_status IN ('pending','approved','rejected','manual_review')),
      compliance_notes       TEXT,
      compliance_checked_at  TEXT,

      pipeline_status        TEXT DEFAULT 'new'
                               CHECK(pipeline_status IN ('new','enriched','compliance_check','approved','contacted','responded','converted','dead')),

      quo_contact_id         TEXT,
      last_outreach_at       TEXT,
      follow_up_date         TEXT,

      created_at             TEXT DEFAULT (datetime('now')),
      updated_at             TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS outreach_log (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      lead_id        INTEGER NOT NULL REFERENCES leads(id),
      channel        TEXT DEFAULT 'sms'
                       CHECK(channel IN ('sms','call','email','task')),
      direction      TEXT DEFAULT 'outbound'
                       CHECK(direction IN ('outbound','inbound')),
      status         TEXT DEFAULT 'draft'
                       CHECK(status IN ('draft','queued','sent','delivered','failed','responded','opted_out')),
      message_text   TEXT,
      quo_message_id TEXT,
      notes          TEXT,
      created_at     TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS opt_outs (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      phone      TEXT UNIQUE NOT NULL,
      source     TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS pipeline_events (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      lead_id     INTEGER NOT NULL REFERENCES leads(id),
      from_status TEXT,
      to_status   TEXT,
      notes       TEXT,
      created_at  TEXT DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_leads_county     ON leads(county);
    CREATE INDEX IF NOT EXISTS idx_leads_pipeline   ON leads(pipeline_status);
    CREATE INDEX IF NOT EXISTS idx_leads_compliance ON leads(compliance_status);
    CREATE INDEX IF NOT EXISTS idx_leads_score      ON leads(lead_score DESC);
    CREATE INDEX IF NOT EXISTS idx_leads_created    ON leads(created_at);
    CREATE INDEX IF NOT EXISTS idx_leads_address    ON leads(address_normalized);
    CREATE INDEX IF NOT EXISTS idx_leads_phone      ON leads(primary_phone);
    CREATE INDEX IF NOT EXISTS idx_outreach_lead    ON outreach_log(lead_id);
    CREATE INDEX IF NOT EXISTS idx_outreach_created ON outreach_log(created_at);
  `);
}

module.exports = { initializeSchema };
