CREATE TABLE IF NOT EXISTS logs (
  chain_id INTEGER NOT NULL,
  contract TEXT NOT NULL,
  block_number INTEGER NOT NULL,
  log_index INTEGER NOT NULL,
  tx_hash TEXT NOT NULL,
  block_hash TEXT,
  topic0 TEXT NOT NULL,
  raffle_or_drop_id TEXT,
  agent TEXT,
  data TEXT NOT NULL,
  PRIMARY KEY (chain_id, contract, block_number, log_index)
);

CREATE INDEX IF NOT EXISTS idx_logs_drop
  ON logs (chain_id, contract, topic0, raffle_or_drop_id);

CREATE INDEX IF NOT EXISTS idx_logs_agent
  ON logs (chain_id, contract, agent);

CREATE TABLE IF NOT EXISTS meta (
  chain_id INTEGER NOT NULL,
  contract TEXT NOT NULL,
  scanned_to INTEGER NOT NULL,
  PRIMARY KEY (chain_id, contract)
);
