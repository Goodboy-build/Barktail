import { type CSSProperties, memo, type MouseEvent, type ReactNode, useContext, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import Anser from 'anser'

import { LogSearchPattern } from './log-search-text'

const levelPattern = /\b(?:FATAL|ERROR|WARN(?:ING)?|INFO|DEBUG|TRACE)\b/i
const webUrlPattern = /\bhttps?:\/\/[^\s<>"'\x60\\]+/gi
const closingBrackets = [[')', '('], [']', '['], ['}', '{']] as const

type TextRun = {
  content: string
  className?: string
  style?: CSSProperties
}

function textRuns(text: string, highlightLevel: boolean): TextRun[] {
  if (text.includes('\x1b')) {
    return Anser.ansiToJson(text, {
      remove_empty: true,
      hyperlinks: true
    }).map((part) => ({
      content: part.content,
      style: {
        color: part.fg ? 'rgb(' + part.fg + ')' : undefined,
        backgroundColor: part.bg ? 'rgb(' + part.bg + ')' : undefined,
        fontWeight: part.decorations.includes('bold') ? 700 : undefined,
        fontStyle: part.decorations.includes('italic') ? 'italic' : undefined,
        textDecoration: part.decorations.includes('underline') ? 'underline' : undefined,
      },
    }))
  }

  const level = highlightLevel ? levelPattern.exec(text) : null
  if (!level) {
    return [{ content: text }]
  }

  return [
    { content: text.slice(0, level.index) },
    {
      content: level[0],
      className: 'level-' + level[0].toLowerCase()
    },
    { content: text.slice(level.index + level[0].length) },
  ]
}

function urlLength(candidate: string) {
  const trailing = /[.,;:!?)\]}]+$/.exec(candidate)
  if (!trailing) {
    return candidate.length
  }

  // Keep balanced brackets in paths and IPv6 addresses. Leave surrounding punctuation in the log.
  const excess = new Map<string, number>(closingBrackets.map(([close, open]) =>
    [close, candidate.split(close).length - candidate.split(open).length],
  ))

  let end = candidate.length
  while (end > trailing.index) {
    const character = candidate[end - 1]
    const count = excess.get(character)
    if (count !== undefined) {
      if (count <= 0) {
        break
      }

      excess.set(character, count - 1)
    }

    end--
  }

  return end
}

function* webLinks(text: string) {
  for (const match of text.matchAll(webUrlPattern)) {
    const start = match.index
    const end = start + urlLength(match[0])
    let url: URL
    try {
      url = new URL(text.slice(start, end))
    } catch {
      continue
    }

    yield {
      start,
      end,
      href: url.href
    }
  }
}

interface LogLinkProps {
  href: string
  children: ReactNode
}

function LogLink({ href, children }: LogLinkProps) {
  const [failed, setFailed] = useState(false)

  function open(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault()
    event.stopPropagation()
    setFailed(false)
    void invoke('open_web_url', { url: href }).catch(() => setFailed(true))
  }

  return (
    <>
      <a
        className='log-link'
        href={href}
        target='_blank'
        rel='noreferrer'
        onClick={open}
        onAuxClick={(event) => {
          if (event.button === 1) {
            open(event)
          }
        }}
      >
        {children}
      </a>
      {failed && <span
        className='text-(--error)'
        role='alert'
      > Could not open link.</span>}
    </>
  )
}

export function plainLogText(text: string) {
  return text.includes('\x1b') ? Anser.ansiToText(text, { hyperlinks: true }) : text
}

function linkify(runs: TextRun[], pattern: RegExp | undefined) {
  const plainText = runs.map((run) => run.content).join('')
  const matches = pattern && plainText.matchAll(pattern)
  let match = matches?.next().value
  let index = 0
  let runStart = 0
  let position = 0

  function appendText(end: number, children: ReactNode[]) {
    while (position < end) {
      const { content, style, className } = runs[index]
      const runEnd = runStart + content.length
      const matchEnd = match ? match.index + match[0].length : end
      const highlighted = match !== undefined && position >= match.index
      const next = Math.min(end, runEnd, highlighted ? matchEnd : match?.index ?? end)
      if (position < next) {
        const segment = plainText.slice(position, next)
        const node = highlighted
          ? <mark
            key={position}
            className='log-search-match'
          >{segment}</mark>
          : segment

        children.push(style || className
          ? <span
            key={position}
            style={style}
            className={className}
          >{node}</span>
          : node)
      }

      position = next
      if (position === runEnd) {
        index++
        runStart = runEnd
      }

      if (highlighted && position === matchEnd) {
        match = matches?.next().value
      }
    }
  }

  const children: ReactNode[] = []
  for (const { start, end, href } of webLinks(plainText)) {
    appendText(start, children)
    const linkText: ReactNode[] = []
    appendText(end, linkText)
    children.push(<LogLink
      key={'link-' + start}
      href={href}
    >{linkText}</LogLink>)
  }

  appendText(plainText.length, children)
  return children
}

interface LogTextProps {
  text: string
  highlightLevel?: boolean
}

export const LogText = memo(function LogText({ text, highlightLevel = false }: LogTextProps) {
  const pattern = useContext(LogSearchPattern)
  return linkify(textRuns(text, highlightLevel), pattern)
})
