import type { Config } from 'tailwindcss';

/**
 * SignalSpec design tokens — dark-zinc developer aesthetic.
 *
 * Surfaces:  canvas → surface → surface-raised → surface-hover
 * Borders:   line (hairline) → line-strong (active / hover)
 * Text:      fg → fg-muted → fg-subtle
 * Semantic color is applied with Tailwind's amber / rose / emerald / sky scales
 * and only ever to carry meaning (risk, verified, selection / citation).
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
        canvas: '#09090B',
        surface: {
          DEFAULT: '#111113',
          raised: '#16161A',
          hover: '#1C1C21',
        },
        line: {
          DEFAULT: 'rgba(255, 255, 255, 0.08)',
          strong: 'rgba(255, 255, 255, 0.14)',
        },
        fg: {
          DEFAULT: '#FAFAFA',
          muted: '#A1A1AA',
          subtle: '#71717A',
        },
      },
      fontFamily: {
        sans: ['var(--font-sans)', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['var(--font-mono)', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      fontSize: {
        '2xs': ['0.6875rem', { lineHeight: '1rem' }],
      },
      boxShadow: {
        overlay: '0 0 0 1px rgba(255, 255, 255, 0.08), 0 24px 48px -16px rgba(0, 0, 0, 0.7)',
      },
      transitionTimingFunction: {
        snappy: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
      },
      keyframes: {
        'fade-in': {
          from: { opacity: '0' },
          to: { opacity: '1' },
        },
        'modal-in': {
          from: { opacity: '0', transform: 'translateY(4px) scale(0.985)' },
          to: { opacity: '1', transform: 'translateY(0) scale(1)' },
        },
        'drawer-in': {
          from: { transform: 'translateX(100%)' },
          to: { transform: 'translateX(0)' },
        },
        'patch-flash': {
          '0%': { backgroundColor: 'rgba(52, 211, 153, 0.18)', boxShadow: 'inset 2px 0 0 rgba(52, 211, 153, 0.9)' },
          '100%': { backgroundColor: 'rgba(52, 211, 153, 0)', boxShadow: 'inset 2px 0 0 rgba(52, 211, 153, 0)' },
        },
        'progress-pulse': {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.55' },
        },
        'progress-indeterminate': {
          from: { transform: 'translateX(-100%)' },
          to: { transform: 'translateX(250%)' },
        },
      },
      animation: {
        'fade-in': 'fade-in 160ms ease-out',
        'modal-in': 'modal-in 180ms cubic-bezier(0.2, 0.8, 0.2, 1)',
        'drawer-in': 'drawer-in 240ms cubic-bezier(0.2, 0.8, 0.2, 1)',
        'patch-flash': 'patch-flash 1.6s ease-out',
        'progress-pulse': 'progress-pulse 1.4s ease-in-out infinite',
        'progress-indeterminate': 'progress-indeterminate 1.2s ease-in-out infinite',
      },
    },
  },
  plugins: [],
};

export default config;
