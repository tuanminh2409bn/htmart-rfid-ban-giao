import React from 'react';
import { STOCK_ALERT_STATUS_META } from '@/lib/alerts';
import { PRINT_JOB_STATUS_META } from '@/lib/print-jobs';
import { RECEIPT_STATUS_META } from '@/lib/receipts';
import { TAG_ALERT_STATUS_META } from '@/lib/tag-alerts';
import type { PrintJobStatus, ReceiptStatus, StockAlert, TagAlertStatus } from '@/lib/types';
import { IconAlertCircle, IconCheckCircle, IconClock, IconWarningTriangle } from './Icons';

export function ReceiptStatusBadge({ status }: { status: ReceiptStatus }) {
  const meta = RECEIPT_STATUS_META[status];
  return (
    <span className={`status-pill ${meta.pillClass}`}>
      {status === 'posted' ? (
        <IconCheckCircle size={13} />
      ) : status === 'cancelled' || status === 'reversed' ? (
        <IconAlertCircle size={13} />
      ) : status === 'pending' ? (
        <IconWarningTriangle size={13} />
      ) : (
        <IconClock size={13} />
      )}
      <span>{meta.label}</span>
    </span>
  );
}

export function InventoryStatusBadge({ status }: { status: 'open' | 'posted' }) {
  if (status === 'posted') {
    return (
      <span className="status-pill approved">
        <IconCheckCircle size={13} />
        <span>Đã chốt</span>
      </span>
    );
  }
  return (
    <span className="status-pill preview">
      <IconClock size={13} />
      <span>Đang mở</span>
    </span>
  );
}

export function StockAlertStatusBadge({ status }: { status: StockAlert['status'] }) {
  const meta = STOCK_ALERT_STATUS_META[status];
  return (
    <span className={`status-pill ${meta.pillClass}`}>
      {status === 'recovered' ? (
        <IconCheckCircle size={13} />
      ) : status === 'acknowledged' ? (
        <IconClock size={13} />
      ) : (
        <IconAlertCircle size={13} />
      )}
      <span>{meta.label}</span>
    </span>
  );
}

export function PrintJobStatusBadge({ status }: { status: PrintJobStatus }) {
  const meta = PRINT_JOB_STATUS_META[status];
  return (
    <span className={`status-pill ${meta.pillClass}`}>
      {status === 'assigned' ? (
        <IconCheckCircle size={13} />
      ) : status === 'voided' || status === 'rejected' || status === 'not_sent' ? (
        <IconAlertCircle size={13} />
      ) : status === 'needs_check' ? (
        <IconWarningTriangle size={13} />
      ) : (
        <IconClock size={13} />
      )}
      <span>{meta.label}</span>
    </span>
  );
}

export function TagAlertStatusBadge({ status }: { status: TagAlertStatus }) {
  const meta = TAG_ALERT_STATUS_META[status];
  return (
    <span className={`status-pill ${meta.pillClass}`}>
      {status === 'acknowledged' ? <IconCheckCircle size={13} /> : <IconAlertCircle size={13} />}
      <span>{meta.label}</span>
    </span>
  );
}
