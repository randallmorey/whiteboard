import EmberRouter from '@embroider/router';
import config from 'whiteboard-frontend/config/environment';

/**
 * Maps URLs to the routes of the application.
 */
export default class Router extends EmberRouter {
  /**
   * The way that the current route is stored in the URL.
   */
  location = config.locationType;

  /**
   * The path that every URL of the application starts with.
   */
  rootURL = config.rootURL;
}

Router.map(function () {
  // Add route declarations here
});
