const dog = document.querySelector('.dog')
const tail = document.querySelector('.tail')

function wagTail() {
  tail.classList.add('wagging')
}

tail.addEventListener('animationend', () => tail.classList.remove('wagging'))
dog.addEventListener('pointerenter', wagTail)
dog.addEventListener('click', wagTail)
dog.hidden = false

const dialog = document.querySelector('dialog')
const video = dialog.querySelector('video')

document.querySelector('#watch').addEventListener('click', async event => {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return
  }

  event.preventDefault()
  dialog.showModal()

  try {
    await video.play()
  } catch {
    // Let visitors start playback manually when autoplay is blocked.
    if (dialog.open) {
      video.focus()
    }
  }
})

dialog.addEventListener('close', () => video.pause())

const copy = document.querySelector('#copy')
const label = copy.querySelector('span')
let resetLabel

if (navigator.clipboard) {
  copy.hidden = false
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(document.querySelector('#commands').textContent)
      label.textContent = 'Copied!'
    } catch {
      label.textContent = 'Copy failed'
    }

    clearTimeout(resetLabel)
    resetLabel = setTimeout(() => {
      label.textContent = 'Copy commands'
    }, 2400)
  })
}
