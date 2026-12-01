import { Circle, CloudOff, Wifi } from 'lucide-react'

interface StatusPillProps {
  online: boolean
  preview?: boolean
}

export function StatusPill({ online, preview = false }: StatusPillProps) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${online ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>
        {online ? <Wifi size={13} /> : <CloudOff size={13} />}
        {online ? 'Online' : 'Offline'}
      </span>
      <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600">
        <Circle size={7} className={preview ? 'fill-amber-400 text-amber-400' : 'fill-emerald-500 text-emerald-500'} />
        {preview ? 'Module preview' : 'Local-first'}
      </span>
    </div>
  )
}
