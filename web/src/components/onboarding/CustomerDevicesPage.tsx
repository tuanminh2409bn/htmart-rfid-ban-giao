'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AppShell } from '@/components/AppShell';
import { useSession } from '@/context/SessionContext';
import { onboardingApi } from '@/lib/api';
import { ApiError, formatApiError } from '@/lib/errors';
import { pairingQrPath } from '@/lib/pairing-qr';
import type { ConnectorSetup, CustomerDevice, DevicePairing, SiteDeviceEnrollment, SiteDeviceKind } from '@/lib/types';
import { WarehouseStaffModal } from './WarehouseStaffModal';

const deviceState = {
  available: 'Sẵn sàng kích hoạt',
  'waiting-for-connector': 'Chờ connector',
  'connector-online': 'Connector đã kết nối',
  'waiting-for-device': 'Chờ tín hiệu đầu đọc',
  'device-online': 'Đầu đọc đã kết nối',
  'awaiting-pairing': 'Chờ quét mã QR',
  registered: 'Đã đăng ký tại kho',
};
const timeInVietnam = new Intl.DateTimeFormat('vi-VN', {
  hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh',
});

export function CustomerDevicesPage() {
  const { token, user } = useSession();
  return <AppShell loginTargetHint="Đăng nhập bằng tài khoản quản trị của khách hàng để kích hoạt thiết bị.">
    {token && user?.capabilities.canActivateDevices
      ? <Devices key={token} token={token} />
      : <p role="alert">Tài khoản này không có quyền kích hoạt thiết bị.</p>}
  </AppShell>;
}

function Devices({ token }: { token: string }) {
  const { handleUnauthorized, warehouses } = useSession();
  const [devices, setDevices] = useState<CustomerDevice[]>([]);
  const [canClaimKit, setCanClaimKit] = useState(false);
  const [canEnrollAtSite, setCanEnrollAtSite] = useState(false);
  const [enrollmentKind, setEnrollmentKind] = useState<SiteDeviceKind>('printer');
  const [enrollmentWarehouse, setEnrollmentWarehouse] = useState('');
  const [setup, setSetup] = useState<Exclude<SiteDeviceEnrollment, { kind: 'tc22r' }> | null>(null);
  const [kitCode, setKitCode] = useState('');
  const [kitWarehouse, setKitWarehouse] = useState('');
  const [kitError, setKitError] = useState<unknown>(null);
  const [connectorSetup, setConnectorSetup] = useState<ConnectorSetup | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [pairing, setPairing] = useState<DevicePairing | null>(null);
  const [revoke, setRevoke] = useState<CustomerDevice | null>(null);
  const [notice, setNotice] = useState('');
  const requests = useRef(0);
  const trigger = useRef<HTMLElement | null>(null);
  const expired = error instanceof ApiError && error.code === 'LICENSE_EXPIRED';
  const blocked = error instanceof ApiError && [401, 403].includes(error.status);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    async function load() {
      const request = ++requests.current;
      try {
        const result = await onboardingApi.listCustomerDevices(token, {
          signal: controller.signal, onUnauthorized: handleUnauthorized,
        });
        if (request === requests.current && !controller.signal.aborted) {
          setDevices(result.devices);
          setCanClaimKit(result.canClaimKit === true);
          setCanEnrollAtSite(result.canEnrollAtSite === true);
          setError(null);
          setPairing(current => current && result.devices.some(device => device.id === current.deviceId &&
            (device.status === 'device-online' || device.status === 'waiting-for-device')) ? null : current);
        }
      } catch (issue) {
        if (request === requests.current && !controller.signal.aborted) setError(issue);
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          timer = window.setTimeout(load, 5000);
        }
      }
    }
    void load();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [handleUnauthorized, token]);

  useEffect(() => {
    if (!pairing) return;
    const timeout = window.setTimeout(() => {
      setPairing(null);
      setNotice('Mã QR đã hết hạn. Bấm kích hoạt thiết bị để tạo mã mới.');
    }, Math.max(0, Date.parse(pairing.expiresAt) - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [pairing]);

  useEffect(() => {
    if (blocked) {
      setPairing(null);
      setRevoke(null);
      setConnectorSetup(null);
      setSetup(null);
    }
  }, [blocked]);

  async function claimKit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || blocked) return;
    setBusy('claim-kit');
    setKitError(null);
    try {
      const result = await onboardingApi.claimDeviceKit(token, {
        code: kitCode.trim(), warehouseId: kitWarehouse,
      }, { onUnauthorized: handleUnauthorized });
      requests.current++;
      setDevices(result.devices);
      setKitCode('');
      setConnectorSetup(result.connector);
      setNotice('Đã nhận thiết bị. Tải cấu hình máy in để cài bộ nối.');
    } catch (error) {
      setKitError(error);
    } finally {
      setBusy(null);
    }
  }

  async function beginSiteEnrollment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || blocked) return;
    setBusy('site-enrollment');
    setError(null);
    setSetup(null);
    setNotice('');
    try {
      const result = await onboardingApi.issueSiteEnrollment(token, { kind: enrollmentKind,
        ...(enrollmentKind === 'tc22r' ? {} : { warehouseId: enrollmentWarehouse }) },
        { onUnauthorized: handleUnauthorized });
      if (result.kind === 'tc22r') setPairing(result);
      else setSetup(result);
    } catch (issue) { setError(issue); }
    finally { setBusy(null); }
  }

  function downloadJson(name: string, config: object) {
    const body = JSON.stringify(config, null, 2);
    const url = URL.createObjectURL(new Blob([body + '\n'], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function activate(device: CustomerDevice, element: HTMLButtonElement) {
    if (busy || blocked) return;
    trigger.current = element;
    setBusy(device.id);
    setError(null);
    setNotice('');
    try {
      if (device.kind === 'tc22r' && device.pairing === 'qr') {
        const issued = await onboardingApi.issueDevicePairing(token, device.id, { onUnauthorized: handleUnauthorized });
        requests.current++;
        setDevices(current => current.map(item => item.id === device.id ? { ...device, status: 'awaiting-pairing' } : item));
        setPairing(issued);
      } else {
        const updated = await onboardingApi.activateCustomerDevice(token, device.id, { onUnauthorized: handleUnauthorized });
        requests.current++;
        setDevices(current => current.map(item => item.id === device.id ? updated : item));
      }
    } catch (issue) {
      setError(issue);
    } finally {
      setBusy(null);
    }
  }

  async function confirmRevoke(device: CustomerDevice) {
    if (busy || blocked) return;
    setBusy(device.id);
    setNotice('');
    setError(null);
    try {
      await onboardingApi.revokeDevicePairing(token, device.id, { onUnauthorized: handleUnauthorized });
      requests.current++;
      setDevices(current => current.map(item => item.id === device.id ? { ...item, status: 'available', lastSeenAt: null } : item));
      setNotice(`Đã thu hồi quyền của máy ${device.id}.`);
    } catch (issue) {
      setError(issue);
    } finally {
      setRevoke(null);
      setBusy(null);
    }
  }

  return <section aria-labelledby="devices-heading">
    <div className="page-header"><h1 id="devices-heading">Thiết bị</h1></div>
    {notice ? <p role="status">{notice}</p> : null}
    {error ? <div className="alert alert-error" role="alert">
      <p className="alert-text">{formatApiError(error)}</p>
      {expired ? <Link href="/onboarding/activate?renew=1">Nhập Key gia hạn</Link> : null}
    </div> : null}
    {loading ? <p role="status">Đang tải thiết bị…</p> : null}
    {!blocked && canEnrollAtSite && warehouses.length > 0 ? <section className="surface surface-padded" aria-labelledby="site-enrollment-heading">
      <h2 className="card-section-title" id="site-enrollment-heading">Ghép thiết bị vào công ty</h2>
      <form onSubmit={beginSiteEnrollment}>
        <label className="field-label" htmlFor="site-kind">Thiết bị</label>
        <select id="site-kind" value={enrollmentKind} onChange={event => {
          setEnrollmentKind(event.target.value as SiteDeviceKind);
          setSetup(null);
        }}>
          <option value="printer">Máy in Zebra ZT411R RFID 203 dpi</option>
          <option value="fx9600">Đầu đọc cố định Zebra FX9600</option>
          <option value="tc22r">Máy cầm tay Zebra TC22R</option>
        </select>
        {enrollmentKind !== 'tc22r' && <><label className="field-label" htmlFor="site-warehouse">Kho lắp đặt</label>
        <select id="site-warehouse" required value={enrollmentWarehouse} onChange={event => {
          setEnrollmentWarehouse(event.target.value);
          setSetup(null);
        }}>
          <option value="">Chọn kho</option>
          {warehouses.map(warehouse => <option key={warehouse.id} value={warehouse.id}>{warehouse.id}</option>)}
        </select>
        </>}
        <button className="btn btn-primary" type="submit" disabled={Boolean(busy)}>
          {busy === 'site-enrollment' ? 'Đang tạo…' : 'Tạo mã ghép'}
        </button>
      </form>
      {setup ? <div>
        <button className="btn btn-secondary" type="button" onClick={() => {
          if (Date.parse(setup.expiresAt) <= Date.now()) {
            setNotice('Mã ghép đã hết hạn. Tạo mã mới để tiếp tục.');
            setSetup(null);
            return;
          }
          downloadJson('ghep-thiet-bi.json', setup);
        }}>Tải tệp ghép thiết bị</button>
        <p>Đặt tệp cạnh bộ cài trên máy tại kho. Chạy bộ cài trước {timeInVietnam.format(new Date(setup.expiresAt))} rồi xác nhận thiết bị mà bộ cài tìm thấy.</p>
      </div> : null}
    </section> : null}
    {!blocked && canClaimKit ? <section className="surface surface-padded" aria-labelledby="kit-heading">
      <h2 className="card-section-title" id="kit-heading">Nhận bộ thiết bị</h2>
      {warehouses.length ? <form onSubmit={claimKit}>
        <label className="field-label" htmlFor="kit-warehouse">Kho nhận thiết bị</label>
        <select id="kit-warehouse" required value={kitWarehouse}
          onChange={event => setKitWarehouse(event.target.value)}>
          <option value="">Chọn kho</option>
          {warehouses.map(warehouse => <option key={warehouse.id} value={warehouse.id}>{warehouse.id}</option>)}
        </select>
        <label className="field-label" htmlFor="kit-code">Mã nhận bộ thiết bị</label>
        <input id="kit-code" type="password" autoComplete="off" maxLength={64} required
          value={kitCode} onChange={event => setKitCode(event.target.value)} />
        {kitError ? <p className="alert alert-error" role="alert">{formatApiError(kitError)}</p> : null}
        <button className="btn btn-primary" type="submit" disabled={Boolean(busy)}>
          {busy === 'claim-kit' ? 'Đang nhận…' : 'Nhận bộ thiết bị'}
        </button>
      </form> : <Link href="/onboarding/warehouse-staff">Tạo kho trước khi nhận thiết bị</Link>}
      {connectorSetup ? <div>
        <button type="button" className="btn btn-secondary" onClick={() => downloadJson('connector-kich-hoat.json', {
          ...connectorSetup, url: window.location.origin + '/api/backend',
        })}>
          Tải tệp kích hoạt connector Zebra
        </button>
        <p>Đặt tệp tải về cạnh bộ cài connector Zebra đã giải nén rồi chạy bộ cài trên máy nối với ZT411R.</p>
      </div> : null}
    </section> : null}
    {!loading && !blocked && canEnrollAtSite && !warehouses.length ? <Link href="/onboarding/warehouse-staff">Tạo kho trước khi ghép thiết bị</Link> : null}
    {!loading && !error && !devices.length && !canClaimKit && !canEnrollAtSite ? <p>Kho chưa có thiết bị.</p> : null}
    {!blocked && devices.map(device => <article className="surface surface-padded" key={device.id}>
      <h2 className="card-section-title">{device.model}</h2>
      <p><span className="code-text">{device.id}</span> · {device.kind === 'tc22r' ? 'Kho mặc định' : 'Kho lắp đặt'} {device.warehouseId}</p>
      {device.kind === 'printer' ? <p>Serial máy in <span className="code-text">{device.printerId}</span></p> : null}
      <p role="status">{deviceState[device.status]}</p>
      {device.status === 'available' || device.status === 'awaiting-pairing' ? <button type="button" className="btn btn-primary"
        disabled={Boolean(busy)} onClick={event => void activate(device, event.currentTarget)}>
        {busy === device.id ? 'Đang kích hoạt…' : device.status === 'awaiting-pairing' ? 'Tạo mã QR mới'
          : device.kind === 'tc22r' && device.pairing === 'qr' ? 'Tạo mã QR ghép TC22R' : 'Kích hoạt thiết bị'}
      </button> : null}
      {device.kind === 'tc22r' && device.pairing === 'qr' && device.status !== 'available' ? <button type="button"
        className="btn btn-secondary" disabled={Boolean(busy)} onClick={event => {
          trigger.current = event.currentTarget;
          setRevoke(device);
        }}>Thu hồi quyền</button> : null}
    </article>)}
    {pairing && !blocked ? <WarehouseStaffModal title="Quét mã để ghép TC22R"
      subtitle={pairing.deviceId}
      closeLabel="Đóng mã ghép máy" returnFocusTo={trigger.current} onClose={() => setPairing(null)}>
      <div className="modal-body">
        <p>Trên TC22R, chọn <strong>Ghép thiết bị</strong> rồi quét mã để ghép máy vào công ty. Kho làm việc khi quét lấy theo phiếu bạn mở.</p>
        <svg role="img" aria-label="Mã QR ghép TC22R" viewBox="0 0 37 37" width="259" height="259"
          style={{ display: 'block', maxWidth: '100%', height: 'auto', margin: '12px auto' }} shapeRendering="crispEdges">
          <rect width="37" height="37" fill="#fff" />
          <path d={pairingQrPath(pairing.code)} fill="#000" />
        </svg>
        <p>Mã hết hạn lúc {timeInVietnam.format(new Date(pairing.expiresAt))} giờ Việt Nam.</p>
      </div>
      <div className="modal-footer"><button className="btn btn-secondary" type="button" onClick={() => setPairing(null)}>Đóng</button></div>
    </WarehouseStaffModal> : null}
    {revoke && !blocked ? <WarehouseStaffModal title="Thu hồi quyền thiết bị" closeLabel="Đóng xác nhận thu hồi"
      busy={Boolean(busy)} returnFocusTo={trigger.current} onClose={() => setRevoke(null)}>
      <div className="modal-body"><p>Thu hồi quyền của máy {revoke.id} tại kho {revoke.warehouseId}.</p></div>
      <div className="modal-footer">
        <button className="btn btn-secondary" type="button" disabled={Boolean(busy)} onClick={() => setRevoke(null)}>Hủy</button>
        <button className="btn btn-danger" type="button" disabled={Boolean(busy)} onClick={() => void confirmRevoke(revoke)}>Thu hồi quyền</button>
      </div>
    </WarehouseStaffModal> : null}
  </section>;
}
