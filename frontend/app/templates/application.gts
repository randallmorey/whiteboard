import { pageTitle } from 'ember-page-title';

<template>
  {{pageTitle "Whiteboard"}}

  <main class="flex min-h-screen items-center justify-center bg-slate-100">
    <h1 class="text-3xl font-bold text-slate-800 underline">Whiteboard</h1>
  </main>

  {{outlet}}
</template>
