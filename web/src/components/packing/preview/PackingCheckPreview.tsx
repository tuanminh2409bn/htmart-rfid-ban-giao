'use client';

import React, { useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useSession } from '@/context/SessionContext';
import { PackingCheckWorkspace } from '../PackingCheckWorkspace';
import { createFx9600ReadSource } from './fx9600ReadSource';
import {
  createSimulatedPackingReadSource,
  PACKING_PREVIEW_SAMPLE,
  parseCustomEpcsText,
  SIMULATED_PACKING_SCENARIOS,
  type SimulatedPackingReadScenario,
} from './simulatedReadSource';

export function PackingCheckPreview({
  useFx9600 = false, packingTrial = false, cloud = false,
}: { useFx9600?: boolean; packingTrial?: boolean; cloud?: boolean }) {
  const { token, handleUnauthorized } = useSession();
  const source = useMemo(
    () => useFx9600 || cloud ? createFx9600ReadSource(token ?? '', handleUnauthorized, cloud) : null,
    [useFx9600, token, handleUnauthorized, cloud],
  );
  if (source) return <Fx9600PackingWorkspace source={source} key={token} packingTrial={packingTrial || cloud} isPreview={!cloud} />;
  return <PackingPreviewSession key={token} packingTrial={packingTrial} />;
}

function Fx9600PackingWorkspace({ source, packingTrial, isPreview }: {
  source: ReturnType<typeof createFx9600ReadSource>; packingTrial: boolean; isPreview: boolean;
}) {
  const initialReceiptId = useSearchParams().get('id') ?? '';
  return <PackingCheckWorkspace readSource={source} initialReceiptId={initialReceiptId} isPreview={isPreview} packingTrial={packingTrial} />;
}

function PackingPreviewSession({ packingTrial }: { packingTrial: boolean }) {
  const searchParams = useSearchParams();
  const initialReceiptId = searchParams.get('id') ?? '';

  const [scenario, setScenario] = useState<SimulatedPackingReadScenario>('exact-duplicate');
  const [customEpcsText, setCustomEpcsText] = useState<string>(PACKING_PREVIEW_SAMPLE.validEpc);

  const scenarioRef = useRef<SimulatedPackingReadScenario>(scenario);
  const customEpcsRef = useRef<string>(customEpcsText);
  scenarioRef.current = scenario;
  customEpcsRef.current = customEpcsText;

  const readSource = useMemo(
    () =>
      createSimulatedPackingReadSource({
        getScenario: () => scenarioRef.current,
        getCustomEpcs: () => parseCustomEpcsText(customEpcsRef.current),
      }),
    [],
  );

  const selectedOption = useMemo(
    () => SIMULATED_PACKING_SCENARIOS.find((item) => item.id === scenario),
    [scenario],
  );

  return (
    <PackingCheckWorkspace
      readSource={readSource}
      initialReceiptId={initialReceiptId}
      isPreview
      packingTrial={packingTrial}
      renderLookupHelpers={({ opening, selectedWarehouseId, onFillAndOpen }) => (
        <div className="packing-preview-hint-row">
          <span>
            Dữ liệu thử xem trước: kho{' '}
            <strong className="code-text">{PACKING_PREVIEW_SAMPLE.warehouseId}</strong> · phiếu{' '}
            <strong className="code-text">{PACKING_PREVIEW_SAMPLE.receiptId}</strong> · SKU{' '}
            <strong className="code-text">{PACKING_PREVIEW_SAMPLE.sku}</strong> · cá thể{' '}
            <strong className="code-text">{PACKING_PREVIEW_SAMPLE.itemId}</strong>
          </span>
          <div className="packing-sample-chip-row">
            <button
              type="button"
              className="btn btn-secondary btn-sm packing-sample-btn"
              disabled={!selectedWarehouseId || opening}
              onClick={() => onFillAndOpen(PACKING_PREVIEW_SAMPLE.receiptId)}
            >
              Mở nhanh {PACKING_PREVIEW_SAMPLE.receiptId}
            </button>
          </div>
        </div>
      )}
      renderReadSourceControls={({ disabled }) => (
        <div className="packing-sim-controls">
          <div className="packing-sim-select-group">
            <div className="packing-sim-label-row">
              <label htmlFor="packing-sim-scenario" className="field-label">
                Mô phỏng lượt đọc
              </label>
            </div>
            <select
              id="packing-sim-scenario"
              className="select-input"
              value={scenario}
              onChange={(event) => setScenario(event.target.value as SimulatedPackingReadScenario)}
              disabled={disabled}
            >
              {SIMULATED_PACKING_SCENARIOS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          {scenario === 'custom' ? (
            <div className="packing-sim-custom-box">
              <label htmlFor="packing-sim-custom-epcs" className="field-label">
                Danh sách EPC mô phỏng (mỗi EPC một dòng)
              </label>
              <textarea
                id="packing-sim-custom-epcs"
                className="textarea code-text"
                rows={3}
                value={customEpcsText}
                onChange={(event) => setCustomEpcsText(event.target.value)}
                disabled={disabled}
                spellCheck={false}
                placeholder={`${PACKING_PREVIEW_SAMPLE.validEpc}\n${PACKING_PREVIEW_SAMPLE.unexpectedEpc}`}
              />
            </div>
          ) : null}
        </div>
      )}
      renderReadSourceHint={() =>
        selectedOption ? <p className="field-hint">{selectedOption.description}</p> : null
      }
    />
  );
}
