/**
 * Diskavo arayüz primitifleri. Tüm renkler semantik tokenlardan gelir
 * (tailwind.config.js → src/index.css), böylece açık/koyu tema otomatik çalışır.
 */
import React from 'react';
import { Check, Loader2, Minus, LucideIcon } from 'lucide-react';

export const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(' ');

/* ------------------------------------------------------------------ Button */

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-soft';
type ButtonSize = 'sm' | 'md';

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: LucideIcon;
  loading?: boolean;
}

const buttonVariants: Record<ButtonVariant, string> = {
  primary: 'bg-fg text-canvas hover:bg-fg/90 shadow-raised',
  secondary: 'bg-surface text-fg border border-line hover:bg-hover hover:border-line-strong',
  ghost: 'text-fg-muted hover:text-fg hover:bg-hover',
  danger: 'bg-danger text-white hover:brightness-110',
  'danger-soft': 'text-danger hover:bg-danger-soft',
};

const buttonSizes: Record<ButtonSize, string> = {
  sm: 'h-8 px-3.5 text-small gap-1.5',
  md: 'h-9 px-4 text-body gap-2',
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ variant = 'secondary', size = 'md', icon: Icon, loading, className, children, disabled, ...rest }, ref) => (
    <button
      ref={ref}
      disabled={disabled || loading}
      className={cx(
        'inline-flex items-center justify-center rounded-md font-medium whitespace-nowrap select-none',
        'transition-all duration-150 active:scale-[0.98] disabled:opacity-45 disabled:pointer-events-none',
        buttonVariants[variant],
        buttonSizes[size],
        className
      )}
      {...rest}
    >
      {loading ? (
        <Loader2 className="w-4 h-4 animate-spin" aria-hidden />
      ) : (
        Icon && <Icon className="w-4 h-4 shrink-0" aria-hidden strokeWidth={2} />
      )}
      {children}
    </button>
  )
);
Button.displayName = 'Button';

interface IconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  icon: LucideIcon;
  label: string;
  tone?: 'default' | 'danger';
}

export const IconButton: React.FC<IconButtonProps> = ({ icon: Icon, label, tone = 'default', className, ...rest }) => (
  <button
    type="button"
    title={label}
    aria-label={label}
    className={cx(
      'inline-flex items-center justify-center w-8 h-8 rounded-md transition-colors duration-150',
      'disabled:opacity-40 disabled:pointer-events-none',
      tone === 'danger' ? 'text-fg-muted hover:text-danger hover:bg-danger-soft' : 'text-fg-muted hover:text-fg hover:bg-hover',
      className
    )}
    {...rest}
  >
    <Icon className="w-4 h-4" aria-hidden />
  </button>
);

/* ------------------------------------------------------------------ Layout */

export const Page: React.FC<{ children: React.ReactNode; className?: string }> = ({ children, className }) => (
  <div className="h-full overflow-y-auto bg-canvas">
    <div className={cx('max-w-[1100px] mx-auto px-8 pt-8 pb-14 space-y-7', className)}>{children}</div>
  </div>
);

interface PageHeaderProps {
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
}

export const PageHeader: React.FC<PageHeaderProps> = ({ title, description, actions }) => (
  <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
    <div className="min-w-0">
      <h1 className="text-title font-semibold text-fg tracking-tight">{title}</h1>
      {description && <p className="mt-1.5 text-body text-fg-muted max-w-2xl leading-relaxed">{description}</p>}
    </div>
    {actions && <div className="flex items-center gap-2.5 shrink-0">{actions}</div>}
  </header>
);

interface CardProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  title?: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  padded?: boolean;
}

export const Card: React.FC<CardProps> = ({ title, description, actions, padded = true, className, children, ...rest }) => (
  <section className={cx('bg-surface border border-line rounded-lg shadow-raised overflow-hidden', className)} {...rest}>
    {(title || actions) && (
      <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-line/80">
        <div className="min-w-0">
          {title && <h2 className="text-heading font-semibold text-fg">{title}</h2>}
          {description && <p className="mt-1 text-small text-fg-muted leading-relaxed">{description}</p>}
        </div>
        {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
      </div>
    )}
    <div className={cx(padded && 'px-6 py-5')}>{children}</div>
  </section>
);

/* ------------------------------------------------------------------ Status */

export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

const badgeTones: Record<Tone, string> = {
  neutral: 'bg-subtle text-fg-muted border-line',
  accent: 'bg-accent-soft text-accent border-transparent',
  success: 'bg-success-soft text-success border-transparent',
  warning: 'bg-warning-soft text-warning border-transparent',
  danger: 'bg-danger-soft text-danger border-transparent',
};

export const Badge: React.FC<{ tone?: Tone; icon?: LucideIcon; children: React.ReactNode; className?: string }> = ({
  tone = 'neutral',
  icon: Icon,
  children,
  className,
}) => (
  <span
    className={cx(
      'inline-flex items-center gap-1 h-[22px] px-2 rounded-md border text-caption font-medium whitespace-nowrap',
      badgeTones[tone],
      className
    )}
  >
    {Icon && <Icon className="w-3 h-3" aria-hidden strokeWidth={2.25} />}
    {children}
  </span>
);

const dotTones: Record<Tone, string> = {
  neutral: 'bg-fg-faint',
  accent: 'bg-accent',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
};

export const Dot: React.FC<{ tone?: Tone }> = ({ tone = 'neutral' }) => (
  <span className={cx('inline-block w-2 h-2 rounded-full shrink-0', dotTones[tone])} aria-hidden />
);

const bannerTones: Record<Tone, string> = {
  neutral: 'bg-subtle border-line text-fg-muted',
  accent: 'bg-accent-soft border-accent/20 text-fg',
  success: 'bg-success-soft border-success/20 text-fg',
  warning: 'bg-warning-soft border-warning/25 text-fg',
  danger: 'bg-danger-soft border-danger/25 text-fg',
};
const bannerIconTones: Record<Tone, string> = {
  neutral: 'text-fg-muted',
  accent: 'text-accent',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
};

export const Banner: React.FC<{ tone?: Tone; icon: LucideIcon; title?: React.ReactNode; children?: React.ReactNode; action?: React.ReactNode }> = ({
  tone = 'neutral',
  icon: Icon,
  title,
  children,
  action,
}) => (
  <div className={cx('flex items-start gap-3 px-4 py-3.5 rounded-lg border', bannerTones[tone])} role={tone === 'danger' ? 'alert' : 'note'}>
    <Icon className={cx('w-4 h-4 mt-0.5 shrink-0', bannerIconTones[tone])} aria-hidden />
    <div className="flex-1 min-w-0 text-small leading-relaxed">
      {title && <p className="font-medium text-fg">{title}</p>}
      {children && <div className={cx(title ? 'mt-0.5 text-fg-muted' : 'text-fg-muted')}>{children}</div>}
    </div>
    {action && <div className="shrink-0">{action}</div>}
  </div>
);

/* ------------------------------------------------------------------ Data */

export const Stat: React.FC<{ label: string; value: React.ReactNode; hint?: React.ReactNode; tone?: Tone }> = ({
  label,
  value,
  hint,
  tone,
}) => (
  <div className="min-w-0">
    <p className="text-caption font-medium text-fg-faint">{label}</p>
    <p
      className={cx(
        'mt-1 text-number font-semibold tabular truncate',
        tone === 'danger' ? 'text-danger' : tone === 'warning' ? 'text-warning' : tone === 'success' ? 'text-success' : 'text-fg'
      )}
    >
      {value}
    </p>
    {hint && <p className="mt-0.5 text-small text-fg-muted truncate">{hint}</p>}
  </div>
);

/** Gauge bar. `value` is 0–1; color follows thresholds (auto tone). */
export const UsageBar: React.FC<{ value: number; tone?: Tone | 'auto'; className?: string; label?: string }> = ({
  value,
  tone = 'auto',
  className,
  label,
}) => {
  const v = Math.min(1, Math.max(0, value));
  const resolved: Tone = tone === 'auto' ? (v >= 0.9 ? 'danger' : v >= 0.75 ? 'warning' : 'success') : tone;
  const fill = { neutral: 'bg-fg-faint', accent: 'bg-accent', success: 'bg-success', warning: 'bg-warning', danger: 'bg-danger' }[resolved];
  return (
    <div
      className={cx('h-2.5 w-full rounded-full bg-subtle overflow-hidden', className)}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(v * 100)}
      aria-label={label}
    >
      <div className={cx('h-full rounded-full transition-[width] duration-500 ease-out', fill)} style={{ width: `${v * 100}%` }} />
    </div>
  );
};

/* ------------------------------------------------------------------ Inputs */

interface CheckboxProps {
  checked: boolean;
  indeterminate?: boolean;
  onChange: () => void;
  label: string;
  disabled?: boolean;
}

/** Accessible checkbox (visual label optional; screen readers require `label`). */
export const Checkbox: React.FC<CheckboxProps> = ({ checked, indeterminate, onChange, label, disabled }) => (
  <button
    type="button"
    role="checkbox"
    aria-checked={indeterminate ? 'mixed' : checked}
    aria-label={label}
    disabled={disabled}
    onClick={(e) => {
      e.stopPropagation();
      onChange();
    }}
    className={cx(
      'inline-flex items-center justify-center w-[18px] h-[18px] rounded-[5px] border shrink-0 transition-colors duration-100',
      'disabled:opacity-40',
      checked || indeterminate ? 'bg-accent border-accent text-accent-on' : 'bg-surface border-line-strong hover:border-fg-faint'
    )}
  >
    {indeterminate ? <Minus className="w-3 h-3" strokeWidth={3} /> : checked ? <Check className="w-3 h-3" strokeWidth={3} /> : null}
  </button>
);

/** On/off switch (role=switch). */
export const Switch: React.FC<{ checked: boolean; onChange: () => void; label: string; disabled?: boolean }> = ({
  checked,
  onChange,
  label,
  disabled,
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    onClick={onChange}
    className={cx(
      'relative inline-flex w-9 h-5 rounded-full shrink-0 transition-colors duration-150 disabled:opacity-40 disabled:cursor-not-allowed',
      checked ? 'bg-accent' : 'bg-line-strong'
    )}
  >
    <span
      className={cx(
        'absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow-raised transition-transform duration-150',
        checked && 'translate-x-4'
      )}
    />
  </button>
);

interface TextFieldProps extends React.InputHTMLAttributes<HTMLInputElement> {
  icon?: LucideIcon;
  mono?: boolean;
}

export const TextField = React.forwardRef<HTMLInputElement, TextFieldProps>(({ icon: Icon, mono, className, ...rest }, ref) => (
  <div
    className={cx(
      'flex items-center gap-2 h-10 px-3.5 rounded-md border border-line bg-surface shadow-[0_1px_0_rgb(0_0_0/0.02)]',
      'focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/20 transition-all duration-150',
      className
    )}
  >
    {Icon && <Icon className="w-4 h-4 text-fg-faint shrink-0" aria-hidden />}
    <input
      ref={ref}
      className={cx(
        'flex-1 min-w-0 bg-transparent outline-none text-fg placeholder:text-fg-faint',
        mono ? 'font-mono text-caption' : 'text-body'
      )}
      {...rest}
    />
  </div>
));
TextField.displayName = 'TextField';

interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  options: Array<{ value: string | number; label: string }>;
}

export const Select: React.FC<SelectProps> = ({ options, className, ...rest }) => (
  <select
    className={cx(
      'h-10 pl-3.5 pr-8 rounded-md border border-line bg-surface text-body text-fg outline-none shadow-[0_1px_0_rgb(0_0_0/0.02)]',
      'focus:border-accent focus:ring-2 focus:ring-accent/20 transition-all duration-150 cursor-pointer',
      className
    )}
    {...rest}
  >
    {options.map((o) => (
      <option key={o.value} value={o.value}>
        {o.label}
      </option>
    ))}
  </select>
);

interface SegmentedProps<T extends string> {
  value: T;
  onChange: (v: T) => void;
  options: Array<{ value: T; label: string; count?: number }>;
  label: string;
}

export function Segmented<T extends string>({ value, onChange, options, label }: SegmentedProps<T>) {
  return (
    <div role="tablist" aria-label={label} className="inline-flex items-center gap-1 border-b border-line w-full sm:w-auto sm:border-b-0 sm:bg-transparent">
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            role="tab"
            aria-selected={active}
            onClick={() => onChange(o.value)}
            className={cx(
              'h-9 px-3 text-small font-medium transition-colors duration-150 inline-flex items-center gap-1.5 border-b-2 -mb-px sm:mb-0 sm:border-b-0 sm:rounded-md',
              active ? 'text-fg border-fg sm:bg-subtle' : 'text-fg-muted border-transparent hover:text-fg sm:hover:bg-hover/60'
            )}
          >
            {o.label}
            {o.count !== undefined && <span className={cx('tabular text-caption', active ? 'text-fg-muted' : 'text-fg-faint')}>{o.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ Empty / misc */

export const EmptyState: React.FC<{ icon: LucideIcon; title: string; description?: React.ReactNode; action?: React.ReactNode }> = ({
  icon: Icon,
  title,
  description,
  action,
}) => (
  <div className="flex flex-col items-center justify-center text-center py-14 px-6">
    <Icon className="w-8 h-8 text-fg-faint" aria-hidden />
    <p className="mt-3 text-body font-medium text-fg">{title}</p>
    {description && <p className="mt-1 text-small text-fg-muted max-w-sm leading-relaxed">{description}</p>}
    {action && <div className="mt-4">{action}</div>}
  </div>
);

/** Table style constants: all lists share the same density and rhythm. */
export const table = {
  wrap: 'w-full text-left border-separate border-spacing-0',
  head: 'text-caption font-medium text-fg-faint',
  th: 'px-4 h-10 font-medium border-b border-line bg-surface/80 sticky top-0 backdrop-blur-sm first:pl-5 last:pr-5',
  row: 'group transition-colors hover:bg-subtle/60',
  td: 'px-4 py-3 text-small text-fg border-b border-line/70 group-last:border-0 first:pl-5 last:pr-5 align-middle',
};

/** Renders a file path as folder + name; the full path is in the title. */
export const PathText: React.FC<{ path: string; className?: string }> = ({ path, className }) => {
  const i = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
  const dir = i >= 0 ? path.slice(0, i + 1) : '';
  return (
    <span className={cx('block truncate font-mono text-caption text-fg-faint selectable', className)} title={path}>
      {dir}
    </span>
  );
};
