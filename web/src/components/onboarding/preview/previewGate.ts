export function isLocalOnboardingPreviewEnabled(): boolean {
  return process.env.NODE_ENV === 'development';
}
