import './styles/app.css';
import '@warp-drive/ember/install';
import Application from '@ember/application';
import compatModules from '@embroider/virtual/compat-modules';
import Resolver from 'ember-resolver';
import loadInitializers from 'ember-load-initializers';
import config from 'whiteboard-frontend/config/environment';
import { importSync, isDevelopingApp, macroCondition } from '@embroider/macros';
import setupInspector from '@embroider/legacy-inspector-support/ember-source-4.12';

/* istanbul ignore else -- tests always build the app for development */
if (macroCondition(isDevelopingApp())) {
  importSync('./deprecation-workflow');
}

/**
 * The Whiteboard application.
 */
export default class App extends Application {
  /**
   * The prefix of the names of the application's modules.
   */
  modulePrefix = config.modulePrefix;

  /**
   * The prefix of the names of modules in the pods layout, if it's used.
   */
  podModulePrefix = config.podModulePrefix;

  /**
   * The resolver that finds the application's modules.
   */
  Resolver = Resolver.withModules(compatModules);

  /**
   * The support for Ember Inspector.
   */
  inspector = setupInspector(this);
}

loadInitializers(App, config.modulePrefix, compatModules);
