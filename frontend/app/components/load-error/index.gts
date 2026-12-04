import { on } from '@ember/modifier';
import { pageTitle } from 'ember-page-title';
import type { TOC } from '@ember/component/template-only';

/**
 * The component's types.
 */
interface Signature {
  Args: {
    /**
     * What failed.
     */
    message: string;
    /**
     * Tries again.
     */
    onRetry: () => void;
  };
}

/**
 * Shown instead of a page that couldn't be loaded.
 */
const LoadError: TOC<Signature> = <template>
  {{pageTitle "Error"}}
  <div class="flex h-full flex-col items-center justify-center gap-4 p-4">
    <h1 role="alert" class="text-xl">{{@message}}</h1>
    <button
      type="button"
      class="cursor-pointer rounded-md bg-primary-50 px-4 py-2 text-primary-700 hover:bg-primary-100"
      {{on "click" @onRetry}}
    >
      Try again
    </button>
  </div>
</template>;

export default LoadError;
