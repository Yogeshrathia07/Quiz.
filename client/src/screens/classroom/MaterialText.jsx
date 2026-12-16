import { Fragment } from 'react';
import { parseMaterial } from '../../lib/material-text.js';

/** Pieces of a line as elements: words, <strong>, <em>, and links that open in a new tab. */
function Pieces({ nodes }) {
  return nodes.map((node, index) => {
    if (node.type === 'text') return <Fragment key={index}>{node.text}</Fragment>;
    if (node.type === 'bold') return <strong key={index}><Pieces nodes={node.children}/></strong>;
    if (node.type === 'italic') return <em key={index}><Pieces nodes={node.children}/></em>;
    return (
      <a key={index} href={node.href} target="_blank" rel="noopener noreferrer nofollow">
        <Pieces nodes={node.children}/>
      </a>
    );
  });
}

/**
 * A classroom note or description as its students see it (the format is in
 * lib/material-text.js): built as React elements from the stored text, so
 * nothing written into a note can put markup on the page, and its links
 * are only ever http(s).
 */
export function MaterialText({ text, className = '' }) {
  return (
    <div className={`rich-text material-text ${className}`.trim()}>
      {parseMaterial(text).map((block, index) => {
        if (block.kind === 'ul') return <ul key={index}>{block.items.map((item, at) => <li key={at}><Pieces nodes={item}/></li>)}</ul>;
        if (block.kind === 'ol') return <ol key={index} start={block.start}>{block.items.map((item, at) => <li key={at}><Pieces nodes={item}/></li>)}</ol>;
        return (
          <p key={index}>
            {block.lines.map((line, at) => <Fragment key={at}>{at > 0 && <br/>}<Pieces nodes={line}/></Fragment>)}
          </p>
        );
      })}
    </div>
  );
}
