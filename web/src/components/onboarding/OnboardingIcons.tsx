import React from 'react';

interface IconProps {
  size?: number;
  className?: string;
}

export function IconKey({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <circle cx="7.2" cy="10" r="3.7" stroke="currentColor" strokeWidth="1.7" />
      <path
        d="M10.8 10H17.2M14.5 10V12.6M16.8 10V11.8"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function IconUsers({ size = 18, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <circle cx="7.8" cy="7" r="2.8" stroke="currentColor" strokeWidth="1.65" />
      <path
        d="M3 16.2C3.4 13.6 5.3 12.2 7.8 12.2C10.3 12.2 12.2 13.6 12.6 16.2"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
      />
      <circle cx="13.5" cy="7.6" r="2.1" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M13.8 12.4C15.5 12.6 16.8 13.8 17.1 15.8"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function IconShieldCheck({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path
        d="M10 2.6L16.2 5V9.7C16.2 13.5 13.6 16.3 10 17.5C6.4 16.3 3.8 13.5 3.8 9.7V5L10 2.6Z"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
      <path
        d="M7.3 10.1L9.2 12L13 8.1"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function IconBan({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <circle cx="10" cy="10" r="7.2" stroke="currentColor" strokeWidth="1.65" />
      <path d="M5.1 14.9L14.9 5.1" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
    </svg>
  );
}

export function IconCheck({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path
        d="M4.6 10.4L8.3 14.1L15.6 6.4"
        stroke="currentColor"
        strokeWidth="1.85"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function IconSliders({ size = 15, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path d="M3.5 6H16.5M3.5 14H16.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="7.5" cy="6" r="2.1" fill="var(--bg-surface, #ffffff)" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="12.5" cy="14" r="2.1" fill="var(--bg-surface, #ffffff)" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}
