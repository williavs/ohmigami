// Two small makers of page elements. Text always goes in as text, so a circuit file cannot bring its own markup.
type Child = Node | string;
type Attributes = Record<string, string | number>;

function filled<T extends Element>(node: T, attributes: Attributes, children: Child[]): T {
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
  node.append(...children);
  return node;
}
export const element = (tag: string, attributes: Attributes = {}, ...children: Child[]) => filled(document.createElement(tag), attributes, children);
export const drawn = (tag: string, attributes: Attributes = {}, ...children: Child[]) => filled(document.createElementNS('http://www.w3.org/2000/svg', tag), attributes, children);
