import type { TOC } from '@ember/component/template-only';

/**
 * The component's types.
 */
interface Signature {
  Args: {
    /**
     * A 24px icon's path data (see `utils/icons` and `TOOLS`).
     */
    path: string;
    /**
     * Whether it's filled, not stroked.
     */
    solid?: boolean | undefined;
  };
  Element: SVGSVGElement;
}

/**
 * An icon in the text's color, sized by its `class`.  What it's in names it,
 * so it's hidden from screen readers.
 */
const Icon: TOC<Signature> = <template>
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill={{if @solid "currentColor" "none"}}
    stroke={{if @solid "none" "currentColor"}}
    stroke-width="1.5"
    aria-hidden="true"
    ...attributes
  >
    <path stroke-linecap="round" stroke-linejoin="round" d={{@path}} />
  </svg>
</template>;

export default Icon;
