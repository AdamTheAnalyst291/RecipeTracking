-- Receipt-matched splits (card $4, ADR-27). Adds one table only; nothing here drops or rewrites
-- anything.
--
-- Which bank charge a receipt was split onto, once the person confirmed it. A receipt goes on
-- at most one charge and a charge takes at most one receipt. The split itself is in money_split,
-- as for any split; this row only remembers where it came from, so the receipt isn't offered
-- again and the charge isn't offered to another receipt.
CREATE TABLE receipt_transaction (
  receipt_id     UNIQUEIDENTIFIER NOT NULL CONSTRAINT pk_receipt_transaction PRIMARY KEY,
  household_id   UNIQUEIDENTIFIER NOT NULL,
  transaction_id UNIQUEIDENTIFIER NOT NULL CONSTRAINT uq_receipt_transaction_transaction UNIQUE,
  confirmed_at   DATETIME2(3)     NOT NULL CONSTRAINT df_receipt_transaction_confirmed DEFAULT SYSUTCDATETIME(),
  CONSTRAINT fk_receipt_transaction_receipt FOREIGN KEY (receipt_id, household_id) REFERENCES receipt (id, household_id),
  CONSTRAINT fk_receipt_transaction_transaction FOREIGN KEY (transaction_id, household_id) REFERENCES money_transaction (id, household_id)
);
