import { createHash, randomBytes } from 'node:crypto';
import { dinhDanh, LoiNhapKho } from '../poc/nhap-kho.mjs';

const codeFormat = /^[A-Za-z0-9_-]{43}$/;
const digest = code => createHash('sha256').update(code).digest('hex');
const unavailable = () => new LoiNhapKho('RECEIPT_WORK_REQUIRED', 403);

export function receiptWork(registry) {
  return {
    async issue(customerId, accountId, receiptId) {
      dinhDanh(accountId);
      dinhDanh(receiptId);
      const code = randomBytes(32).toString('base64url');
      const { rows: [row] } = await registry.query(`WITH expired AS (
        DELETE FROM onboarding_receipt_work WHERE expires_at<=statement_timestamp()
      ) INSERT INTO onboarding_receipt_work (code_hash, customer_id, account_id, receipt_id, claim_until, expires_at)
        VALUES ($1,$2,$3,$4,statement_timestamp()+interval '5 minutes',statement_timestamp()+interval '12 hours')
        RETURNING claim_until`, [digest(code), customerId, accountId, receiptId]);
      return { code, expiresAt: row.claim_until };
    },
    async redeem(entry, code) {
      if (typeof code !== 'string' || !codeFormat.test(code)) throw unavailable();
      const { rows: [row] } = await registry.query(`UPDATE onboarding_receipt_work SET device_id=$3
        WHERE code_hash=$1 AND customer_id=$2 AND expires_at>statement_timestamp()
          AND (device_id=$3 OR (device_id IS NULL AND claim_until>statement_timestamp()))
        RETURNING account_id, receipt_id, expires_at`, [digest(code), entry.tenantId, entry.id]);
      if (!row) throw unavailable();
      return { accountId: row.account_id, receiptId: row.receipt_id, expiresAt: row.expires_at };
    },
    async account(entry, receiptId, code) {
      if (typeof code !== 'string' || !codeFormat.test(code)) throw unavailable();
      const { rows: [row] } = await registry.query(`SELECT account_id FROM onboarding_receipt_work
        WHERE code_hash=$1 AND customer_id=$2 AND device_id=$3 AND receipt_id=$4 AND expires_at>statement_timestamp()`,
      [digest(code), entry.tenantId, entry.id, receiptId]);
      if (!row) throw unavailable();
      return row.account_id;
    },
  };
}
