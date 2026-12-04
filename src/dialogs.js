// In-page dialogs (confirm() and prompt() do not work in this runtime).
// While one is open the rest of the app is inert, so neither a person nor the assistant can reach what is behind it.
import { t } from './i18n.js'

let counter = 0
let open = 0

function setInert(on) {
  open += on ? 1 : -1
  for (const element of document.querySelectorAll('.app')) element.inert = open > 0
}

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}

// Shared frame: overlay, labelled dialog, Escape to close, Tab kept inside.
function frame(title, className = '') {
  const id = `dialog-${++counter}`
  const previous = document.activeElement
  const overlay = element('div', { className: 'overlay' })
  const dialog = element('div', { className: `dialog ${className}`.trim() }, element('h2', { id: `${id}-title`, textContent: title }))
  dialog.setAttribute('role', 'dialog')
  dialog.setAttribute('aria-modal', 'true')
  dialog.setAttribute('aria-labelledby', `${id}-title`)
  overlay.append(dialog)
  document.querySelector('#dialog-root').append(overlay)
  setInert(true)
  const release = () => {
    overlay.remove()
    setInert(false)
    previous?.focus?.()
  }
  return { id, overlay, dialog, release }
}

function trapTab(dialog, event) {
  const focusable = [...dialog.querySelectorAll('input, textarea, button, select, [tabindex="0"]')].filter((x) => !x.disabled && !x.hidden)
  if (!focusable.length) return
  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  if (event.shiftKey && document.activeElement === first) (event.preventDefault(), last.focus())
  else if (!event.shiftKey && document.activeElement === last) (event.preventDefault(), first.focus())
}

// Asks for text values and/or a confirmation.
//   fields: [{ name, label, value, multiline, hint }]   preview: { label, render(values) -> text }
//   secondary: { id, label }   a second way to finish (for example "Send" next to "Insert")
// Resolves { action, values }, with action 'confirm' or the secondary id, or null when cancelled.
export function openDialog({ title, body, fields = [], confirmLabel, danger = false, secondary = null, preview = null }) {
  return new Promise((resolve) => {
    const { id, overlay, dialog, release } = frame(title)
    if (body) dialog.append(element('p', { textContent: body }))
    const inputs = {}
    fields.forEach((field, index) => {
      const inputId = `${id}-field-${index}`
      const input = element(field.multiline ? 'textarea' : 'input', { id: inputId, value: field.value ?? '' })
      if (field.multiline) input.rows = field.rows ?? 4
      else input.type = 'text'
      inputs[field.name] = input
      dialog.append(element('label', { htmlFor: inputId, textContent: field.label }), input)
      if (field.hint) dialog.append(element('p', { className: 'hint', textContent: field.hint }))
    })
    const values = () => Object.fromEntries(Object.entries(inputs).map(([name, input]) => [name, input.value]))
    let previewBox = null
    if (preview) {
      previewBox = element('pre', { className: 'preview', id: `${id}-preview` })
      previewBox.setAttribute('role', 'status')
      previewBox.setAttribute('aria-label', preview.label)
      dialog.append(element('p', { className: 'hint', textContent: preview.label }), previewBox)
      const update = () => (previewBox.textContent = preview.render(values()))
      for (const input of Object.values(inputs)) input.addEventListener('input', update)
      update()
    }
    const row = element('div', { className: 'row' })
    const cancel = element('button', { type: 'button', textContent: t('cancel') })
    const confirm = element('button', { type: 'button', textContent: confirmLabel, className: danger ? 'danger' : 'primary' })
    row.append(cancel)
    let other = null
    if (secondary) {
      other = element('button', { type: 'button', textContent: secondary.label, className: 'primary' })
      row.append(other)
    }
    row.append(confirm)
    dialog.append(row)

    const close = (result) => {
      release()
      resolve(result)
    }
    cancel.addEventListener('click', () => close(null))
    confirm.addEventListener('click', () => close({ action: 'confirm', values: values() }))
    other?.addEventListener('click', () => close({ action: secondary.id, values: values() }))
    overlay.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') close(null)
      else if (event.key === 'Enter' && event.target instanceof HTMLInputElement) close({ action: 'confirm', values: values() })
      else if (event.key === 'Tab') trapTab(dialog, event)
    })
    const first = Object.values(inputs)[0]
    ;(first ?? (danger ? cancel : confirm)).focus()
    if (first instanceof HTMLInputElement) first.select()
  })
}

// A dialog with content of its own. build(root, close, helpers) fills it; the promise resolves with what close() is given.
export function showPanel({ title, build, closeLabel = t('close'), className = '' }) {
  return new Promise((resolve) => {
    const { overlay, dialog, release } = frame(title, className)
    const content = element('div', { className: 'panel-body' })
    const status = element('p', { className: 'status panel-status' })
    status.setAttribute('role', 'status')
    const row = element('div', { className: 'row' })
    const closeButton = element('button', { type: 'button', textContent: closeLabel })
    row.append(closeButton)
    dialog.append(content, status, row)
    let closed = false
    const close = (result = null) => {
      if (closed) return
      closed = true
      onClose?.()
      release()
      resolve(result)
    }
    let onClose = null
    const helpers = {
      setStatus: (text) => (status.textContent = text),
      onClose: (callback) => (onClose = callback),
      closeButton,
    }
    closeButton.addEventListener('click', () => close(null))
    overlay.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') close(null)
      else if (event.key === 'Tab') trapTab(dialog, event)
    })
    build(content, close, helpers)
    ;(dialog.querySelector('input, textarea, button:not([data-skip-focus])') ?? closeButton).focus()
  })
}

export { element }
