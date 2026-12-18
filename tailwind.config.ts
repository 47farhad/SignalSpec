import type { Config } from 'tailwindcss';

/**
 * SignalSpec design tokens: "Paper & Ink" editorial light theme.
 *
 * Surfaces:  canvas (desk) → surface (paper) → surface-raised / surface-hover / surface-sunken
 * Borders:   line (hairline) → line-strong (hover / input)
 * Text:      fg (ink) → fg-muted → fg-subtle (min readable) · fg-faint (decorative only)
 * Semantic:  info (selection, citations) · success (verified, ready) · warning (decide, risk) · danger (churn, error)
 *            Each tone: DEFAULT text · bg tint · line border · solid fill. Color only ever carries meaning.
 */
const config: Config = {
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        canvas: '#F7F6F3',
        surface: { DEFAULT: '#FFFFFF', raised: '#FBFAF8', hover: '#F1F0EC', sunken: '#F4F3EF' },
        line: { DEFAULT: '#E8E6E1', strong: '#D6D3CC' },
        fg: { DEFAULT: '#1C1B19', muted: '#57534E', subtle: '#6F6A64', faint: '#A8A29E' },
        info: { DEFAULT: '#1D4ED8', bg: '#EEF3FF', line: '#C7D5FB', solid: '#2563EB' },
        success: { DEFAULT: '#047857', bg: '#ECFDF5', line: '#A7F3D0', solid: '#047857' },
        warning: { DEFAULT: '#B45309', bg: '#FFFAEB', line: '#F6DFA0', solid: '#D97706' },
        danger: { DEFAULT: '#BE123C', bg: '#FFF1F2', line: '#FECDD3', solid: '#E11D48' },
        scrim: '#1C1B19',
      },
      fontFamily: {
        sans: ['var(--font-sans)', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        display: ['var(--font-display)', 'ui-serif', 'Georgia', 'serif'],
        // Landing page only (fonts loaded in app/page.tsx): editorial headlines.
        headline: ['var(--font-headline)', 'ui-serif', 'Georgia', 'serif'],
        mono: ['var(--font-mono)', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      fontSize: {
        '2xs': ['0.6875rem', { lineHeight: '1rem' }], // 11/16 – kbd, tiny caps only
        meta: ['0.75rem', { lineHeight: '1.125rem' }], // 12/18 – meta lines, captions
        body: ['0.875rem', { lineHeight: '1.375rem' }], // 14/22 – default prose
        lead: ['0.9375rem', { lineHeight: '1.5rem' }], // 15/24 – gate questions, option titles
        'display-sm': ['1.1875rem', { lineHeight: '1.625rem', letterSpacing: '-0.005em' }], // 19/26 – spec h3
        display: ['1.875rem', { lineHeight: '2.25rem', letterSpacing: '-0.015em' }], // 30/36 – opportunity h1
      },
      borderRadius: {
        // Tailwind defaults stay (md 6px, lg 8px, xl 12px). One addition for paper sheets:
        paper: '14px',
      },
      boxShadow: {
        paper: '0 0 0 1px rgba(28,25,23,0.06), 0 1px 2px rgba(28,25,23,0.04)',
        raised: '0 0 0 1px rgba(28,25,23,0.06), 0 1px 2px rgba(28,25,23,0.05), 0 6px 16px -4px rgba(28,25,23,0.08)',
        overlay:
          '0 0 0 1px rgba(28,25,23,0.08), 0 12px 32px -8px rgba(28,25,23,0.16), 0 32px 64px -24px rgba(28,25,23,0.20)',
        'inset-rule': 'inset 2px 0 0 #2563EB',
      },
      spacing: { 13: '3.25rem', 18: '4.5rem' }, // 52px header, 72px chapter gap
      transitionTimingFunction: { snappy: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
      keyframes: {
        'fade-in': { from: { opacity: '0' }, to: { opacity: '1' } },
        'modal-in': {
          from: { opacity: '0', transform: 'translateY(6px) scale(0.985)' },
          to: { opacity: '1', transform: 'translateY(0) scale(1)' },
        },
        'drawer-in': {
          from: { transform: 'translateX(24px)', opacity: '0' },
          to: { transform: 'translateX(0)', opacity: '1' },
        },
        'toast-in': {
          from: { transform: 'translateY(8px)', opacity: '0' },
          to: { transform: 'translateY(0)', opacity: '1' },
        },
        'patch-flash': {
          '0%': { backgroundColor: 'rgba(16,185,129,0.16)', boxShadow: 'inset 2px 0 0 #059669' },
          '100%': { backgroundColor: 'rgba(16,185,129,0)', boxShadow: 'inset 2px 0 0 rgba(5,150,105,0)' },
        },
        'progress-pulse': { '0%, 100%': { opacity: '1' }, '50%': { opacity: '0.55' } },
        'progress-indeterminate': { from: { transform: 'translateX(-100%)' }, to: { transform: 'translateX(250%)' } },
        // Landing hero: one orchestrated load sequence (slips rise, phrases get marked, issue + spec follow).
        rise: { from: { opacity: '0', transform: 'translateY(12px)' }, to: { opacity: '1', transform: 'translateY(0)' } },
        mark: { from: { backgroundSize: '0% 100%' }, to: { backgroundSize: '100% 100%' } },
        word: {
          from: { opacity: '0', filter: 'blur(10px)', transform: 'translateY(0.35em)' },
          to: { opacity: '1', filter: 'blur(0)', transform: 'translateY(0)' },
        },
        grow: { from: { transform: 'scaleX(0)' }, to: { transform: 'scaleX(1)' } },
        float: { '0%, 100%': { transform: 'translateY(0)' }, '50%': { transform: 'translateY(-5px)' } },
        flow: { to: { strokeDashoffset: '-14' } },
        marquee: { to: { transform: 'translateX(-50%)' } },
        drift: {
          '0%': { transform: 'translate(0, 0) scale(1)' },
          '100%': { transform: 'translate(-30%, 25%) scale(1.25)' },
        },
      },
      animation: {
        'fade-in': 'fade-in 160ms ease-out',
        'modal-in': 'modal-in 200ms cubic-bezier(0.2, 0.8, 0.2, 1)',
        'drawer-in': 'drawer-in 260ms cubic-bezier(0.2, 0.8, 0.2, 1)',
        'toast-in': 'toast-in 220ms cubic-bezier(0.2, 0.8, 0.2, 1)',
        'patch-flash': 'patch-flash 1.8s ease-out',
        'progress-pulse': 'progress-pulse 1.4s ease-in-out infinite',
        'progress-indeterminate': 'progress-indeterminate 1.2s ease-in-out infinite',
        rise: 'rise 700ms cubic-bezier(0.2, 0.8, 0.2, 1) both',
        mark: 'mark 600ms ease-out both',
        word: 'word 900ms cubic-bezier(0.2, 0.8, 0.2, 1) both',
        grow: 'grow 1100ms cubic-bezier(0.2, 0.8, 0.2, 1) both',
        float: 'float 6s ease-in-out infinite',
        flow: 'flow 0.9s linear infinite',
        marquee: 'marquee 36s linear infinite',
        drift: 'drift 16s ease-in-out infinite alternate',
      },
    },
  },
  plugins: [],
};

export default config;
