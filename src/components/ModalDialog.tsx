import React, { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';

interface ModalDialogProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}

/**
 * Native <dialog> modal following Modern Web Guidance:
 * uses showModal(), native top layer & Esc handling, no manual role/aria-modal,
 * and adds pointerdown/pointerup outside-rect fallback where `closedby` is unsupported.
 */
export const ModalDialog: React.FC<ModalDialogProps> = ({ open, title, onClose, children }) => {
  const ref = useRef<HTMLDialogElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = '';
      onCloseRef.current();
    };
    dialog.addEventListener('close', handleClose);

    // Light-dismiss fallback when native `closedby` is missing (e.g. Safari)
    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e: PointerEvent) => {
      if (!('closedBy' in HTMLDialogElement.prototype)) {
        pressedOutside = isOutside(e);
      }
    };
    const onUp = (e: PointerEvent) => {
      if (!('closedBy' in HTMLDialogElement.prototype) && pressedOutside && isOutside(e)) {
        dialog.close();
      }
      pressedOutside = false;
    };

    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);

    return () => {
      dialog.removeEventListener('close', handleClose);
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className="cf-dialog w-full"
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="flex max-h-[86dvh] flex-col">
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3.5 sm:px-5">
          <h1 id={titleId} className="min-w-0 text-sm font-semibold tracking-tight sm:text-base">
            {title}
          </h1>
          <form method="dialog">
            <button
              type="submit"
              className="cf-btn cf-btn-ghost flex h-11 w-11 shrink-0 items-center justify-center rounded-xl p-0 lg:h-9 lg:w-9"
              aria-label="Закрыть окно"
            >
              <X className="h-4 w-4" />
            </button>
          </form>
        </div>
        <div className="cf-scroll flex-1 p-4 sm:p-5">{children}</div>
      </div>
    </dialog>
  );
};
