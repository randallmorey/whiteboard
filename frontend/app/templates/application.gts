import { pageTitle } from 'ember-page-title';

<template>
  {{pageTitle "Whiteboard"}}

  <main class="h-dvh overflow-hidden bg-background text-foreground">
    {{outlet}}
  </main>
</template>
