import React from 'react';

interface IconProps {
  size?: number;
  className?: string;
  style?: React.CSSProperties;
}

export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <rect width="28" height="28" rx="7" fill="#2454D8" />
      <rect x="6" y="7.5" width="2.2" height="13" rx="1.1" fill="#FFFFFF" />
      <rect x="10.2" y="7.5" width="1.8" height="13" rx="0.9" fill="#FFFFFF" fillOpacity="0.88" />
      <rect x="13.8" y="7.5" width="2.4" height="13" rx="1.1" fill="#FFFFFF" />
      <path
        d="M18.6 10.6C20 12.1 20 15.9 18.6 17.4"
        stroke="#FFFFFF"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <path
        d="M21.2 8.4C23.4 10.9 23.4 17.1 21.2 19.6"
        stroke="#FFFFFF"
        strokeOpacity="0.78"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function IconAlertCircle({ size = 16, className, style }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} style={style} aria-hidden="true">
      <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="1.75" />
      <path d="M10 6.2V10.6" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
      <circle cx="10" cy="13.6" r="1" fill="currentColor" />
    </svg>
  );
}

export function IconCheckCircle({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="1.75" />
      <path
        d="M6.8 10.2L9 12.4L13.5 7.7"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function IconClock({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="1.75" />
      <path d="M10 6.2V10.2L12.8 11.8" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function IconUpload({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path d="M10 13V4.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
      <path d="M6.5 7.8L10 4.3L13.5 7.8" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M4 13.8V15C4 15.8 4.7 16.5 5.5 16.5H14.5C15.3 16.5 16 15.8 16 15V13.8" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

export function IconDownload({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path d="M10 4.2V12.6" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
      <path d="M6.6 9.5L10 12.9L13.4 9.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M4 14V15.2C4 16 4.7 16.6 5.5 16.6H14.5C15.3 16.6 16 16 16 15.2V14" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

export function IconEye({ size = 18, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path
        d="M2.5 10C4.2 6.6 6.8 5 10 5C13.2 5 15.8 6.6 17.5 10C15.8 13.4 13.2 15 10 15C6.8 15 4.2 13.4 2.5 10Z"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
      <circle cx="10" cy="10" r="2.4" stroke="currentColor" strokeWidth="1.65" />
    </svg>
  );
}

export function IconEyeOff({ size = 18, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path d="M3 3L17 17" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
      <path
        d="M8.2 5.2C8.8 5.1 9.4 5 10 5C13.2 5 15.8 6.6 17.5 10C16.8 11.4 15.9 12.5 14.8 13.3"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
      />
      <path
        d="M11.9 14.8C11.3 14.9 10.6 15 10 15C6.8 15 4.2 13.4 2.5 10C3.3 8.4 4.3 7.2 5.6 6.4"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function IconLogOut({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path d="M8.5 4H5.5C4.7 4 4 4.7 4 5.5V14.5C4 15.3 4.7 16 5.5 16H8.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <path d="M12.5 6.8L16 10L12.5 13.2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M15.6 10H8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

export function IconRefresh({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path d="M16 10A6 6 0 1 1 14.2 5.7" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <path d="M14.8 3.3V6.3H11.8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function IconArrowLeft({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path d="M15.5 10H4.8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <path d="M9 5.8L4.6 10L9 14.2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function IconSearch({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.7" />
      <path d="M13.2 13.2L16.8 16.8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

export function IconWarehouse({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path d="M3 8.2L10 4L17 8.2V16H3V8.2Z" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round" />
      <path d="M7 16V11.5H13V16" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round" />
    </svg>
  );
}

export function IconLink({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path
        d="M8.5 11.5L11.5 8.5M7.2 13.8L5.8 15.2A3 3 0 0 1 1.6 11L3 9.6M12.8 6.2L14.2 4.8A3 3 0 0 1 18.4 9L17 10.4"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function IconX({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path d="M5.5 5.5L14.5 14.5M14.5 5.5L5.5 14.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

export function IconShieldAlert({ size = 20, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path
        d="M10 2.5L16.5 5V9.8C16.5 13.7 13.7 16.5 10 17.8C6.3 16.5 3.5 13.7 3.5 9.8V5L10 2.5Z"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <path d="M10 7V10.6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <circle cx="10" cy="13.4" r="0.95" fill="currentColor" />
    </svg>
  );
}

export function IconFileSpreadsheet({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path d="M5.5 3H11.8L15.5 6.7V16C15.5 16.6 15 17 14.5 17H5.5C5 17 4.5 16.6 4.5 16V4C4.5 3.4 5 3 5.5 3Z" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round" />
      <path d="M7.5 10.5H12.5M7.5 13.5H12.5M10 10.5V14.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function IconLayers({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path d="M10 3.5L17 7.2L10 10.9L3 7.2L10 3.5Z" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round" />
      <path d="M3 10.7L10 14.4L17 10.7" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3 13.9L10 17.5L17 13.9" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function IconInfo({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="1.75" />
      <path d="M10 9V13.8" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
      <circle cx="10" cy="6.4" r="1" fill="currentColor" />
    </svg>
  );
}

export function IconReport({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path
        d="M3.5 16H16.5"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
      />
      <rect x="4.8" y="9.5" width="2.4" height="6.5" rx="0.8" stroke="currentColor" strokeWidth="1.55" />
      <rect x="8.8" y="6.2" width="2.4" height="9.8" rx="0.8" stroke="currentColor" strokeWidth="1.55" />
      <rect x="12.8" y="3.8" width="2.4" height="12.2" rx="0.8" stroke="currentColor" strokeWidth="1.55" />
    </svg>
  );
}

export function IconReceipt({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path
        d="M5 3.5H15C15.55 3.5 16 3.95 16 4.5V16.5L13.6 15.1L11.2 16.5L8.8 15.1L6.4 16.5L4 15.1V4.5C4 3.95 4.45 3.5 5 3.5Z"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
      <path d="M7 7.5H13M7 10.7H11.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export function IconOutboundReceipt({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path
        d="M5 3.5H13.5C14.05 3.5 14.5 3.95 14.5 4.5V7.2M14.5 13.3V16.5L12.1 15.1L9.7 16.5L7.3 15.1L4.9 16.5L4 15.9V4.5C4 3.95 4.45 3.5 5 3.5Z"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M7 7.5H11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <path
        d="M10.5 10.5H17M14.5 8.1L17 10.5L14.5 12.9"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function IconBarcode({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path
        d="M3.5 5V15M6.3 5V15M9.2 5V15M11.6 5V15M14.5 5V15M16.8 5V15"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function IconCopy({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <rect x="7" y="7" width="9.5" height="9.5" rx="1.8" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M13 7V5.3C13 4.3 12.2 3.5 11.2 3.5H5.3C4.3 3.5 3.5 4.3 3.5 5.3V11.2C3.5 12.2 4.3 13 5.3 13H7"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function IconPlus({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path d="M10 4.5V15.5M4.5 10H15.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

export function IconTrash({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path d="M4.5 5.8H15.5" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
      <path d="M8 3.6H12" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
      <path
        d="M6.2 5.8L6.8 15.5C6.85 16.1 7.35 16.5 7.95 16.5H12.05C12.65 16.5 13.15 16.1 13.2 15.5L13.8 5.8"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function IconTransfer({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path d="M4 7H15.5M12.5 4.2L15.8 7L12.5 9.8" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M16 13H4.5M7.5 10.2L4.2 13L7.5 15.8" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function IconClipboardCheck({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <rect x="4.5" y="4" width="11" height="13" rx="1.8" stroke="currentColor" strokeWidth="1.65" />
      <path d="M7.5 4V3.5C7.5 2.95 7.95 2.5 8.5 2.5H11.5C12.05 2.5 12.5 2.95 12.5 3.5V4" stroke="currentColor" strokeWidth="1.6" />
      <path d="M7.4 10.7L9.3 12.6L13 8.8" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function IconMenu({ size = 18, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path d="M3.5 5.5H16.5M3.5 10H16.5M3.5 14.5H16.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

export function IconArrowRight({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path d="M4.5 10H15.2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <path d="M11 5.8L15.4 10L11 14.2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function IconWarningTriangle({ size = 16, className, style }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} style={style} aria-hidden="true">
      <path
        d="M8.85 3.6C9.36 2.7 10.64 2.7 11.15 3.6L17.1 14.2C17.6 15.1 16.95 16.2 15.95 16.2H4.05C3.05 16.2 2.4 15.1 2.9 14.2L8.85 3.6Z"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
      <path d="M10 7.6V11.2" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
      <circle cx="10" cy="13.7" r="0.9" fill="currentColor" />
    </svg>
  );
}

export function IconTag({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path
        d="M3.5 10.5V4.8C3.5 4.1 4.1 3.5 4.8 3.5H10.5L16.5 9.5C17 10 17 10.8 16.5 11.3L11.3 16.5C10.8 17 10 17 9.5 16.5L3.5 10.5Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <circle cx="7.2" cy="7.2" r="1.1" fill="currentColor" />
    </svg>
  );
}

export function IconBell({ size = 16, className, style }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} style={style} aria-hidden="true">
      <path
        d="M15 13.5H5L6.2 11.7V8.4A3.8 3.8 0 0 1 10 4.6A3.8 3.8 0 0 1 13.8 8.4V11.7L15 13.5Z"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
      <path d="M8.3 13.5A1.7 1.7 0 0 0 11.7 13.5" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
      <path d="M10 3.2V4.5" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
    </svg>
  );
}

export function IconChevronDown({ size = 15, className, style }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} style={style} aria-hidden="true">
      <path
        d="M5.5 7.75L10 12.25L14.5 7.75"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function IconPrinter({ size = 16, className, style }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} style={style} aria-hidden="true">
      <path
        d="M6 7V3.8C6 3.36 6.36 3 6.8 3H13.2C13.64 3 14 3.36 14 3.8V7"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <rect x="3" y="7" width="14" height="6.5" rx="1.6" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M6 12H14V16.2C14 16.64 13.64 17 13.2 17H6.8C6.36 17 6 16.64 6 16.2V12Z"
        fill="var(--bg-surface, #ffffff)"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <circle cx="14.2" cy="9.7" r="0.85" fill="currentColor" />
    </svg>
  );
}
