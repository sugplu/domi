// Text that goes inside a <<<NAME ... NAME>>> fence (a document, a page read with a link, web results, Memory notes,
// a student's notes) can come from someone who wants to break out of it. unfence() takes out every run of three or
// more angle brackets, left or right, so nothing in the text can close its fence or open another one. A single pass
// that took "<<<" and ">>>" out left ">>>" behind when it was given ">><<<>" (the fifth review); a whole run goes at
// once here, and what stood next to a run is never a bracket, so no new run can form. "a < b" and "x >> 2" stay.
export const unfence = (s) => String(s ?? "").replace(/[<>]{3,}/g, "");

/**
 * Tool text cut to at most `max` characters, keeping a fence's closing line: when the text holds a fence
 * (<<<NAME ... NAME>>>), the cut is made inside it and the closing line, with whatever follows it (how to cite the
 * lines), is kept, so nothing that came after the cut can pass for text outside the fence. `note` marks the cut.
 */
export function cutFenced(text, max, note = "\n(cut short)") {
  const s = String(text ?? "");
  if (s.length <= max) return s;
  const open = s.match(/<<<([A-Z][A-Z_]*)\n/);
  const at = open ? s.lastIndexOf(`\n${open[1]}>>>`) : -1;
  const tail = at > open?.index ? s.slice(at) : "";
  if (tail && max >= tail.length + note.length) return s.slice(0, max - tail.length - note.length) + note + tail;
  return s.slice(0, Math.max(0, max - note.length)) + note;
}
