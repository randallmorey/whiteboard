import { modifier } from 'ember-modifier';

/**
 * For customizable selects (`appearance: base-select`).  Glimmer inserts
 * options before their contents, so the browser copies the chosen one into
 * `<selectedcontent>` while it's empty, and never again.  Setting `value` on
 * render and change makes it recopy, which a `selected` binding only does
 * when the choice changes.
 */
export default modifier(
  (select: HTMLSelectElement, [value]: [string | number]) => {
    select.value = String(value);
  },
);
