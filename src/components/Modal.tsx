import React from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Info, X } from 'lucide-react';
import { Button, Checkbox, IconButton, cx } from './ui';
import { useI18n } from '../i18n';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  description: string;
  details?: string[];
  confirmText?: string;
  cancelText?: string;
  isDanger?: boolean;
  isLoading?: boolean;
  requiresCheckboxConfirmation?: boolean;
  checkboxLabel?: string;
}

/** Confirmation dialog. Esc closes; focus lands on the "Dismiss" button (safe default). */
export const Modal: React.FC<ModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  title,
  description,
  details,
  confirmText,
  cancelText,
  isDanger = false,
  isLoading = false,
  requiresCheckboxConfirmation = false,
  checkboxLabel,
}) => {
  const { t } = useI18n();
  const confirmLabel = confirmText ?? t('common.confirm');
  const cancelLabel = cancelText ?? t('common.dismiss');
  const checkLabel = checkboxLabel ?? t('modal.checkbox');
  const [confirmed, setConfirmed] = React.useState(false);
  const cancelRef = React.useRef<HTMLButtonElement>(null);
  const titleId = React.useId();

  React.useEffect(() => {
    if (!isOpen) {
      setConfirmed(false);
      return;
    }
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isLoading) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, isLoading, onClose]);

  if (!isOpen) return null;

  const canConfirm = !requiresCheckboxConfirmation || confirmed;
  const Icon = isDanger ? AlertTriangle : Info;

  // Portal: sayfa düzeninden (ör. `space-y-*` kenar boşlukları, yığın bağlamları) bağımsız tam ekran katman
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-6 bg-black/40 dark:bg-black/60 animate-fade-in"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isLoading) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-[480px] bg-surface border border-line rounded-lg shadow-overlay animate-pop-in overflow-hidden"
      >
        <div className="flex items-start gap-3 px-5 pt-5">
          <div
            className={cx(
              'w-9 h-9 rounded-full flex items-center justify-center shrink-0',
              isDanger ? 'bg-danger-soft text-danger' : 'bg-accent-soft text-accent'
            )}
          >
            <Icon className="w-[18px] h-[18px]" aria-hidden />
          </div>
          <div className="flex-1 min-w-0 pt-0.5">
            <h3 id={titleId} className="text-heading font-semibold text-fg">
              {title}
            </h3>
            <p className="mt-1 text-small text-fg-muted">{description}</p>
          </div>
          <IconButton icon={X} label={t('common.close')} onClick={onClose} disabled={isLoading} className="-mr-2 -mt-1" />
        </div>

        {details && details.length > 0 && (
          <ul className="mx-5 mt-4 max-h-48 overflow-y-auto rounded-md border border-line bg-subtle px-3 py-2 space-y-1">
            {details.map((item, idx) => (
              <li key={idx} className="font-mono text-caption text-fg-muted truncate selectable" title={item}>
                {item}
              </li>
            ))}
          </ul>
        )}

        {requiresCheckboxConfirmation && (
          <label className="mx-5 mt-4 flex items-start gap-2.5 cursor-pointer">
            <span className="mt-px">
              <Checkbox checked={confirmed} onChange={() => setConfirmed((c) => !c)} label={checkLabel} />
            </span>
            <span className="text-small text-fg" onClick={() => setConfirmed((c) => !c)}>
              {checkLabel}
            </span>
          </label>
        )}

        <div className="flex justify-end gap-2 px-5 py-4 mt-5 bg-subtle border-t border-line">
          <Button ref={cancelRef} variant="secondary" onClick={onClose} disabled={isLoading}>
            {cancelLabel}
          </Button>
          <Button variant={isDanger ? 'danger' : 'primary'} onClick={onConfirm} disabled={!canConfirm} loading={isLoading}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>,
    document.body
  );
};
