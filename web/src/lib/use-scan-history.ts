'use client';

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSession } from '@/context/SessionContext';
import { htmartApi } from './api';

type Reader<T> = (signal: AbortSignal) => Promise<T>;

type Settled<T> = { status: 'success'; data: T } | { status: 'error'; error: unknown };
type Resource<T> = { status: 'idle' } | { status: 'loading' } | Settled<T>;
type Download = { status: 'idle' } | { status: 'downloading' } | { status: 'error'; error: unknown };

function useReportResource<T>(read: Reader<T> | null) {
  const [revision, setRevision] = useState(0);
  const [settled, setSettled] = useState<{ read: Reader<T>; revision: number; result: Settled<T> } | null>(null);

  useLayoutEffect(() => {
    if (!read) return;
    const controller = new AbortController();
    const save = (result: Settled<T>) => {
      if (!controller.signal.aborted) setSettled({ read, revision, result });
    };
    void read(controller.signal).then(
      data => save({ status: 'success', data }),
      error => save({ status: 'error', error }),
    );
    return () => controller.abort();
  }, [read, revision]);

  const resource: Resource<T> = read === null ? { status: 'idle' }
    : settled?.read === read && settled.revision === revision ? settled.result : { status: 'loading' };
  const reload = useCallback(() => setRevision(current => current + 1), []);
  return { resource, reload };
}

export function useScanHistory(warehouseId: string) {
  const { token, handleUnauthorized } = useSession();
  const requestOptions = useCallback((signal: AbortSignal) => ({
    signal,
    onUnauthorized: () => { if (!signal.aborted) handleUnauthorized(); },
  }), [handleUnauthorized]);

  const readSessions = useMemo(() => token && warehouseId
    ? (signal: AbortSignal) => htmartApi.listScanHistory(token, warehouseId, requestOptions(signal))
    : null, [token, warehouseId, requestOptions]);
  const [selection, setSelection] = useState<{ scope: typeof readSessions; id: string } | null>(null);
  const sessionId = selection?.scope === readSessions ? selection.id : '';
  const readReport = useMemo(() => token && warehouseId && sessionId
    ? (signal: AbortSignal) => htmartApi.getScanHistoryReport(token, warehouseId, sessionId, requestOptions(signal))
    : null, [token, warehouseId, sessionId, requestOptions]);

  const { resource: sessions, reload: reloadSessions } = useReportResource(readSessions);
  const { resource: report, reload: reloadReport } = useReportResource(readReport);
  const [exported, setExported] = useState<{ scope: typeof readReport; result: Download } | null>(null);
  const exportAbort = useRef<AbortController | null>(null);
  const cancelDownload = useCallback(() => {
    exportAbort.current?.abort();
    exportAbort.current = null;
  }, []);
  useLayoutEffect(() => cancelDownload, [readReport, cancelDownload]);

  const download: Download = exported?.scope === readReport ? exported.result : { status: 'idle' };
  const canDownload = report.status === 'success' && download.status !== 'downloading';

  function selectSession(nextId: string) {
    const id = nextId.trim();
    if (id === sessionId || !readSessions) return;
    cancelDownload();
    setExported(null);
    setSelection(id ? { scope: readSessions, id } : null);
  }

  function refreshReport() {
    cancelDownload();
    setExported(null);
    reloadReport();
  }

  async function downloadExcel() {
    if (!canDownload || !token || !readReport || exportAbort.current) return;
    const controller = new AbortController();
    exportAbort.current = controller;
    setExported({ scope: readReport, result: { status: 'downloading' } });
    try {
      const { workbook, filename } = await htmartApi.exportScanHistoryXlsx(
        token, warehouseId, sessionId, requestOptions(controller.signal),
      );
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(workbook);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      try {
        document.body.appendChild(link);
        link.click();
      } finally {
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      setExported(null);
    } catch (error) {
      if (!controller.signal.aborted) setExported({ scope: readReport, result: { status: 'error', error } });
    } finally {
      if (exportAbort.current === controller) exportAbort.current = null;
    }
  }

  return { sessions, sessionId, report, download, canDownload, selectSession, reloadSessions, refreshReport, downloadExcel };
}
