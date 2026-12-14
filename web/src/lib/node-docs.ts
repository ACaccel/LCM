import type { NodeProp, NodeType } from "../api/types";
import { s } from "../strings";

type NodeDocs = Readonly<Record<string, { description: string; props: Readonly<Record<string, string>> }>>;

function localizeProps(props: readonly NodeProp[], prefix: string, docs: Readonly<Record<string, string>>): NodeProp[] {
  return props.map((p) => localizeProp(p, `${prefix}${p.name}`, docs));
}

function localizeProp(p: NodeProp, path: string, docs: Readonly<Record<string, string>>): NodeProp {
  const description = docs[path] ?? p.description;
  const items = p.items ? localizeProp(p.items, `${path}[]`, docs) : undefined;
  const props = p.props ? localizeProps(p.props, `${path}.`, docs) : undefined;
  return { ...p, ...(description !== undefined ? { description } : {}), ...(items ? { items } : {}), ...(props ? { props } : {}) };
}

/**
 * The node type with its description and prop help in the console language.
 * The server sends English text; a type or prop the dictionary lacks keeps the
 * server's text, so a node added later still renders.
 */
export function localizeNodeType(type: NodeType, docs: NodeDocs = s.nodeDocs): NodeType {
  const doc = docs[type.type];
  if (!doc) return type;
  return { ...type, description: doc.description, props: localizeProps(type.props, "", doc.props) };
}

/** Prop paths with a server description, as keyed in the dictionary: `a.b` for object props, `a[].b` for array items. */
export function describedPropPaths(props: readonly NodeProp[], prefix = ""): string[] {
  return props.flatMap((p) => {
    const path = `${prefix}${p.name}`;
    return [...(p.description ? [path] : []), ...(p.items ? describedPropPaths([{ ...p.items, name: `${p.name}[]` }], prefix) : []), ...(p.props ? describedPropPaths(p.props, `${path}.`) : [])];
  });
}
