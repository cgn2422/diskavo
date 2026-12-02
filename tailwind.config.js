/** @type {import('tailwindcss').Config} */

// Semantik renkler CSS değişkenlerinden (src/index.css) okunur; açık/koyu tema
// yalnızca değişken değerlerini değiştirir. `<alpha-value>` saydamlık desteği sağlar.
const token = (name) => `rgb(var(--${name}) / <alpha-value>)`;

export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  darkMode: ['selector', '[data-theme="dark"]'],
  theme: {
    extend: {
      colors: {
        canvas: token('bg-canvas'),
        surface: token('bg-surface'),
        subtle: token('bg-subtle'),
        hover: token('bg-hover'),
        line: token('border-default'),
        'line-strong': token('border-strong'),
        fg: token('text-primary'),
        'fg-muted': token('text-secondary'),
        'fg-faint': token('text-tertiary'),
        accent: {
          DEFAULT: token('accent'),
          hover: token('accent-hover'),
          soft: token('accent-soft'),
          on: token('accent-on'),
        },
        success: { DEFAULT: token('success'), soft: token('success-soft') },
        warning: { DEFAULT: token('warning'), soft: token('warning-soft') },
        danger: { DEFAULT: token('danger'), soft: token('danger-soft') },
        chart: {
          1: token('chart-1'),
          2: token('chart-2'),
          3: token('chart-3'),
          4: token('chart-4'),
          5: token('chart-5'),
          6: token('chart-6'),
        },
      },
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', '"Segoe UI Variable Text"', '"Segoe UI"', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'Consolas', 'ui-monospace', 'monospace'],
      },
      fontSize: {
        // [boyut, satır yüksekliği] — tasarım sistemi tip ölçeği (insansı, okunaklı)
        overline: ['11px', { lineHeight: '14px', letterSpacing: '0.07em', fontWeight: '600' }],
        caption: ['12px', { lineHeight: '16px' }],
        small: ['13px', { lineHeight: '19px' }],
        body: ['14px', { lineHeight: '22px' }],
        heading: ['15px', { lineHeight: '22px', fontWeight: '600' }],
        title: ['21px', { lineHeight: '28px', letterSpacing: '-0.012em', fontWeight: '600' }],
        number: ['23px', { lineHeight: '28px', letterSpacing: '-0.018em', fontWeight: '600' }],
        display: ['28px', { lineHeight: '34px', letterSpacing: '-0.02em', fontWeight: '600' }],
      },
      borderRadius: {
        sm: '8px',
        md: '12px',
        lg: '18px',
      },
      boxShadow: {
        raised: '0 1px 2px rgb(60 44 24 / 0.05), 0 6px 18px -4px rgb(60 44 24 / 0.09)',
        overlay: '0 20px 48px -10px rgb(60 44 24 / 0.22), 0 6px 16px -6px rgb(60 44 24 / 0.10)',
      },
      keyframes: {
        'fade-in': { from: { opacity: '0' }, to: { opacity: '1' } },
        'pop-in': {
          from: { opacity: '0', transform: 'translateY(4px) scale(0.98)' },
          to: { opacity: '1', transform: 'translateY(0) scale(1)' },
        },
        'slide-up': { from: { opacity: '0', transform: 'translateY(8px)' }, to: { opacity: '1', transform: 'translateY(0)' } },
        indeterminate: { '0%': { transform: 'translateX(-100%)' }, '100%': { transform: 'translateX(300%)' } },
      },
      animation: {
        'fade-in': 'fade-in 150ms ease-out',
        'pop-in': 'pop-in 160ms cubic-bezier(0.2, 0.8, 0.2, 1)',
        'slide-up': 'slide-up 200ms cubic-bezier(0.2, 0.8, 0.2, 1)',
        indeterminate: 'indeterminate 1.4s ease-in-out infinite',
      },
    },
  },
  plugins: [],
};
