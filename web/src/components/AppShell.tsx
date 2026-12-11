'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useSession } from '@/context/SessionContext';
import { formatRoleLabel } from '@/lib/dependencies';
import {
  BrandMark,
  IconBarcode,
  IconBell,
  IconClipboardCheck,
  IconFileSpreadsheet,
  IconLayers,
  IconLogOut,
  IconMenu,
  IconOutboundReceipt,
  IconPrinter,
  IconReceipt,
  IconReport,
  IconShieldAlert,
  IconTag,
  IconTransfer,
  IconWarehouse,
  IconWarningTriangle,
  IconX,
} from './Icons';
import { LoginView } from './LoginView';

interface AppShellProps {
  children: React.ReactNode;
  loginTargetHint?: string;
  warehousePicker?: { value: string; onChange: (warehouseId: string) => void };
  warehousePickerDisabled?: boolean;
  warehousePickerHidden?: boolean;
}

interface NavItem {
  href: string;
  label: string;
  matchPrefix: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
}

const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  {
    label: 'Công việc trong kho',
    items: [
      {
        href: '/stock',
        label: 'Tồn kho và sổ kho',
        matchPrefix: '/stock',
        icon: IconLayers,
      },
      {
        href: '/receipts',
        label: 'Phiếu nhập kho',
        matchPrefix: '/receipts',
        icon: IconReceipt,
      },
      {
        href: '/outbound-receipts',
        label: 'Phiếu xuất kho',
        matchPrefix: '/outbound-receipts',
        icon: IconOutboundReceipt,
      },
      {
        href: '/transfer-receipts',
        label: 'Phiếu điều chuyển',
        matchPrefix: '/transfer-receipts',
        icon: IconTransfer,
      },
      {
        href: '/inventory-counts',
        label: 'Kiểm kê',
        matchPrefix: '/inventory-counts',
        icon: IconClipboardCheck,
      },
      {
        href: '/print-jobs',
        label: 'In tem RFID',
        matchPrefix: '/print-jobs',
        icon: IconPrinter,
      },
    ],
  },
  {
    label: 'Danh mục và cảnh báo',
    items: [
      {
        href: '/imports',
        label: 'Nhập danh mục',
        matchPrefix: '/imports',
        icon: IconFileSpreadsheet,
      },
      {
        href: '/alerts',
        label: 'Cảnh báo tồn kho',
        matchPrefix: '/alerts',
        icon: IconBell,
      },
      {
        href: '/reports/tag-alerts',
        label: 'Cảnh báo tem',
        matchPrefix: '/reports/tag-alerts',
        icon: IconShieldAlert,
      },
    ],
  },
  {
    label: 'Báo cáo',
    items: [
      {
        href: '/reports/stock-movements',
        label: 'Nhập – xuất – tồn',
        matchPrefix: '/reports/stock-movements',
        icon: IconReport,
      },
      {
        href: '/reports/stock-transactions',
        label: 'Giao dịch & luân chuyển',
        matchPrefix: '/reports/stock-transactions',
        icon: IconTransfer,
      },
      {
        href: '/reports/stock-by-item',
        label: 'Tồn kho theo cá thể',
        matchPrefix: '/reports/stock-by-item',
        icon: IconBarcode,
      },
      {
        href: '/reports/inventory-discrepancies',
        label: 'Chênh lệch kiểm kê',
        matchPrefix: '/reports/inventory-discrepancies',
        icon: IconWarningTriangle,
      },
      {
        href: '/reports/scan-history',
        label: 'Lịch sử quét RFID',
        matchPrefix: '/reports/scan-history',
        icon: IconTag,
      },
    ],
  },
];

function isRouteActive(pathname: string, matchPrefix: string): boolean {
  return pathname === matchPrefix || pathname.startsWith(`${matchPrefix}/`);
}

function activeScreenLabel(pathname: string): string {
  if (pathname === '/onboarding/devices') return 'Thiết bị';
  if (pathname === '/onboarding/warehouse-staff') return 'Kho và nhân viên';
  if (pathname === '/packing-check' || pathname.startsWith('/preview/packing-check')) return 'Kiểm đơn đóng gói';
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      if (isRouteActive(pathname, item.matchPrefix)) {
        return item.label;
      }
    }
  }
  return 'Vận hành kho';
}

export function AppShell({
  children,
  loginTargetHint,
  warehousePicker,
  warehousePickerDisabled,
  warehousePickerHidden,
}: AppShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const {
    isAuthenticated,
    user,
    warehouses,
    selectedWarehouseId,
    selectWarehouse,
    signOut,
  } = useSession();

  const [signingOut, setSigningOut] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const drawerCloseRef = useRef<HTMLButtonElement>(null);
  const drawerPanelRef = useRef<HTMLDivElement>(null);

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
    window.requestAnimationFrame(() => menuBtnRef.current?.focus());
  }, []);

  // Close mobile/tablet drawer automatically on route navigation.
  useEffect(() => {
    setDrawerOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!drawerOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const frame = window.requestAnimationFrame(() => {
      drawerCloseRef.current?.focus();
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeDrawer();
        return;
      }

      const panel = drawerPanelRef.current;
      if (event.key !== 'Tab' || !panel) return;
      const controls = panel.querySelectorAll<HTMLElement>('button:enabled, a[href]');
      const first = controls[0];
      const last = controls[controls.length - 1];
      const active = document.activeElement;
      const boundary = event.shiftKey ? first : last;
      if (active === boundary || !panel.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [drawerOpen, closeDrawer]);

  if (!isAuthenticated || !user) {
    return <LoginView targetHint={loginTargetHint} />;
  }

  const activeWarehouseValue = warehousePicker?.value ?? selectedWarehouseId;
  const handleWarehouseChange = warehousePicker?.onChange ?? selectWarehouse;
  const currentSectionTitle = activeScreenLabel(pathname);

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await signOut('manual');
      router.replace('/login');
    } finally {
      setSigningOut(false);
    }
  }

  function renderNavGroups(onNavigate?: () => void) {
    return (
      <div className="sidebar-nav-groups">
        {NAV_GROUPS.map((group) => (
          <div key={group.label} className="sidebar-group">
            <div className="sidebar-group-label">{group.label}</div>
            <ul className="sidebar-list">
              {group.items.map((item) => {
                const active = isRouteActive(pathname, item.matchPrefix);
                const Icon = item.icon;
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      className={`sidebar-link${active ? ' active' : ''}`}
                      aria-current={active ? 'page' : undefined}
                      onClick={onNavigate}
                    >
                      <Icon size={16} className="sidebar-link-icon" />
                      <span>{item.label}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
        {user && (user.capabilities.canActivateDevices || user.capabilities.canManageDirectory) ? <div className="sidebar-group">
          <div className="sidebar-group-label">Thiết lập</div>
          {user.capabilities.canManageDirectory ? <Link href="/onboarding/warehouse-staff"
            className={`sidebar-link${pathname === '/onboarding/warehouse-staff' ? ' active' : ''}`}
            aria-current={pathname === '/onboarding/warehouse-staff' ? 'page' : undefined} onClick={onNavigate}>
            <IconWarehouse size={16} className="sidebar-link-icon" />
            <span>Kho và nhân viên</span>
          </Link> : null}
          {user.capabilities.canActivateDevices ? <Link href="/onboarding/devices" className={`sidebar-link${pathname === '/onboarding/devices' ? ' active' : ''}`}
            aria-current={pathname === '/onboarding/devices' ? 'page' : undefined} onClick={onNavigate}>
            <IconPrinter size={16} className="sidebar-link-icon" />
            <span>Thiết bị</span>
          </Link> : null}
        </div> : null}
      </div>
    );
  }

  return (
    <div id="htmart-app-shell" className="app-shell">
      <a href="#main-content" className="skip-link" inert={drawerOpen}>
        Chuyển đến nội dung chính
      </a>

      {/* Desktop Left Operational Rail */}
      <aside className="sidebar" aria-label="Điều hướng chính" inert={drawerOpen}>
        <div className="sidebar-brand">
          <Link href="/stock" className="brand-link" aria-label="HTMart RFID · Tồn kho">
            <BrandMark size={26} />
            <div className="brand-text">
              <span className="brand-name">HTMart RFID</span>
              <span className="brand-caption">Vận hành kho</span>
            </div>
          </Link>
        </div>

        <nav className="sidebar-scroll" aria-label="Các màn hình nghiệp vụ">
          {renderNavGroups()}
        </nav>
      </aside>

      {/* Main Column: Compact Context Topbar + Workspace Content */}
      <div className="shell-body" inert={drawerOpen}>
        <header className="topbar">
          <div className="topbar-inner">
            <div className="topbar-left">
              <button
                ref={menuBtnRef}
                type="button"
                className="mobile-menu-btn"
                onClick={() => setDrawerOpen(true)}
                aria-label="Mở danh sách màn hình"
                aria-expanded={drawerOpen}
                aria-controls="mobile-nav-drawer"
              >
                <IconMenu size={19} />
              </button>

              <Link href="/stock" className="topbar-mobile-brand" aria-label="HTMart RFID">
                <BrandMark size={24} />
                <span className="topbar-mobile-brand-name">HTMart</span>
              </Link>

              <div className="topbar-context-title" aria-hidden="true">
                {currentSectionTitle}
              </div>
            </div>

            <div className="topbar-right">
              {!warehousePickerHidden ? <div className="warehouse-picker">
                <label htmlFor="topbar-warehouse-select" className="warehouse-picker-label">
                  <IconWarehouse size={14} />
                  <span>Kho</span>
                </label>
                <select
                  id="topbar-warehouse-select"
                  className="warehouse-select code-text"
                  value={activeWarehouseValue}
                  onChange={(event) => handleWarehouseChange(event.target.value)}
                  aria-label="Chọn kho làm việc"
                  disabled={warehousePickerDisabled || warehouses.length === 0}
                >
                  {warehouses.length === 0 ? (
                    <option value="">Không có kho</option>
                  ) : (
                    warehouses.map((warehouse) => (
                      <option key={warehouse.id} value={warehouse.id}>
                        {warehouse.id}
                      </option>
                    ))
                  )}
                </select>
              </div> : null}

              {!warehousePickerHidden ? <div className="topbar-divider" aria-hidden="true" /> : null}

              <div className="account-chip">
                <span className="account-id code-text">{user.id}</span>
                <span className="account-role">{formatRoleLabel(user.role)}</span>
              </div>

              <button
                type="button"
                className="btn btn-ghost btn-sm topbar-logout-btn"
                onClick={handleSignOut}
                disabled={signingOut}
                aria-label="Đăng xuất"
              >
                <IconLogOut size={15} />
                <span className="topbar-logout-label">Đăng xuất</span>
              </button>
            </div>
          </div>
        </header>

        <main id="main-content" className="main-container" tabIndex={-1}>
          {children}
        </main>
      </div>

      {/* Tablet & Mobile Slide-Over Navigation Drawer */}
      {drawerOpen ? (
        <div
          className="drawer-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              closeDrawer();
            }
          }}
        >
          <div
            ref={drawerPanelRef}
            id="mobile-nav-drawer"
            className="drawer-panel"
            role="dialog"
            aria-modal="true"
            aria-label="Điều hướng HTMart RFID"
          >
            <div className="drawer-header">
              <div className="brand-link">
                <BrandMark size={24} />
                <div className="brand-text">
                  <span className="brand-name">HTMart RFID</span>
                  {!warehousePickerHidden ? <span className="brand-caption">Kho hiện tại: {activeWarehouseValue || '—'}</span> : null}
                </div>
              </div>
              <button
                ref={drawerCloseRef}
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={closeDrawer}
                aria-label="Đóng danh sách màn hình"
              >
                <IconX size={18} />
              </button>
            </div>

            <nav className="drawer-body" aria-label="Điều hướng di động">
              {renderNavGroups(() => setDrawerOpen(false))}
            </nav>

            <div className="drawer-footer">
              <div className="sidebar-account">
                <div className="sidebar-account-meta">
                  <span className="account-id code-text">{user.id}</span>
                  <span className="account-role">{formatRoleLabel(user.role)}</span>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleSignOut}
                  disabled={signingOut}
                >
                  <IconLogOut size={15} />
                  <span>Đăng xuất</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
