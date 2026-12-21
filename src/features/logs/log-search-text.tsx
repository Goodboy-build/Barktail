import { createContext, type ReactNode, useContext } from 'react'

export const LogSearchPattern = createContext<RegExp | undefined>(undefined)

export function createLogSearchPattern(query: string) {
  return query ? new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu') : undefined
}

interface LogSearchTextProps {
  text: string
}

export function LogSearchText({ text }: LogSearchTextProps) {
  const pattern = useContext(LogSearchPattern)
  if (!pattern) {
    return text
  }

  const parts: ReactNode[] = []
  let start = 0
  for (const match of text.matchAll(pattern)) {
    parts.push(text.slice(start, match.index))
    parts.push(<mark
      key={match.index}
      className='log-search-match'
    >{match[0]}</mark>)

    start = match.index + match[0].length
  }

  return start ? [...parts, text.slice(start)] : text
}
