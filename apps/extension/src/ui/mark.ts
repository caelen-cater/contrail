/** Our mark, drawn once into the page by the build, which takes it from design/icons. */
export function mark(): SVGElement {
  const { content } = document.getElementById('mark') as HTMLTemplateElement
  return document.importNode(content.firstElementChild as SVGElement, true)
}
