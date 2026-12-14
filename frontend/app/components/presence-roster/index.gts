import Component from '@glimmer/component';
import { initialsOf } from 'whiteboard-frontend/utils/identity';
import type { Identity } from 'whiteboard-frontend/utils/identity';
import type { Peer } from 'whiteboard-frontend/utils/presence';

/**
 * The most avatars shown; the count covers the rest.
 */
export const MAX_AVATARS = 5;

/**
 * Someone on the board, as the roster shows them.
 */
interface Person extends Identity {
  key: string;
  label: string;
  initials: string;
}

/**
 * The component's types.
 */
interface Signature {
  Args: {
    /**
     * This browser's.
     */
    identity: Identity;
    /**
     * The others on the board, in the order they came.
     */
    peers: readonly Peer[];
  };
  Element: HTMLDivElement;
}

/**
 * @param count - how many are on the board
 * @returns the count, said in full
 */
function countLabel(count: number): string {
  return count === 1 ? '1 person here' : `${count} people here`;
}

/**
 * Who's on the board:  an avatar for each, with their initials in their color
 * and their name on hover, this tab first, then the others in the order they
 * came, and how many in all.  Two tabs are two people, even with
 * the same name.
 */
export default class PresenceRoster extends Component<Signature> {
  /**
   * @returns those with avatars, up to `MAX_AVATARS`
   */
  get people(): Person[] {
    const { identity, peers } = this.args;
    return [
      { ...identity, key: 'self', label: `${identity.name} (you)` },
      ...peers.map(({ id, name, color }) => ({
        name,
        color,
        key: id,
        label: name,
      })),
    ]
      .slice(0, MAX_AVATARS)
      .map((person) => ({ ...person, initials: initialsOf(person.name) }));
  }

  /**
   * @returns how many are on the board, this tab too
   */
  get count(): number {
    return this.args.peers.length + 1;
  }

  /**
   * @returns the group's label
   */
  get label(): string {
    return countLabel(this.count);
  }

  <template>
    <div
      role="group"
      aria-label={{this.label}}
      class="flex items-center gap-2"
      ...attributes
    >
      <ul class="flex -space-x-1.5">
        {{#each this.people key="key" as |person|}}
          <li data-person title={{person.label}}>
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 32 32"
              aria-hidden="true"
              class="size-8"
            >
              <circle
                cx="16"
                cy="16"
                r="15"
                fill={{person.color}}
                stroke-width="2"
                class="stroke-background"
              />
              <text
                x="16"
                y="16"
                fill="white"
                font-size="12"
                font-weight="600"
                text-anchor="middle"
                dominant-baseline="central"
                class="font-sans"
              >{{person.initials}}</text>
            </svg>
            <span class="sr-only">{{person.label}}</span>
          </li>
        {{/each}}
      </ul>
      <span data-count class="text-sm text-default-500" aria-hidden="true">
        {{this.count}}
      </span>
    </div>
  </template>
}
