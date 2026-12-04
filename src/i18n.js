import en from './locales/en.js'
import zh from './locales/zh.js'

const catalogs = { en, zh }

function pick(tag) {
  if (tag in catalogs) return tag
  try {
    const { language } = new Intl.Locale(tag)
    if (language in catalogs) return language
  } catch {}
  return 'en'
}

export const locale = pick(navigator.language)
const messages = { ...en, ...catalogs[locale] }

export function t(key, values = {}) {
  const text = messages[key] ?? key
  return text.replace(/\{(\w+)\}/g, (all, name) => (name in values ? String(values[name]) : all))
}

// data-i18n="key" sets the text; data-i18n-attr="aria-label:key,placeholder:key" sets attributes.
export function translate(root = document) {
  document.documentElement.lang = locale
  for (const element of root.querySelectorAll('[data-i18n]')) element.textContent = t(element.dataset.i18n)
  for (const element of root.querySelectorAll('[data-i18n-attr]')) {
    for (const pair of element.dataset.i18nAttr.split(',')) {
      const [attribute, key] = pair.split(':')
      element.setAttribute(attribute.trim(), t(key.trim()))
    }
  }
}

// The text of one key in every language, for reading files written in another language than the page's.
export const everyLocale = (key) => Object.values(catalogs).map((catalog) => catalog[key]).filter(Boolean)
