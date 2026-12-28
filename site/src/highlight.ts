// Code samples, coloured when the site is built: comments step back, and strings, words of the language and tags
// are told apart. Nothing runs in the visitor's browser for it.

export type Language = 'bash' | 'js' | 'html' | 'css' | 'toml' | 'nginx' | 'text'

const escaped = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** One pattern for each language. The first group that matched says what the piece is. */
const RULES: Record<Language, [RegExp, string[]] | null> = {
  // A # starts a comment only at the start of a line or after a space, so that $# and addresses stay whole.
  bash: [/((?:^|(?<=\s))#.*$)|("(?:[^"\\\n]|\\.)*"|'[^'\n]*')/gm, ['c', 's']],
  js: [/(\/\/.*$|\/\*[\s\S]*?\*\/)|('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`)|\b(const|let|await|async|import|from|export|new|try|catch|if|else|return|function)\b/gm, ['c', 's', 'k']],
  html: [/(<!--[\s\S]*?-->)|("[^"]*")|((?<=<\/?)[A-Za-z][\w-]*|(?<=<)!doctype)/gim, ['c', 's', 'k']],
  css: [/(\/\*[\s\S]*?\*\/)|("[^"\n]*")|(--[\w-]+(?=\s*:))/g, ['c', 's', 'k']],
  toml: [/((?:^|(?<=\s))#.*$)|("(?:[^"\\\n]|\\.)*")|(^\[[^\]\n]+\])/gm, ['c', 's', 'k']],
  nginx: [/((?:^|(?<=\s))#.*$)|("(?:[^"\\\n]|\\.)*")|(^\s*[a-z_]+(?=\s))/gm, ['c', 's', 'k']],
  text: null,
}

export function highlight(code: string, language: Language): string {
  const rule = RULES[language]
  if (!rule) return escaped(code)
  const [pattern, kinds] = rule
  let out = ''
  let last = 0
  for (const match of code.matchAll(pattern)) {
    const kind = kinds[match.slice(1).findIndex(group => group !== undefined)]
    if (!kind || !match[0]) continue
    out += `${escaped(code.slice(last, match.index))}<span class="${kind}">${escaped(match[0])}</span>`
    last = match.index + match[0].length
  }
  return out + escaped(code.slice(last))
}

export const isLanguage = (name: string): name is Language => name in RULES
