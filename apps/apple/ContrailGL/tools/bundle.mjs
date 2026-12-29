// One script out of many: JavaScriptCore knows no modules. The entry's exports end up in `Contrail`.
export async function bundle(entry, into) {
  const { success, logs, outputs } = await Bun.build({ entrypoints: [entry], format: 'esm', target: 'browser', minify: { whitespace: true, syntax: false, identifiers: false } })
  if (!success) throw new Error(logs.join('\n'))
  const text = (await outputs[0].text()).replaceAll('import.meta.url', "''"), at = text.lastIndexOf('export{'), names = text.slice(at + 7, text.indexOf('}', at)).split(',').map(one => { const [inner, outer = inner] = one.trim().split(/\s+as\s+/); return `${outer}: ${inner}` })
  await Bun.write(into, `const Contrail = (() => {\n${text.slice(0, at)}\nreturn { ${names.join(', ')} }\n})();\nglobalThis.Contrail = Contrail\n`)
}
