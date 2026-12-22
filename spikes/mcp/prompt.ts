/**
 * The question every assistant gets. Run directly, prints it for pasting into
 * an app that has no command line: node mcp/prompt.ts
 */
import { colourNames, shapeNames } from './picture.ts';

export function prompt(sizes: string[]): string {
  return `Call the get_picture tool ${sizes.length} times, one call at a time, with these sizes in this order: ${sizes.join(', ')}. Every call returns a new picture with a five-digit number and three coloured shapes.

Answer only from what you see in the pictures. Don't read files, run commands or use any other tool.

Then reply with one line of JSON per picture and nothing else. List the shapes from top to bottom:
{"picture":"<id from the tool's text>","seen":true,"number":"<number>","shapes":["<colour> <shape>","<colour> <shape>","<colour> <shape>"]}

Colours: ${colourNames.join(', ')}. Shapes: ${shapeNames.join(', ')}.

If a result has no picture you can see, don't guess. Write this line for it instead:
{"picture":"<id from the tool's text>","seen":false}`;
}

if (import.meta.main) console.log(prompt(['small', 'large', 'small', 'large', 'small', 'large']));
