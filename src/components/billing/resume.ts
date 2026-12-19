/** Client mirror of the server's `sanitizeResumePath`: only same-origin relative paths survive (spec §7.11). */
export function safeResume(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || /[\u0000-\u001F\u007F\\]/.test(raw)) return '/projects';
  return raw;
}
