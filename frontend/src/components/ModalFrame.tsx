import { useEffect, type ReactNode } from 'react'
import { X } from 'lucide-react'

interface ModalFrameProps {
  title: string
  subtitle: string
  onClose: () => void
  locked?: boolean
  maxWidthClass?: string
  children: ReactNode
}

/** Shared accessible dialog shell with Escape-key dismissal and save-time backdrop lock. */
export function ModalFrame({
  title,
  subtitle,
  onClose,
  locked = false,
  maxWidthClass = 'max-w-xl',
  children,
}: ModalFrameProps) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !locked) {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [locked, onClose])

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/40 p-3 backdrop-blur-sm"
      role="presentation"
      onMouseDown={(event) => {
        if (!locked && event.target === event.currentTarget) onClose()
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`app-scrollbar max-h-[92vh] w-full ${maxWidthClass} overflow-y-auto rounded-3xl border border-slate-200 bg-white p-5 shadow-2xl sm:p-7`}
      >
        <div className="mb-5 flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900">{title}</h2>
            <p className="mt-1 text-xs leading-5 text-slate-500">{subtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={locked}
            aria-label="Close"
            className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <X size={18} />
          </button>
        </div>
        {children}
      </section>
    </div>
  )
}
