import { useState } from 'react'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { Check, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { severityClass, type CloudLogInspection } from './cloud-logging'
import type { LogLine } from './log-types'

export function CloudLogDetails({ id, line, inspection }: {
  id: string
  line: LogLine
  inspection?: CloudLogInspection
}) {
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copying' | 'copied' | 'failed'>('idle')
  const detail = inspection && 'detail' in inspection ? inspection.detail : null
  const severity = line.cloudEntry?.severity
  const fields = detail ? [
    { label: 'Source file', value: line.source },
    { label: 'Severity', value: severity, className: severityClass(severity) },
    { label: 'Timestamp', value: detail.timestamp },
    { label: 'Log name', value: detail.logName },
    { label: 'Resource', value: detail.resource },
    { label: 'Trace', value: detail.trace },
  ] : []

  async function copyJson() {
    setCopyStatus('copying')
    try {
      await writeText(line.text)
      setCopyStatus('copied')
    } catch {
      setCopyStatus('failed')
    }
  }

  return (
    <section id={id} className='log-details' aria-labelledby={id + '-title'}>
      <div className='flex items-center justify-between gap-3 border-b border-border px-3 py-1'>
        <h3 id={id + '-title'} className='text-xs font-medium text-muted-foreground'>Cloud Logging entry</h3>
        <Button variant='ghost' className='h-8 text-xs' disabled={copyStatus === 'copying'} onClick={() => void copyJson()}>
          {copyStatus === 'copied' ? <Check aria-hidden='true' /> : <Copy aria-hidden='true' />}
          {copyStatus === 'copied' ? 'Copied' : 'Copy JSON'}
        </Button>
      </div>
      <span className='sr-only' role='status'>{copyStatus === 'copied' && 'JSON copied to clipboard'}</span>
      {copyStatus === 'failed' && (
        <p className='px-3 pt-2 text-xs text-(--error)' role='alert'>Could not copy JSON to the clipboard.</p>
      )}
      <div className='max-h-[min(38dvh,24rem)] overflow-auto p-3'>
        {!inspection && <p className='text-xs text-muted-foreground' role='status'>Loading entry…</p>}
        {inspection && 'error' in inspection && <p className='text-xs text-(--error)' role='alert'>{inspection.error}</p>}
        {detail && (
          <>
            <p className='whitespace-pre-wrap wrap-anywhere text-sm'>{detail.message}</p>
            <dl className='my-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs'>
              {fields.map(({ label, value, className }) => value && (
                <div key={label} className='contents'>
                  <dt className='text-muted-foreground'>{label}</dt>
                  <dd className={'wrap-anywhere font-mono ' + (className ?? '')}>{value}</dd>
                </div>
              ))}
            </dl>
            <pre aria-label='Entry JSON' className='overflow-x-auto rounded-md border border-border bg-background p-3 font-mono text-xs'>{detail.json}</pre>
          </>
        )}
      </div>
    </section>
  )
}
