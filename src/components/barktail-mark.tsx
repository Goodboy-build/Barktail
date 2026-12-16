const mark = new URL('../../src-tauri/icons/mark.svg?no-inline', import.meta.url).href

interface BarktailMarkProps {
  className: string
}

export function BarktailMark({ className }: BarktailMarkProps) {
  return (
    <img
      className={className}
      src={mark}
      alt=''
      draggable={false}
    />
  )
}
