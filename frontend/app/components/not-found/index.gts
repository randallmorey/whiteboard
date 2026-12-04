import { LinkTo } from '@ember/routing';
import { pageTitle } from 'ember-page-title';

<template>
  {{pageTitle "Not found"}}
  <div class="flex h-full flex-col items-center justify-center gap-4 p-4">
    <h1 class="text-xl">This whiteboard doesn’t exist</h1>
    <LinkTo
      @route="index"
      class="rounded-md bg-primary-50 px-4 py-2 text-primary-700 hover:bg-primary-100"
    >
      Create a new whiteboard
    </LinkTo>
  </div>
</template>
