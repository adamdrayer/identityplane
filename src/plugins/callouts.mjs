// Sätteri hast plugin: GitHub-style alert blockquotes become callout boxes.
//   > [!NOTE]  (also TIP, IMPORTANT, WARNING, CAUTION)
//   > Body text.
import { defineHastPlugin } from 'satteri';

const KINDS = { NOTE: 'Note', TIP: 'Tip', WARNING: 'Warning', IMPORTANT: 'Important', CAUTION: 'Caution' };

export const callouts = defineHastPlugin({
  name: 'identityplane-callouts',
  element: {
    filter: ['blockquote'],
    visit(node, ctx) {
    const kids = node.children.filter((c) => !(c.type === 'text' && !c.value.trim()));
    const p = kids[0];
    if (!p || p.type !== 'element' || p.tagName !== 'p') return;
    const t = p.children[0];
    const m = t?.type === 'text' && /^\[!(\w+)\]\s*/.exec(t.value);
    const kind = m && m[1].toUpperCase();
    if (!kind || !KINDS[kind]) return;
    const rest = t.value.slice(m[0].length);
    const pChildren = rest ? [{ ...t, value: rest }, ...p.children.slice(1)] : p.children.slice(1);
    while (pChildren[0] && (pChildren[0].type === 'element' && pChildren[0].tagName === 'br' || (pChildren[0].type === 'text' && !pChildren[0].value.trim()))) pChildren.shift();
    const children = [...(pChildren.length ? [{ ...p, children: pChildren }] : []), ...kids.slice(1)];
    ctx.replaceNode(node, {
      type: 'element',
      tagName: 'aside',
      properties: { className: ['callout', `callout-${kind.toLowerCase()}`], dataLabel: KINDS[kind] },
      children,
    });
    },
  },
});
